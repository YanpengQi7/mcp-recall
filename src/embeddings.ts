/**
 * Local sentence embeddings via @huggingface/transformers.
 *
 * Model: Xenova/all-MiniLM-L6-v2 (384-dim, mean-pooled, L2-normalized).
 * On first use the model weights (~25MB) are downloaded to the transformers.js
 * cache directory; every run afterwards is fully offline.
 *
 * Vectors are L2-normalized, so cosine distance == the metric we configure on
 * the sqlite-vec virtual table.
 *
 * The download can fail, or hang without an error. No tool call may hang with
 * it: `tryEmbed` gives up after a limit, and the tools go on without a vector.
 */
import { join } from "node:path";
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";
import { expandHome } from "./paths.js";

export const EMBEDDING_DIM = 384;
const MODEL_ID = "Xenova/all-MiniLM-L6-v2";

/** A tool call waits this long for the model, counted from the start of the load. */
const WAIT_MS = positive(process.env.RECALL_MODEL_WAIT_MS, 20_000);
/** The download is given up when no data arrives for this long. */
const STALL_MS = positive(process.env.RECALL_MODEL_STALL_MS, 30_000);
/** After a failed load, the next attempt starts no earlier than this. */
const RETRY_MS = 60_000;

// Always use the hub model and its download cache, not a local ./models folder.
// The cache is inside the installed package unless RECALL_MODEL_CACHE is set.
env.allowLocalModels = false;
if (process.env.RECALL_MODEL_CACHE) {
  env.cacheDir = expandHome(process.env.RECALL_MODEL_CACHE);
}
if (process.env.RECALL_MODEL_HOST) {
  env.remoteHost = process.env.RECALL_MODEL_HOST.replace(/\/*$/, "/");
}
env.fetch = fetchWithStallLimit;

export type Embedder = (text: string) => Promise<Float32Array>;

/** The model is still loading, or it could not be loaded. */
export class ModelNotReady extends Error {}

let customEmbedder: Embedder | null = null;

/** Replace the model with another embedder. The tests use this, so they need no download. */
export function setEmbedder(embedder: Embedder): void {
  customEmbedder = embedder;
}

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;
let loadStartedAt = 0;
/** Requests of the current load. None means that every file came from the cache. */
let requests = 0;
let lastFailure: { at: number; message: string } | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    loadStartedAt = Date.now();
    requests = 0;
    extractorPromise = pipeline("feature-extraction", MODEL_ID, {
      dtype: "q8", // the same model_quantized.onnx file that @xenova/transformers used
    });
    extractorPromise.catch((err) => {
      // Forget the failed load, so that a later call can try again.
      extractorPromise = null;
      const message = errorText(err);
      lastFailure = { at: Date.now(), message: requests > 0 ? message : `${message}. ${damagedCacheHint()}` };
    });
  }
  return extractorPromise;
}

/** Eagerly load the model so the first tool call isn't penalized. */
export async function warmup(): Promise<void> {
  if (!customEmbedder) await getExtractor();
}

/** Embed a single string into a 384-dim L2-normalized Float32Array. Waits for the model. */
export async function embed(text: string): Promise<Float32Array> {
  if (customEmbedder) return customEmbedder(text);
  return run(await getExtractor(), text);
}

/** Like `embed`, but returns the reason instead if the model is not ready in time. */
export async function tryEmbed(
  text: string
): Promise<{ vector: Float32Array } | { vector: null; reason: string }> {
  try {
    if (customEmbedder) return { vector: await customEmbedder(text) };
    return { vector: await run(await extractorInTime(), text) };
  } catch (err) {
    if (err instanceof ModelNotReady) return { vector: null, reason: err.message };
    throw err;
  }
}

async function extractorInTime(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise && lastFailure && Date.now() - lastFailure.at < RETRY_MS) {
    throw new ModelNotReady(`The embedding model could not be loaded: ${lastFailure.message}`);
  }
  const loading = getExtractor();
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    const left = Math.max(0, loadStartedAt + WAIT_MS - Date.now());
    timer = setTimeout(
      () => reject(new ModelNotReady("The embedding model is still loading (first download).")),
      left
    );
  });
  try {
    return await Promise.race([loading, limit]);
  } catch (err) {
    if (err instanceof ModelNotReady) throw err;
    throw new ModelNotReady(`The embedding model could not be loaded: ${lastFailure?.message ?? errorText(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function run(extractor: FeatureExtractionPipeline, text: string): Promise<Float32Array> {
  const output = await extractor(text, { pooling: "mean", normalize: true });
  // output.data is a Float32Array of length EMBEDDING_DIM
  return Float32Array.from(output.data as Float32Array);
}

function damagedCacheHint(): string {
  const folder = join(env.cacheDir ?? "", MODEL_ID);
  return `The stored model files may be damaged. Delete the folder ${folder} to download them again`;
}

/**
 * fetch() that fails when the server sends nothing for STALL_MS, before or during the body.
 * It also fails for a web page: the sign-in page of a network answers every address with
 * status 200, and transformers.js would keep that page in the cache as a model file.
 */
async function fetchWithStallLimit(input: string | URL, init?: RequestInit): Promise<Response> {
  requests++;
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const restart = () => {
    clearTimeout(timer);
    timer = setTimeout(
      () => controller.abort(new Error(`no data from ${new URL(input).host} for ${STALL_MS / 1000} s`)),
      STALL_MS
    );
    timer.unref();
  };
  restart();
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    if (response.ok && response.headers.get("content-type")?.startsWith("text/html")) {
      await response.body?.cancel();
      throw new Error(`${new URL(input).host} sent a web page instead of a model file`);
    }
    if (!response.body) {
      clearTimeout(timer);
      return response;
    }
    const watched = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, out) {
          restart();
          out.enqueue(chunk);
        },
        flush: () => clearTimeout(timer),
      })
    );
    return new Response(watched, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (err) {
    clearTimeout(timer);
    throw err;
  }
}

function errorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  // fetch() reports only "fetch failed" and puts the reason in `cause`.
  return err.cause instanceof Error ? `${err.message}: ${err.cause.message}` : err.message;
}

function positive(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return n > 0 ? n : fallback;
}

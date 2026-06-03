/**
 * Local sentence embeddings via @xenova/transformers.
 *
 * Model: Xenova/all-MiniLM-L6-v2 (384-dim, mean-pooled, L2-normalized).
 * On first use the model weights (~25MB) are downloaded to the transformers.js
 * cache directory; every run afterwards is fully offline.
 *
 * Vectors are L2-normalized, so cosine distance == the metric we configure on
 * the sqlite-vec virtual table.
 */
import { env, pipeline, type FeatureExtractionPipeline } from "@xenova/transformers";

export const EMBEDDING_DIM = 384;
const MODEL_ID = "Xenova/all-MiniLM-L6-v2";

// Never hit the network for anything other than the one-time model download,
// and keep the cache under the user's data dir (overridable for testing).
env.allowLocalModels = false;
if (process.env.RECALL_MODEL_CACHE) {
  env.cacheDir = process.env.RECALL_MODEL_CACHE;
}

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    extractorPromise = pipeline("feature-extraction", MODEL_ID, {
      quantized: true,
    });
  }
  return extractorPromise;
}

/** Eagerly load the model so the first tool call isn't penalized. */
export async function warmup(): Promise<void> {
  await getExtractor();
}

/** Embed a single string into a 384-dim L2-normalized Float32Array. */
export async function embed(text: string): Promise<Float32Array> {
  const extractor = await getExtractor();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  // output.data is a Float32Array of length EMBEDDING_DIM
  return Float32Array.from(output.data as Float32Array);
}

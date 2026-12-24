/**
 * Local sentence embeddings via @huggingface/transformers.
 *
 * Model: Xenova/all-MiniLM-L6-v2 (384-dim, mean-pooled, L2-normalized).
 * On first use the model weights (~25MB) are downloaded to the transformers.js
 * cache directory; every run afterwards is fully offline.
 *
 * Vectors are L2-normalized, so cosine distance == the metric we configure on
 * the sqlite-vec virtual table.
 */
import { env, pipeline, type FeatureExtractionPipeline } from "@huggingface/transformers";

export const EMBEDDING_DIM = 384;
const MODEL_ID = "Xenova/all-MiniLM-L6-v2";

// Always use the hub model and its download cache, not a local ./models folder.
// The cache is inside the installed package unless RECALL_MODEL_CACHE is set.
env.allowLocalModels = false;
if (process.env.RECALL_MODEL_CACHE) {
  env.cacheDir = process.env.RECALL_MODEL_CACHE;
}

export type Embedder = (text: string) => Promise<Float32Array>;

let customEmbedder: Embedder | null = null;

/** Replace the model with another embedder. The tests use this, so they need no download. */
export function setEmbedder(embedder: Embedder): void {
  customEmbedder = embedder;
}

let extractorPromise: Promise<FeatureExtractionPipeline> | null = null;

function getExtractor(): Promise<FeatureExtractionPipeline> {
  if (!extractorPromise) {
    extractorPromise = pipeline("feature-extraction", MODEL_ID, {
      dtype: "q8", // the same model_quantized.onnx file that @xenova/transformers used
    });
  }
  return extractorPromise;
}

/** Eagerly load the model so the first tool call isn't penalized. */
export async function warmup(): Promise<void> {
  if (!customEmbedder) await getExtractor();
}

/** Embed a single string into a 384-dim L2-normalized Float32Array. */
export async function embed(text: string): Promise<Float32Array> {
  if (customEmbedder) return customEmbedder(text);
  const extractor = await getExtractor();
  const output = await extractor(text, { pooling: "mean", normalize: true });
  // output.data is a Float32Array of length EMBEDDING_DIM
  return Float32Array.from(output.data as Float32Array);
}

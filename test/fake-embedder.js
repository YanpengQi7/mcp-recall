/**
 * A small stand-in for the embedding model: each word adds 1 to one of 384
 * dimensions. Texts that share words are close, other texts are far apart.
 *
 * Importing this file installs it. The stdio test loads it into the server
 * process with `node --import`.
 */
import { setTimeout } from "node:timers/promises";
import { EMBEDDING_DIM, setEmbedder } from "../dist/embeddings.js";

export async function fakeEmbed(text) {
  if (process.env.FAKE_EMBED_MS) await setTimeout(Number(process.env.FAKE_EMBED_MS));
  const vector = new Array(EMBEDDING_DIM).fill(0);
  for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    let hash = 0;
    for (const char of word) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
    vector[hash % EMBEDDING_DIM] += 1;
  }
  const length = Math.hypot(...vector) || 1;
  return Float32Array.from(vector, (x) => x / length);
}

setEmbedder(fakeEmbed);

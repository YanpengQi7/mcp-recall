import type { MemoryStore } from "../db.js";
import { embed } from "../embeddings.js";

export const PENDING_NOTE =
  "Stored, but the embedding model is not ready. Keyword search finds this entry now; semantic search will find it after the model has loaded.";

const complete = new WeakSet<MemoryStore>();

/** Call this after an entry was stored without a vector. */
export function vectorsMissing(store: MemoryStore): void {
  complete.delete(store);
}

/** Embed the entries that have no vector yet. Call it only when the model is ready. */
export async function addMissingVectors(store: MemoryStore): Promise<void> {
  if (complete.has(store)) return;
  complete.add(store); // before the first await, so that a vectorsMissing() during it counts
  try {
    for (const row of store.entriesWithoutVector()) {
      store.addVector(row, await embed(`${row.title}\n\n${row.body}`));
    }
  } catch (err) {
    complete.delete(store);
    throw err;
  }
}

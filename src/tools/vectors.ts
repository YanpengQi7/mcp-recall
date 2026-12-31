import { IndexDamaged, type MemoryStore } from "../db.js";
import { embed } from "../embeddings.js";

export const PENDING_NOTE =
  "Stored, but the embedding model is not ready. Keyword search finds this entry now; semantic search will find it after the model has loaded.";

/** Stores without missing vectors, with the PRAGMA data_version at which that was true. */
const complete = new WeakMap<MemoryStore, unknown>();

/** Call this after an entry was stored without a vector. */
export function vectorsMissing(store: MemoryStore): void {
  complete.delete(store);
}

/**
 * Embed the entries that have no vector yet. Call it only when the model is ready.
 * Returns what is wrong if the index is damaged, otherwise null.
 */
export async function addMissingVectors(store: MemoryStore): Promise<string | null> {
  // The number changes when another process has written to the file.
  const version = store.db.pragma("data_version", { simple: true });
  if (complete.get(store) === version) return null;
  complete.set(store, version); // before the first await, so that a vectorsMissing() during it counts
  try {
    for (const row of store.entriesWithoutVector()) {
      store.addVector(row, await embed(`${row.title}\n\n${row.body}`));
    }
    return null;
  } catch (err) {
    complete.delete(store);
    if (err instanceof IndexDamaged) return err.message;
    throw err;
  }
}

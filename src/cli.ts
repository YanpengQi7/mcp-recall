/**
 * CLI subcommands for moving the memory store between machines.
 *
 *   node dist/index.js export > memories.jsonl
 *   node dist/index.js import < memories.jsonl
 *
 * The export format is JSON Lines — one entry per line, embeddings omitted
 * (they're recomputed on import, keeping files small and portable across
 * machines).
 */
import { createInterface } from "node:readline";
import { MemoryStore } from "./db.js";
import { embed } from "./embeddings.js";
import type { MemoryRow } from "./db.js";

type ExportRow = Omit<MemoryRow, "id">;

export async function runExport(store: MemoryStore): Promise<void> {
  for (const e of store.allEntries()) {
    const row: ExportRow = {
      kind: e.kind,
      title: e.title,
      body: e.body,
      tags: e.tags,
      evidence_urls: e.evidence_urls,
      created_at: e.created_at,
    };
    process.stdout.write(JSON.stringify(row) + "\n");
  }
}

export async function runImport(store: MemoryStore): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  let imported = 0;
  let skipped = 0;
  let present = 0;
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: Partial<ExportRow>;
    try {
      row = JSON.parse(trimmed);
    } catch {
      skipped++;
      console.error(`[import] skipped malformed line: ${trimmed.slice(0, 80)}`);
      continue;
    }
    if (!row.kind || !row.title || !row.body) {
      skipped++;
      console.error(`[import] skipped line missing kind/title/body`);
      continue;
    }
    if (store.findSameText(row.title, row.body, row.kind)) {
      present++;
      continue;
    }
    const embedding = await embed(`${row.title}\n\n${row.body}`);
    store.insert(
      {
        kind: row.kind,
        title: row.title,
        body: row.body,
        tags: row.tags ?? [],
        evidence_urls: row.evidence_urls ?? [],
        created_at: row.created_at ?? Math.floor(Date.now() / 1000),
      },
      embedding
    );
    imported++;
  }
  console.error(`[import] imported ${imported} entr${imported === 1 ? "y" : "ies"}, already stored ${present}, skipped ${skipped}`);
}

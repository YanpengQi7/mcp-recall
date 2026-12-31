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
import { embed, warmup } from "./embeddings.js";
import type { MemoryRow } from "./db.js";
import { isoDate } from "./tools/types.js";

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
  let withoutVector = 0;
  let model: Promise<boolean> | undefined;
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let row: unknown;
    try {
      row = JSON.parse(trimmed);
    } catch {
      skipped++;
      console.error(`[import] skipped malformed line: ${trimmed.slice(0, 80)}`);
      continue;
    }
    const problem = findProblem(row);
    if (problem) {
      skipped++;
      console.error(`[import] skipped line, ${problem}: ${trimmed.slice(0, 80)}`);
      continue;
    }
    const entry = row as ImportRow;
    if (store.findSameText(entry.title, entry.body, entry.kind)) {
      present++;
      continue;
    }
    // A backup must also come back on a machine that cannot load the model.
    model ??= warmup().then(
      () => true,
      (err) => {
        console.error("[import] the embedding model could not be loaded:", err);
        return false;
      }
    );
    const embedding = (await model) ? await embed(`${entry.title}\n\n${entry.body}`) : null;
    if (!embedding) withoutVector++;
    store.insert(
      {
        kind: entry.kind,
        title: entry.title,
        body: entry.body,
        tags: entry.tags ?? [],
        evidence_urls: entry.evidence_urls ?? [],
        created_at: toSeconds(entry.created_at) ?? Math.floor(Date.now() / 1000),
      },
      embedding
    );
    imported++;
  }
  console.error(`[import] imported ${imported} entr${imported === 1 ? "y" : "ies"}, already stored ${present}, skipped ${skipped}`);
  if (withoutVector > 0) {
    console.error(
      `[import] ${withoutVector} of them only by keyword for now: the server adds the vectors when it can load the model`
    );
  }
}

type ImportRow = Pick<ExportRow, "kind" | "title" | "body"> & Partial<ExportRow>;

/** Why a line cannot be imported, or null. The file can come from another tool or an editor. */
function findProblem(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return "not an entry";
  const { kind, title, body, tags, evidence_urls, created_at } = row as Record<string, unknown>;
  const isText = (v: unknown) => typeof v === "string" && v !== "";
  if (!isText(kind) || !isText(title) || !isText(body)) return "kind, title and body must be text";
  const isList = (v: unknown) => v == null || (Array.isArray(v) && v.every((x) => typeof x === "string"));
  if (!isList(tags) || !isList(evidence_urls)) return "tags and evidence_urls must be lists of text";
  if (created_at != null && toSeconds(created_at) === null) return "created_at is not a date";
  return null;
}

/** Unix seconds from seconds, milliseconds or a text such as "2026-01-01"; null if it is no date. */
function toSeconds(value: unknown): number | null {
  if (typeof value === "string") value = Date.parse(value) / 1000;
  if (typeof value !== "number") return null;
  const seconds = [value, value / 1000].map(Math.floor).find((n) => isoDate(n) !== null);
  return seconds ?? null;
}

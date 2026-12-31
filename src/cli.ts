/**
 * CLI subcommands for moving the memory store between machines.
 *
 *   node dist/index.js export > memories.jsonl
 *   node dist/index.js import < memories.jsonl
 *
 * and for making the search indexes again from the notes:
 *
 *   node dist/index.js rebuild
 *
 * The export format is JSON Lines — one entry per line, embeddings omitted
 * (they're recomputed on import, keeping files small and portable across
 * machines).
 */
import { MemoryStore } from "./db.js";
import { embed, warmup } from "./embeddings.js";
import type { MemoryRow } from "./db.js";
import { isoDate } from "./tools/types.js";
import { addMissingVectors } from "./tools/vectors.js";

type ExportRow = Omit<MemoryRow, "id">;

export async function runExport(store: MemoryStore): Promise<void> {
  const { entries, problem } = store.allEntries();
  for (const e of entries) {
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
  if (problem) {
    console.error(`[export] ${problem} All that can be read is in the output: ${entries.length} entr${entries.length === 1 ? "y" : "ies"}.`);
    process.exitCode = 1;
  }
}

/**
 * The lines of stdin. readline is not used: since Node 24 it also ends a line at U+2028 and
 * U+2029. JSON does not escape them, so a note that has one would be cut and not imported.
 */
async function* stdinLines(): AsyncGenerator<string> {
  let rest = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) {
    const lines = (chunk as string).split(/[\r\n]/);
    lines[0] = rest + lines[0];
    rest = lines.pop()!;
    yield* lines;
  }
  yield rest;
}

export async function runImport(store: MemoryStore): Promise<void> {
  let imported = 0;
  let skipped = 0;
  let present = 0;
  let withoutVector = 0;
  let indexProblem: string | null = null;
  let model: Promise<boolean> | undefined;
  for await (const line of stdinLines()) {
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
    let created_at: number | string = Math.floor(Date.now() / 1000);
    if (entry.created_at != null) {
      const seconds = toSeconds(entry.created_at);
      // Older versions stored any date, and a backup of them must come back complete.
      if (seconds === null) console.error(`[import] kept a date that cannot be read: ${trimmed.slice(0, 80)}`);
      created_at = seconds ?? entry.created_at;
    }
    const embedding = (await model) ? await embed(`${entry.title}\n\n${entry.body}`) : null;
    if (!embedding) withoutVector++;
    store.insert(
      {
        kind: entry.kind,
        title: entry.title,
        body: entry.body,
        tags: (entry.tags ?? []).map(String),
        evidence_urls: (entry.evidence_urls ?? []).map(String),
        created_at: created_at as number,
      },
      embedding
    );
    indexProblem = store.indexProblem ?? indexProblem;
    imported++;
  }
  console.error(`[import] imported ${imported} entr${imported === 1 ? "y" : "ies"}, already stored ${present}, skipped ${skipped}`);
  if (withoutVector > 0) {
    console.error(
      `[import] ${withoutVector} of them only by keyword for now: the server adds the vectors when it can load the model`
    );
  }
  if (indexProblem) console.error(`[import] ${indexProblem}`);
}

export async function runRebuild(store: MemoryStore): Promise<void> {
  const backup = `${store.db.name}.before-rebuild-${Date.now()}`;
  await store.rebuildIndexes(backup);
  const { total } = store.stats();
  console.error(`[rebuild] new keyword index for ${total} entr${total === 1 ? "y" : "ies"}. The file as it was before: ${backup}`);
  try {
    await warmup();
  } catch (err) {
    console.error("[rebuild] the embedding model could not be loaded:", err);
    console.error("[rebuild] search is only by keyword for now: the server adds the vectors when it can load the model");
    return;
  }
  const problem = await addMissingVectors(store);
  if (problem) throw new Error(problem);
  console.error("[rebuild] all entries have new vectors");
}

type ImportRow = Pick<ExportRow, "kind" | "title" | "body"> & Partial<ExportRow>;

/** Why a line cannot be imported, or null. The file can come from another tool or an editor. */
function findProblem(row: unknown): string | null {
  if (typeof row !== "object" || row === null) return "not an entry";
  const { kind, title, body, tags, evidence_urls, created_at } = row as Record<string, unknown>;
  const isText = (v: unknown) => typeof v === "string" && v !== "";
  if (!isText(kind) || !isText(title) || !isText(body)) return "kind, title and body must be text";
  const isScalar = (v: unknown) => typeof v === "string" || typeof v === "number";
  const isList = (v: unknown) => v == null || (Array.isArray(v) && v.every(isScalar));
  if (!isList(tags) || !isList(evidence_urls)) return "tags and evidence_urls must be lists of text";
  if (created_at != null && !isScalar(created_at)) return "created_at is not a date";
  return null;
}

/** Unix seconds from seconds, milliseconds or a text such as "2026-01-01"; null if it is no date. */
function toSeconds(value: unknown): number | null {
  if (typeof value === "string") value = /^\d{9,}$/.test(value) ? Number(value) : Date.parse(value) / 1000;
  if (typeof value !== "number") return null;
  const seconds = [value, value / 1000].map(Math.floor).find((n) => isoDate(n) !== null);
  return seconds ?? null;
}

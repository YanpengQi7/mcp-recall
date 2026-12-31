import { z } from "zod";
import { IndexDamaged, type EntryFilter } from "../db.js";
import { tryEmbed } from "../embeddings.js";
import { isoDate, ok, snippet, type ToolDef } from "./types.js";
import { addMissingVectors } from "./vectors.js";

// score = cosine similarity + a bonus of at most KEYWORD_WEIGHT for matching words.
// bm25 / (bm25 + KEYWORD_HALF) turns the open-ended BM25 value into 0..1, so rare
// words count and common words such as "the" add almost nothing. Merging the two
// lists by rank does not have this property: there, a weak keyword match moved the
// right note down. `npm run eval` measures it.
const KEYWORD_WEIGHT = 0.2;
const KEYWORD_HALF = 5;

export const searchTool: ToolDef = {
  name: "search",
  description:
    "Searches the recorded memories by meaning and by keyword. Handles both fuzzy intent (\"why did it OOM at night\") and exact terms (\"the note that mentioned OOMKilled\"). Use it before you investigate an error, an alert or an outage, to check whether it was seen before. Results are cut to 200 characters; use `get` for the full text. Age does not lower the score, so compare the `created` dates: if two entries disagree, trust the newer one.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputShape: {
    query: z.string().min(1).describe("Natural-language description or keywords to look for."),
    k: z.number().int().positive().max(50).optional().describe("Number of results to return (default 5)."),
    kind_filter: z.string().optional().describe("Only return entries with this exact kind."),
    tags_filter: z
      .array(z.string())
      .optional()
      .describe("Only return entries that contain ALL of these tags."),
  },
  async handler(args, { store, warning }) {
    const query: string = args.query;
    const k: number = args.k ?? 5;
    const filter: EntryFilter = { kind: args.kind_filter, tags: args.tags_filter };

    const embedded = await tryEmbed(query);
    let problem = embedded.vector ? await addMissingVectors(store) : null;
    /** Runs one search. With a damaged index it finds nothing, and the other one goes on. */
    const search = <T>(run: () => T[]): T[] | null => {
      try {
        return run();
      } catch (err) {
        if (!(err instanceof IndexDamaged)) throw err;
        problem = err.message;
        return null;
      }
    };

    // Both queries apply the filter before they cut to the pool size, so a
    // match is found however many other entries score better.
    const pool = Math.max(30, k * 3);
    const found = new Map<number, { score: number; semantic: boolean; keyword: boolean }>();
    let vector = embedded.vector;
    if (vector) {
      const near = vector;
      const hits = search(() => store.knn(near, pool, filter));
      if (!hits) vector = null;
      for (const hit of hits ?? []) {
        found.set(hit.row.id, { score: 1 - hit.distance, semantic: true, keyword: false });
      }
    }
    for (const hit of search(() => store.ftsSearch(query, pool, filter)) ?? []) {
      let entry = found.get(hit.id);
      if (!entry) {
        const near = vector;
        const distance = near ? (search(() => [store.distanceTo(near, hit.id)])?.[0] ?? null) : null;
        entry = { score: distance === null ? 0 : 1 - distance, semantic: false, keyword: false };
        found.set(hit.id, entry);
      }
      const bm25 = -hit.rank; // FTS5 returns negative values, lower is better
      entry.score += (KEYWORD_WEIGHT * bm25) / (bm25 + KEYWORD_HALF);
      entry.keyword = true;
    }

    const results = [...found]
      .map(([id, f]) => ({ ...f, row: store.getById(id)! }))
      .filter((r) => r.row !== null)
      .sort((a, b) => b.score - a.score || b.row.created_at - a.row.created_at)
      .slice(0, k)
      .map(({ row, score, semantic, keyword }) => ({
        id: row.id,
        kind: row.kind,
        title: row.title,
        snippet: snippet(row.body),
        score: Number(score.toFixed(4)),
        matched: semantic && keyword ? "semantic+keyword" : semantic ? "semantic" : "keyword",
        created: isoDate(row.created_at),
        created_at: row.created_at,
        tags: row.tags,
      }));

    const reasons = [vector ? null : "Keyword search only.", embedded.vector ? null : embedded.reason, problem];
    const note = reasons.filter(Boolean).join(" ");
    return ok({
      query,
      ...(note ? { note } : {}),
      ...(warning ? { warning } : {}),
      count: results.length,
      results,
    });
  },
};

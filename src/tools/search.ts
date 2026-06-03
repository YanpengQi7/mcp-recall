import { z } from "zod";
import { embed } from "../embeddings.js";
import { ok, type ToolDef } from "./types.js";

const SECONDS_PER_MONTH = 60 * 60 * 24 * 30;
const DECAY_PER_MONTH = 0.05;
const RRF_K = 60; // standard Reciprocal Rank Fusion constant

function snippet(body: string, n = 200): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : flat.slice(0, n) + "…";
}

export const searchTool: ToolDef = {
  name: "search",
  description:
    "Hybrid semantic + keyword search over recorded memories. Embeds the query locally for vector KNN, runs a full-text (BM25) keyword search, fuses the two with Reciprocal Rank Fusion, then applies a mild recency decay so stale notes fade unless strongly relevant. Handles both fuzzy intent (\"why did it OOM at night\") and exact-term recall (\"the note that mentioned OOMKilled\"). Use before solving a problem to check whether you've seen it before.",
  inputShape: {
    query: z.string().min(1).describe("Natural-language description or keywords to look for."),
    k: z.number().int().positive().max(50).optional().describe("Number of results to return (default 5)."),
    kind_filter: z.string().optional().describe("Only return entries with this exact kind."),
    tags_filter: z
      .array(z.string())
      .optional()
      .describe("Only return entries that contain ALL of these tags."),
  },
  async handler(args, { store }) {
    const query: string = args.query;
    const k: number = args.k ?? 5;
    const kindFilter: string | undefined = args.kind_filter;
    const tagsFilter: string[] | undefined = args.tags_filter;

    const pool = k * 3;
    const queryVec = await embed(query);
    const vecHits = store.knn(queryVec, pool); // ordered by distance asc
    const ftsHits = store.ftsSearch(query, pool); // ordered by bm25 asc

    // Reciprocal Rank Fusion: each list contributes 1/(RRF_K + rank).
    const fused = new Map<number, { rrf: number; vec: boolean; fts: boolean }>();
    vecHits.forEach((h, rank) => {
      fused.set(h.row.id, { rrf: 1 / (RRF_K + rank), vec: true, fts: false });
    });
    ftsHits.forEach((h, rank) => {
      const add = 1 / (RRF_K + rank);
      const prev = fused.get(h.id);
      if (prev) {
        prev.rrf += add;
        prev.fts = true;
      } else {
        fused.set(h.id, { rrf: add, vec: false, fts: true });
      }
    });

    const now = Math.floor(Date.now() / 1000);
    const results = [...fused.entries()]
      .map(([id, f]) => ({ id, ...f, row: store.getById(id) }))
      .filter((r) => r.row !== null)
      .filter((r) => (kindFilter ? r.row!.kind === kindFilter : true))
      .filter((r) =>
        tagsFilter && tagsFilter.length > 0
          ? tagsFilter.every((t) => r.row!.tags.includes(t))
          : true
      )
      .map((r) => {
        const row = r.row!;
        const months = (now - row.created_at) / SECONDS_PER_MONTH;
        const recency = Math.max(0, 1 - DECAY_PER_MONTH * months);
        const score = r.rrf * recency;
        return {
          id: row.id,
          kind: row.kind,
          title: row.title,
          snippet: snippet(row.body),
          score: Number(score.toFixed(6)),
          matched: r.vec && r.fts ? "semantic+keyword" : r.vec ? "semantic" : "keyword",
          created_at: row.created_at,
          tags: row.tags,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, k);

    return ok({ query, count: results.length, results });
  },
};

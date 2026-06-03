import { z } from "zod";
import { embed } from "../embeddings.js";
import { ok, type ToolDef } from "./types.js";

const SECONDS_PER_MONTH = 60 * 60 * 24 * 30;
const DECAY_PER_MONTH = 0.05;

function snippet(body: string, n = 200): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : flat.slice(0, n) + "…";
}

export const searchTool: ToolDef = {
  name: "search",
  description:
    "Semantically searches recorded memories. Embeds the query locally, runs vector KNN, then re-ranks with a mild recency boost so older notes gradually fade unless highly relevant. Use this before solving a problem to check whether you've solved something like it before.",
  inputShape: {
    query: z.string().min(1).describe("Natural-language description of what you're looking for."),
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

    const queryVec = await embed(query);
    const candidates = store.knn(queryVec, k * 3);

    const now = Math.floor(Date.now() / 1000);
    const scored = candidates
      .filter((c) => (kindFilter ? c.row.kind === kindFilter : true))
      .filter((c) =>
        tagsFilter && tagsFilter.length > 0
          ? tagsFilter.every((t) => c.row.tags.includes(t))
          : true
      )
      .map((c) => {
        const months = (now - c.row.created_at) / SECONDS_PER_MONTH;
        const score = Math.max(0, 1 - c.distance - DECAY_PER_MONTH * months);
        return {
          id: c.row.id,
          kind: c.row.kind,
          title: c.row.title,
          snippet: snippet(c.row.body),
          score: Number(score.toFixed(4)),
          created_at: c.row.created_at,
          tags: c.row.tags,
        };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, k);

    return ok({ query, count: scored.length, results: scored });
  },
};

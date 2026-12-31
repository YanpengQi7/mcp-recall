import { z } from "zod";
import { isoDate, ok, snippet, type ToolDef } from "./types.js";

export const recentTool: ToolDef = {
  name: "recent",
  description:
    "Lists the most recently recorded memories, newest first. Use this for time-based recall (\"what was that thing I noted the other day?\") rather than semantic matching. Long texts are cut; use `get` for the full text.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputShape: {
    k: z.number().int().positive().max(100).optional().describe("How many to return (default 10)."),
    kind_filter: z.string().optional().describe("Only return entries with this exact kind."),
  },
  async handler(args, { store, warning }) {
    const k: number = args.k ?? 10;
    const kindFilter: string | undefined = args.kind_filter;
    const rows = store.recent(k, kindFilter);
    return ok({
      ...(warning ? { warning } : {}),
      count: rows.length,
      results: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        snippet: snippet(r.body),
        created: isoDate(r.created_at),
        created_at: r.created_at,
        tags: r.tags,
      })),
    });
  },
};

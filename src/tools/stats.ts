import { ok, type ToolDef } from "./types.js";

export const statsTool: ToolDef = {
  name: "stats",
  description:
    "Summarizes the memory store: total entry count, a breakdown by kind, and the timestamps of the oldest and newest entries. Use to get a sense of what's in there before searching, or to spot kinds that have grown stale.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputShape: {},
  async handler(_args, { store }) {
    const s = store.stats();
    return ok({
      total: s.total,
      by_kind: s.by_kind,
      earliest: s.earliest,
      latest: s.latest,
      earliest_iso: s.earliest ? new Date(s.earliest * 1000).toISOString() : null,
      latest_iso: s.latest ? new Date(s.latest * 1000).toISOString() : null,
    });
  },
};

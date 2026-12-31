import { isoTime, ok, type ToolDef } from "./types.js";

export const statsTool: ToolDef = {
  name: "stats",
  description:
    "Summarizes the memory store: total entry count, a breakdown by kind, and the timestamps of the oldest and newest entries. Use to get a sense of what's in there before searching, or to spot kinds that have grown stale.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputShape: {},
  async handler(_args, { store, warning }) {
    const s = store.stats();
    return ok({
      ...(warning ? { warning } : {}),
      total: s.total,
      by_kind: s.by_kind,
      earliest: s.earliest,
      latest: s.latest,
      earliest_iso: isoTime(s.earliest),
      latest_iso: isoTime(s.latest),
    });
  },
};

import { z } from "zod";
import { isoDate, ok, type ToolDef } from "./types.js";

export const getTool: ToolDef = {
  name: "get",
  description:
    "Returns one memory entry with its full text and its evidence URLs. `search` and `recent` cut long texts, so call this before you rely on an entry, and always before you follow a runbook.",
  annotations: { readOnlyHint: true, openWorldHint: false },
  inputShape: {
    id: z.number().int().positive().describe("The id from `search` or `recent`."),
  },
  async handler(args, { store }) {
    const row = store.getById(args.id);
    if (!row) throw new Error(`No memory entry with id ${args.id}.`);
    return ok({ ...row, created: isoDate(row.created_at) });
  },
};

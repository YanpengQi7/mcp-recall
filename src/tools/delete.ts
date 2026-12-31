import { z } from "zod";
import { ok, type ToolDef } from "./types.js";

export const deleteTool: ToolDef = {
  name: "delete",
  description:
    "Permanently removes a memory entry and its embedding. Use when a note is wrong, obsolete, or was recorded by mistake. This cannot be undone — prefer `update` if you only want to revise.",
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  inputShape: {
    id: z.number().int().positive().describe("The id of the entry to delete."),
  },
  async handler(args, { store }) {
    const id: number = args.id;
    const deleted = store.delete(id);
    if (!deleted) {
      throw new Error(`No memory entry with id ${id}.`);
    }
    return ok({ deleted: true, id, ...(store.indexProblem ? { note: store.indexProblem } : {}) });
  },
};

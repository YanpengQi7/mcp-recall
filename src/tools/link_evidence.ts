import { z } from "zod";
import { ok, type ToolDef } from "./types.js";

export const linkEvidenceTool: ToolDef = {
  name: "link_evidence",
  description:
    "Attaches an evidence URL (PR, dashboard, doc, ticket, commit) to an existing memory entry. Idempotent: re-adding the same URL is a no-op.",
  annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  inputShape: {
    entry_id: z.number().int().positive().describe("The id of the memory entry to update."),
    url: z.string().min(1).describe("The URL to attach."),
  },
  async handler(args, { store }) {
    const entryId: number = args.entry_id;
    const url: string = args.url;

    const row = store.getById(entryId);
    if (!row) {
      throw new Error(`No memory entry with id ${entryId}.`);
    }

    const urls = row.evidence_urls.slice();
    const added = !urls.includes(url);
    if (added) {
      urls.push(url);
      store.updateEvidenceUrls(entryId, urls);
    }

    return ok({ id: entryId, evidence_urls: urls, added });
  },
};

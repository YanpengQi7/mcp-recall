import { z } from "zod";
import { tryEmbed } from "../embeddings.js";
import { STRUCTURED_IGNORED, bodyFromStructured, hasFields } from "./structured.js";
import { PENDING_NOTE, vectorsMissing } from "./vectors.js";
import { ok, type ToolDef } from "./types.js";

export const updateTool: ToolDef = {
  name: "update",
  description:
    "Revises an existing memory entry in place. Only the fields you pass are changed; omit a field to leave it as-is. The answer holds the old values in `previous`, so a mistake can be put back. If title or body changes, the embedding is recomputed so future search stays accurate. The same pattern-level / de-identification discipline as `record` applies to any text you write.",
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  inputShape: {
    id: z.number().int().positive().describe("The id of the entry to update."),
    kind: z.string().min(1).optional().describe("New free-text category."),
    title: z.string().min(1).optional().describe("New title."),
    body: z.string().optional().describe("New markdown body (replaces the old one)."),
    tags: z.array(z.string()).optional().describe("New full tag list (replaces the old one)."),
    evidence_urls: z
      .array(z.string())
      .optional()
      .describe("New full evidence URL list (replaces the old one)."),
    structured: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Structured fields; if `body` is omitted, the new body is built from these alone. It replaces the whole old body, so pass every section you want to keep."),
  },
  async handler(args, { store }) {
    const id: number = args.id;

    const existing = store.getById(id);
    if (!existing) {
      throw new Error(`No memory entry with id ${id}.`);
    }

    const fields: {
      kind?: string;
      title?: string;
      body?: string;
      tags?: string[];
      evidence_urls?: string[];
    } = {};
    if (args.kind !== undefined) fields.kind = args.kind;
    if (args.title !== undefined) fields.title = args.title;
    if (args.tags !== undefined) fields.tags = args.tags;
    if (args.evidence_urls !== undefined) fields.evidence_urls = args.evidence_urls;

    let newBody: string | undefined = args.body;
    if (newBody === undefined && hasFields(args.structured)) {
      newBody = bodyFromStructured(args.structured);
    }
    if (newBody !== undefined) {
      if (!newBody.trim()) throw new Error("New `body` must not be empty.");
      fields.body = newBody;
    }

    if (Object.keys(fields).length === 0) {
      throw new Error("Nothing to update — provide at least one field.");
    }

    // Recompute embedding if the searchable text (title or body) changed.
    const titleChanged = fields.title !== undefined && fields.title !== existing.title;
    const bodyChanged = fields.body !== undefined && fields.body !== existing.body;
    let embedding: Float32Array | null | undefined;
    if (titleChanged || bodyChanged) {
      const title = fields.title ?? existing.title;
      const body = fields.body ?? existing.body;
      embedding = (await tryEmbed(`${title}\n\n${body}`)).vector;
    }

    // Read again: the entry can have changed while the text was embedded.
    const old = store.getById(id);
    const updated = store.update(id, fields, embedding);
    if (!old || !updated) throw new Error(`No memory entry with id ${id}.`);
    const previous = Object.fromEntries(
      Object.keys(fields).map((name) => [name, old[name as keyof typeof fields]])
    );
    if (embedding === null) vectorsMissing(store);
    return ok({
      updated: true,
      reembedded: Boolean(embedding),
      ...(embedding === null ? { note: PENDING_NOTE } : {}),
      ...(args.body !== undefined && hasFields(args.structured) ? { warning: STRUCTURED_IGNORED } : {}),
      entry: updated,
      previous,
    });
  },
};

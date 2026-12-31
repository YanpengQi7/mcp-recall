import { z } from "zod";
import { tryEmbed } from "../embeddings.js";
import { STRUCTURED_IGNORED, bodyFromStructured, hasFields } from "./structured.js";
import { PENDING_NOTE, addMissingVectors, vectorsMissing } from "./vectors.js";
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
    let pending = false;
    let embedded: { title: string; body: string; vector: Float32Array } | null = null;
    if (titleChanged || bodyChanged) {
      const title = fields.title ?? existing.title;
      const body = fields.body ?? existing.body;
      const { vector } = await tryEmbed(`${title}\n\n${body}`);
      if (vector) embedded = { title, body, vector };
      else pending = true;
    }

    // The entry can have changed while the text was embedded, so `before` can differ from `existing`.
    const result = store.update(id, fields, embedded);
    if (!result) throw new Error(`No memory entry with id ${id}.`);
    const { before, after } = result;
    const previous = Object.fromEntries(
      Object.keys(fields).map((name) => [name, before[name as keyof typeof fields]])
    );
    let problem = store.indexProblem;
    if (pending || problem) vectorsMissing(store);
    else if (after.title !== (embedded ?? before).title || after.body !== (embedded ?? before).body) {
      // Another server changed the entry in between, so the vector was not for the text that is there now.
      vectorsMissing(store);
      problem = await addMissingVectors(store);
    }
    const note = problem ? `Stored. ${problem}` : pending ? PENDING_NOTE : null;
    return ok({
      updated: true,
      reembedded: embedded !== null && !problem,
      ...(note ? { note } : {}),
      ...(args.body !== undefined && hasFields(args.structured) ? { warning: STRUCTURED_IGNORED } : {}),
      entry: after,
      previous,
    });
  },
};

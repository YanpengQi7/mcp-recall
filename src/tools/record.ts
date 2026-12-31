import { z } from "zod";
import { IndexDamaged } from "../db.js";
import { tryEmbed } from "../embeddings.js";
import { STRUCTURED_IGNORED, bodyFromStructured, hasFields } from "./structured.js";
import { isoDate, ok, type ToolDef } from "./types.js";
import { PENDING_NOTE, addMissingVectors, vectorsMissing } from "./vectors.js";

// Cosine distance below this means "almost the same text": `record` refuses it.
// Rewordings of one lesson and notes about different things overlap above this
// limit, so a higher one would refuse notes that should be kept.
const REFUSE_DISTANCE = 0.08;
// Up to here an entry may be the same lesson in other words. It is stored, and the
// answer names the older entries, so that the assistant can compare them.
const SIMILAR_DISTANCE = 0.4;
const MAX_SIMILAR = 3;

const DESCRIPTION = `Records a memory entry for later semantic recall.

**CRITICAL — Before calling this tool, the assistant MUST:**
1. Rewrite the user's content into **pattern-level language** that captures the lesson without specifics. Remove: customer IDs, PII, email addresses, internal hostnames/IPs/bucket names, secrets/tokens, non-public architecture details, vendor contract specifics, exact dollar amounts.
2. Preserve: symptom shape, debugging path, tools used, tradeoffs, the generalizable takeaway.
3. Show the rewritten version to the user and ask for confirmation before calling.

Example transformation:
- Raw: "shopper-api-prod-us-west-2 OOM at 3am, customer abc123 lost order"
- Recorded: "Service OOM during overnight low-traffic window — root cause was cache TTL misconfig, not load. Lesson: pre-deploy load tests should also warm cache."`;

export const recordTool: ToolDef = {
  name: "record",
  description: DESCRIPTION,
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  inputShape: {
    kind: z
      .string()
      .min(1)
      .describe(
        "Free-text category. Suggested values: incident, note, runbook, learning, decision, debug, tip, meeting — but any string is allowed."
      ),
    title: z.string().min(1).describe("Short, searchable one-line title."),
    body: z
      .string()
      .optional()
      .describe(
        "Markdown body. Optional only if `structured` is provided, in which case the body is generated from it. If both are given, only `body` is stored."
      ),
    tags: z
      .array(z.string())
      .optional()
      .describe("Optional list of tags for filtering."),
    evidence_urls: z
      .array(z.string())
      .optional()
      .describe("Optional list of links (PRs, dashboards, docs, tickets)."),
    structured: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        'Optional structured fields, e.g. {symptom, root_cause, fix} for an incident. If provided and `body` is omitted, the body is built from these as markdown headers.'
      ),
    force: z
      .boolean()
      .optional()
      .describe(
        "Skip the near-duplicate guard and record anyway. By default, if a very similar entry already exists, this tool refuses and suggests updating it instead."
      ),
  },
  async handler(args, { store }) {
    const kind: string = args.kind;
    const title: string = args.title;
    const tags: string[] = args.tags ?? [];
    const evidence_urls: string[] = args.evidence_urls ?? [];
    const structured: Record<string, unknown> | undefined = args.structured;
    const force: boolean = args.force ?? false;

    let body: string = args.body ?? "";
    const ignored = body !== "" && hasFields(structured);
    if (!body && hasFields(structured)) {
      body = bodyFromStructured(structured);
    }
    if (!body.trim()) {
      throw new Error("`body` is required (or provide `structured` to generate it).");
    }

    const refuse = (similar_entry: object) =>
      ok({
        recorded: false,
        reason: "near_duplicate",
        similar_entry,
        suggestion:
          "A very similar entry already exists. Consider calling `update` on it, or re-call `record` with force:true to store a separate entry.",
      });

    if (!force) {
      const same = store.findSameText(title, body);
      if (same) return refuse({ id: same.id, kind: same.kind, title: same.title, distance: 0 });
    }

    const { vector } = await tryEmbed(`${title}\n\n${body}`);

    let similar: Array<{ id: number; kind: string; title: string; created: string | null; distance: number }> = [];
    let problem: string | null = null;
    if (vector) {
      problem = await addMissingVectors(store);
      let hits: ReturnType<typeof store.knn> = [];
      try {
        hits = store.knn(vector, MAX_SIMILAR);
      } catch (err) {
        if (!(err instanceof IndexDamaged)) throw err;
        problem = err.message; // the note is worth more than the search for similar ones
      }
      similar = hits
        .filter((hit) => hit.distance <= SIMILAR_DISTANCE)
        .map(({ row, distance }) => ({
          id: row.id,
          kind: row.kind,
          title: row.title,
          created: isoDate(row.created_at),
          distance: Number(distance.toFixed(4)),
        }));
      if (!force && similar[0]?.distance <= REFUSE_DISTANCE) return refuse(similar[0]);
    }

    const created_at = Math.floor(Date.now() / 1000);
    const id = store.insert({ kind, title, body, tags, evidence_urls, created_at }, vector);
    problem = store.indexProblem ?? problem;
    if (!vector || problem) vectorsMissing(store);
    const note = problem ? `Stored. ${problem}` : vector ? null : PENDING_NOTE;

    return ok({
      recorded: true,
      id,
      kind,
      title,
      tags,
      evidence_urls,
      created_at,
      ...(note ? { note } : {}),
      ...(ignored ? { warning: STRUCTURED_IGNORED } : {}),
      ...(similar.length > 0
        ? {
            similar_entries: similar,
            suggestion:
              "Stored. These older entries are close. If one of them is the same lesson, tell the user, and offer to merge: `update` the older entry and `delete` this one.",
          }
        : {}),
    });
  },
};

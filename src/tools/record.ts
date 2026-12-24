import { z } from "zod";
import { embed } from "../embeddings.js";
import { bodyFromStructured } from "./structured.js";
import { ok, type ToolDef } from "./types.js";

// Cosine distance below this means "almost the same text" (~0.92+ similarity).
// This catches repeats, not rewordings. With this model, 12 reworded pairs measured
// 0.12 to 0.36 and 12 pairs of different notes measured 0.05 to 0.53, so a higher
// limit would refuse notes that should be kept.
const DEDUP_DISTANCE = 0.08;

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
        "Markdown body. Optional only if `structured` is provided, in which case the body is generated from it."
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
    if (!body && structured && Object.keys(structured).length > 0) {
      body = bodyFromStructured(structured);
    }
    if (!body.trim()) {
      throw new Error("`body` is required (or provide `structured` to generate it).");
    }

    const embedding = await embed(`${title}\n\n${body}`);

    // Near-duplicate guard: if a very similar memory already exists, don't bloat
    // the store — surface it so the caller can `update` it instead (or `force`).
    if (!force) {
      const nearest = store.knn(embedding, 1)[0];
      if (nearest && nearest.distance <= DEDUP_DISTANCE) {
        return ok({
          recorded: false,
          reason: "near_duplicate",
          similar_entry: {
            id: nearest.row.id,
            kind: nearest.row.kind,
            title: nearest.row.title,
            distance: Number(nearest.distance.toFixed(4)),
          },
          suggestion:
            "A very similar entry already exists. Consider calling `update` on it, or re-call `record` with force:true to store a separate entry.",
        });
      }
    }

    const created_at = Math.floor(Date.now() / 1000);
    const id = store.insert(
      { kind, title, body, tags, evidence_urls, created_at },
      embedding
    );

    return ok({ recorded: true, id, kind, title, tags, evidence_urls, created_at });
  },
};

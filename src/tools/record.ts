import { z } from "zod";
import { embed } from "../embeddings.js";
import { ok, type ToolDef } from "./types.js";

const DESCRIPTION = `Records a memory entry for later semantic recall.

**CRITICAL — Before calling this tool, the assistant MUST:**
1. Rewrite the user's content into **pattern-level language** that captures the lesson without specifics. Remove: customer IDs, PII, email addresses, internal hostnames/IPs/bucket names, secrets/tokens, non-public architecture details, vendor contract specifics, exact dollar amounts.
2. Preserve: symptom shape, debugging path, tools used, tradeoffs, the generalizable takeaway.
3. Show the rewritten version to the user and ask for confirmation before calling.

Example transformation:
- Raw: "shopper-api-prod-us-west-2 OOM at 3am, customer abc123 lost order"
- Recorded: "Service OOM during overnight low-traffic window — root cause was cache TTL misconfig, not load. Lesson: pre-deploy load tests should also warm cache."`;

/** "root_cause" -> "Root cause" */
function humanize(key: string): string {
  const s = key.replace(/[_-]+/g, " ").trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function bodyFromStructured(structured: Record<string, unknown>): string {
  return Object.entries(structured)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .map(([k, v]) => `## ${humanize(k)}\n${String(v).trim()}`)
    .join("\n\n");
}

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
      .record(z.unknown())
      .optional()
      .describe(
        'Optional structured fields, e.g. {symptom, root_cause, fix} for an incident. If provided and `body` is omitted, the body is built from these as markdown headers.'
      ),
  },
  async handler(args, { store }) {
    const kind: string = args.kind;
    const title: string = args.title;
    const tags: string[] = args.tags ?? [];
    const evidence_urls: string[] = args.evidence_urls ?? [];
    const structured: Record<string, unknown> | undefined = args.structured;

    let body: string = args.body ?? "";
    if (!body && structured && Object.keys(structured).length > 0) {
      body = bodyFromStructured(structured);
    }
    if (!body.trim()) {
      throw new Error("`body` is required (or provide `structured` to generate it).");
    }

    const created_at = Math.floor(Date.now() / 1000);
    const embedding = await embed(`${title}\n\n${body}`);
    const id = store.insert(
      { kind, title, body, tags, evidence_urls, created_at },
      embedding
    );

    return ok({ id, kind, title, tags, evidence_urls, created_at });
  },
};

/** Helpers for turning a `structured` dict into a markdown body. */

/** "root_cause" -> "Root cause" */
export function humanize(key: string): string {
  const s = key.replace(/[_-]+/g, " ").trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export const STRUCTURED_IGNORED =
  "`structured` was not stored, because `body` was given and is the whole text of the entry. If `structured` holds something that `body` lacks, call `update` with a `body` that has both.";

export function hasFields(structured: unknown): structured is Record<string, unknown> {
  return Boolean(structured) && Object.keys(structured as object).length > 0;
}

export function bodyFromStructured(structured: Record<string, unknown>): string {
  return Object.entries(structured)
    .map(([k, v]) => [k, valueText(v)])
    .filter(([, text]) => text !== "")
    .map(([k, text]) => `## ${humanize(k)}\n${text}`)
    .join("\n\n");
}

/** Lists and objects become markdown lists. String() would store "[object Object]". */
function valueText(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "object") return String(value).trim();
  const items = Array.isArray(value)
    ? value.map(inlineText)
    : Object.entries(value).map(([k, v]) => `${k}: ${inlineText(v)}`);
  return items.map((item) => `- ${item}`).join("\n");
}

function inlineText(value: unknown): string {
  return typeof value === "string" ? value.trim() : JSON.stringify(value);
}

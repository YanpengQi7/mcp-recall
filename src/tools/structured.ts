/** Helpers for turning a `structured` dict into a markdown body. */

/** "root_cause" -> "Root cause" */
export function humanize(key: string): string {
  const s = key.replace(/[_-]+/g, " ").trim().toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function bodyFromStructured(structured: Record<string, unknown>): string {
  return Object.entries(structured)
    .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
    .map(([k, v]) => `## ${humanize(k)}\n${String(v).trim()}`)
    .join("\n\n");
}

import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { MemoryStore } from "../db.js";

export interface ToolContext {
  store: MemoryStore;
  /** Tells where an older version may have left notes. Shown by the tools that list notes. */
  warning?: string;
}

export interface ToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export interface ToolDef {
  name: string;
  description: string;
  /** Hints for the client, for example to ask before a delete. */
  annotations: ToolAnnotations;
  inputShape: ZodRawShape;
  handler: (args: any, ctx: ToolContext) => Promise<ToolResult>;
}

export function ok(payload: unknown): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

export function fail(message: string): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify({ error: message }, null, 2) }],
    isError: true,
  };
}

/** The start of the text on one line. The `get` tool returns the full text. */
export function snippet(body: string, n = 200): string {
  const flat = body.replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : flat.slice(0, n) + "…";
}

/** The last second of the year 9999. A larger number is most likely in milliseconds. */
const MAX_SECONDS = 253_402_300_799;

/**
 * Unix seconds -> "2026-12-29T10:00:00.000Z". Null for a value that is not a date:
 * one bad row must not break every search that finds it.
 */
export function isoTime(seconds: unknown): string | null {
  if (typeof seconds !== "number" || !(seconds >= 0 && seconds <= MAX_SECONDS)) return null;
  return new Date(seconds * 1000).toISOString();
}

/** Unix seconds -> "2026-12-29", so that the assistant can judge the age of a note. */
export function isoDate(seconds: unknown): string | null {
  return isoTime(seconds)?.slice(0, 10) ?? null;
}

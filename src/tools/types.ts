import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";
import type { MemoryStore } from "../db.js";

export interface ToolContext {
  store: MemoryStore;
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

/** Unix seconds -> "2026-12-29", so that the assistant can judge the age of a note. */
export function isoDate(seconds: number): string {
  return new Date(seconds * 1000).toISOString().slice(0, 10);
}

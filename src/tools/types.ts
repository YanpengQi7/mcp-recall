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

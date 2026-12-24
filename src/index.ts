#!/usr/bin/env node
/**
 * mcp-recall — a local-first structured memory server for Claude Code.
 *
 * Exposes seven tools over stdio: record, search, recent, link_evidence,
 * update, delete, stats.
 * All data lives in a local SQLite file; embeddings run locally via
 * transformers.js. No API keys, no network after the one-time model download.
 */

// The MCP stdio transport owns stdout for JSON-RPC framing. transformers.js and
// other libraries may log to console.log — route everything to stderr so we
// never corrupt the protocol stream.
console.log = (...args: unknown[]) => console.error(...args);
console.info = (...args: unknown[]) => console.error(...args);
console.debug = (...args: unknown[]) => console.error(...args);

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MemoryStore, defaultDbPath } from "./db.js";
import { warmup } from "./embeddings.js";
import { recordTool } from "./tools/record.js";
import { searchTool } from "./tools/search.js";
import { recentTool } from "./tools/recent.js";
import { linkEvidenceTool } from "./tools/link_evidence.js";
import { updateTool } from "./tools/update.js";
import { deleteTool } from "./tools/delete.js";
import { statsTool } from "./tools/stats.js";
import { runExport, runImport } from "./cli.js";
import type { ToolContext, ToolDef } from "./tools/types.js";

const TOOLS: ToolDef[] = [
  recordTool,
  searchTool,
  recentTool,
  linkEvidenceTool,
  updateTool,
  deleteTool,
  statsTool,
];

async function main(): Promise<void> {
  const dbPath = defaultDbPath();
  const store = new MemoryStore(dbPath);
  const ctx: ToolContext = { store };
  console.error(`[mcp-recall] using database at ${dbPath}`);

  // CLI subcommands (export/import) run instead of the MCP server.
  const sub = process.argv[2];
  if (sub === "export") {
    await runExport(store);
    store.close();
    return;
  }
  if (sub === "import") {
    await runImport(store);
    store.close();
    return;
  }

  const server = new McpServer({ name: "mcp-recall", version: "0.1.0" });

  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      { description: tool.description, inputSchema: tool.inputShape },
      (async (args: unknown) => {
        try {
          return await tool.handler(args, ctx);
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [
              { type: "text" as const, text: JSON.stringify({ error: message }, null, 2) },
            ],
            isError: true,
          };
        }
      }) as any
    );
  }

  // Load the embedding model in the background so tool listing is instant.
  warmup().catch((err) => console.error("[mcp-recall] model warmup failed:", err));

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("[mcp-recall] ready (stdio)");

  const shutdown = () => {
    try {
      store.close();
    } finally {
      process.exit(0);
    }
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error("[mcp-recall] fatal:", err);
  process.exit(1);
});

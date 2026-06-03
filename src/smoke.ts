/**
 * Standalone smoke test — exercises the store + embeddings without the MCP layer.
 * Run with: RECALL_DB_PATH=/tmp/recall-smoke.db npm run smoke
 */
import { MemoryStore } from "./db.js";
import { recordTool } from "./tools/record.js";
import { searchTool } from "./tools/search.js";
import { recentTool } from "./tools/recent.js";
import { linkEvidenceTool } from "./tools/link_evidence.js";
import type { ToolContext } from "./tools/types.js";

function payload(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text);
}

async function main() {
  const store = new MemoryStore(process.env.RECALL_DB_PATH ?? "/tmp/recall-smoke.db");
  const ctx: ToolContext = { store };

  console.error("1) record (structured incident, generated body)");
  const rec1 = payload(
    await recordTool.handler(
      {
        kind: "incident",
        title: "Service OOM during overnight low-traffic window",
        structured: {
          symptom: "Pods OOMKilled around 3am despite minimal request volume.",
          root_cause: "Cache TTL misconfig caused unbounded growth, not load.",
          fix: "Bound cache size; pre-deploy load tests now also warm the cache.",
        },
        tags: ["memory", "cache", "oncall"],
      },
      ctx
    )
  );
  console.error("   ->", rec1);

  console.error("2) record (plain note)");
  const rec2 = payload(
    await recordTool.handler(
      {
        kind: "decision",
        title: "Chose SQLite over Postgres for local-first tool",
        body: "Zero external deps and single-file portability outweighed concurrency needs for a single-user tool.",
        tags: ["architecture"],
      },
      ctx
    )
  );
  console.error("   ->", rec2);

  console.error("3) search (semantic)");
  const found = payload(await searchTool.handler({ query: "why did the service run out of memory at night", k: 3 }, ctx));
  console.error("   ->", JSON.stringify(found, null, 2));
  if (found.results[0]?.id !== rec1.id) {
    throw new Error("search did not rank the OOM incident first");
  }

  console.error("4) search with kind_filter");
  const filtered = payload(
    await searchTool.handler({ query: "database choice", k: 5, kind_filter: "decision" }, ctx)
  );
  console.error("   ->", filtered.results.map((r: any) => r.title));
  if (!filtered.results.every((r: any) => r.kind === "decision")) {
    throw new Error("kind_filter leaked other kinds");
  }

  console.error("5) recent");
  const rec = payload(await recentTool.handler({ k: 5 }, ctx));
  console.error("   ->", rec.results.map((r: any) => `${r.id}:${r.title}`));

  console.error("6) link_evidence (idempotent)");
  const link1 = payload(await linkEvidenceTool.handler({ entry_id: rec1.id, url: "https://example.com/pr/1" }, ctx));
  const link2 = payload(await linkEvidenceTool.handler({ entry_id: rec1.id, url: "https://example.com/pr/1" }, ctx));
  console.error("   ->", link1, link2);
  if (link1.added !== true || link2.added !== false) {
    throw new Error("link_evidence idempotency broken");
  }

  store.close();
  console.error("\nALL SMOKE CHECKS PASSED ✅");
}

main().catch((err) => {
  console.error("SMOKE FAILED ❌", err);
  process.exit(1);
});

/**
 * Smoke test with the real embedding model — runs the tools without the MCP layer.
 * Run with: npm run smoke
 * It always uses a new temporary database and ignores RECALL_DB_PATH, so it
 * cannot touch your own memories.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "./db.js";
import { recordTool } from "./tools/record.js";
import { searchTool } from "./tools/search.js";
import { getTool } from "./tools/get.js";
import { recentTool } from "./tools/recent.js";
import { linkEvidenceTool } from "./tools/link_evidence.js";
import { updateTool } from "./tools/update.js";
import { deleteTool } from "./tools/delete.js";
import { statsTool } from "./tools/stats.js";
import type { ToolContext } from "./tools/types.js";

function payload(result: { content: Array<{ text: string }> }): any {
  return JSON.parse(result.content[0].text);
}

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "mcp-recall-smoke-"));
  const store = new MemoryStore(join(dir, "memory.db"));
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

  const full = payload(await getTool.handler({ id: rec1.id }, ctx));
  if (!full.body.endsWith("also warm the cache.")) {
    throw new Error("get did not return the full text");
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

  console.error("7) update (revise body, re-embed)");
  const upd = payload(
    await updateTool.handler(
      {
        id: rec2.id,
        title: "Chose SQLite (+sqlite-vec) over Postgres for local-first tool",
        body: "Single-file portability and zero external deps beat concurrency for a one-user tool; sqlite-vec gives in-process vector search without a separate service.",
        tags: ["architecture", "decision"],
      },
      ctx
    )
  );
  console.error("   ->", upd.updated, "reembedded:", upd.reembedded);
  if (!upd.updated || upd.reembedded !== true) {
    throw new Error("update did not re-embed on body change");
  }
  const afterUpd = payload(
    await searchTool.handler({ query: "in-process vector search single file portability", k: 2 }, ctx)
  );
  if (!afterUpd.results.some((r: any) => r.id === rec2.id)) {
    throw new Error("updated entry not findable by its new content");
  }

  console.error("8) delete (no orphan vector)");
  const del = payload(await deleteTool.handler({ id: rec2.id }, ctx));
  console.error("   ->", del);
  const vecCount = store.db
    .prepare(`SELECT count(*) AS n FROM memory_vec WHERE entry_id = ?`)
    .get(rec2.id) as { n: number };
  if (del.deleted !== true || vecCount.n !== 0) {
    throw new Error("delete left an orphan vector or failed");
  }
  let deleteAgainErrored = false;
  try {
    await deleteTool.handler({ id: rec2.id }, ctx);
  } catch {
    deleteAgainErrored = true;
  }
  if (!deleteAgainErrored) {
    throw new Error("deleting a missing id should error");
  }

  console.error("9) hybrid search finds exact keyword (OOMKilled)");
  const kw = payload(await searchTool.handler({ query: "OOMKilled", k: 3 }, ctx));
  console.error("   ->", kw.results.map((r: any) => `${r.id}[${r.matched}]`));
  const oomHit = kw.results.find((r: any) => r.id === rec1.id);
  if (!oomHit || !oomHit.matched.includes("keyword")) {
    throw new Error("hybrid search did not match the exact keyword via FTS");
  }

  console.error("10) dedup guard refuses a near-duplicate");
  const dup = payload(
    await recordTool.handler(
      {
        kind: "incident",
        title: "Service OOM during overnight low-traffic window",
        structured: {
          symptom: "Pods OOMKilled around 3am despite minimal request volume.",
          root_cause: "Cache TTL misconfig caused unbounded growth, not load.",
          fix: "Bound cache size; pre-deploy load tests now also warm the cache.",
        },
      },
      ctx
    )
  );
  console.error("   ->", dup.recorded, dup.reason);
  if (dup.recorded !== false || dup.reason !== "near_duplicate" || dup.similar_entry.id !== rec1.id) {
    throw new Error("dedup guard did not fire on a near-duplicate");
  }
  const forced = payload(
    await recordTool.handler(
      { kind: "incident", title: "Service OOM during overnight low-traffic window", body: "dup", force: true },
      ctx
    )
  );
  if (forced.recorded !== true) {
    throw new Error("force:true should record despite duplicate");
  }
  await deleteTool.handler({ id: forced.id }, ctx); // clean up the forced dup

  console.error("11) stats");
  const stats = payload(await statsTool.handler({}, ctx));
  console.error("   ->", JSON.stringify({ total: stats.total, by_kind: stats.by_kind }));
  if (stats.total !== 1 || !stats.by_kind.some((b: any) => b.kind === "incident")) {
    throw new Error(`stats wrong: expected 1 entry, got ${stats.total}`);
  }

  store.close();
  rmSync(dir, { recursive: true });
  console.error("\nALL SMOKE CHECKS PASSED ✅");
}

main().catch((err) => {
  console.error("SMOKE FAILED ❌", err);
  process.exit(1);
});

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const dir = mkdtempSync(join(tmpdir(), "mcp-recall-test-"));
const client = new Client({ name: "test", version: "0" });

before(async () => {
  // connect() sends `initialize` and waits for the answer.
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        new URL("./fake-embedder.js", import.meta.url).href,
        fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      ],
      env: { RECALL_DB_PATH: join(dir, "memory.db") },
      stderr: "ignore",
    })
  );
});

after(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  return { isError: result.isError ?? false, ...JSON.parse(result.content[0].text) };
}

test("the server tells the model when to use it", () => {
  const text = client.getInstructions();
  assert.match(text, /Before you investigate an error/);
  assert.ok(text.length < 4096); // Claude Code cuts longer instructions
});

test("initialize", () => {
  assert.equal(client.getServerVersion().name, "mcp-recall");
  assert.ok(client.getServerCapabilities().tools);
});

test("tools/list", async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    ["delete", "get", "link_evidence", "recent", "record", "search", "stats", "update"]
  );
  assert.deepEqual(
    tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort(),
    ["get", "recent", "search", "stats"]
  );
  const search = tools.find((t) => t.name === "search");
  assert.deepEqual(search.inputSchema.required, ["query"]);
  assert.deepEqual(
    Object.keys(search.inputSchema.properties).sort(),
    ["k", "kind_filter", "query", "tags_filter"]
  );
});

test("record, then search", async () => {
  const saved = await call("record", {
    kind: "incident",
    title: "Service OOM at night",
    structured: { root_cause: "Cache TTL was wrong." },
    tags: ["cache"],
  });
  assert.equal(saved.recorded, true);

  const found = await call("search", {
    query: "OOM at night",
    kind_filter: "incident",
    tags_filter: ["cache"],
  });
  assert.equal(found.count, 1);
  assert.equal(found.results[0].id, saved.id);
  assert.equal(found.results[0].matched, "semantic+keyword");
  assert.match(found.results[0].snippet, /Root cause Cache TTL was wrong/);
});

test("a tool error is an error result, and the server goes on", async () => {
  const missing = await call("delete", { id: 999 });
  assert.equal(missing.isError, true);
  assert.match(missing.error, /No memory entry with id 999/);
  assert.equal((await call("stats", {})).total, 1);
});

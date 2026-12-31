/**
 * The real server against a model host that accepts connections and never answers,
 * as a blocked or broken network path does. No test here downloads the model.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

for (const [name, answer] of [
  ["never answers", () => {}],
  ["stops in the middle of a file", (res) => res.writeHead(200, { "content-length": 1000 }).write("{")],
]) {
  test(`the tools work while the model host ${name}`, { timeout: 60_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "mcp-recall-test-"));
    let requests = 0;
    const host = createServer((req, res) => {
      requests++;
      answer(res);
    });
    await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));

    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
        env: {
          RECALL_DB_PATH: join(dir, "memory.db"),
          RECALL_MODEL_CACHE: join(dir, "model"),
          RECALL_MODEL_HOST: `http://127.0.0.1:${host.address().port}`,
          RECALL_MODEL_WAIT_MS: "1000",
          RECALL_MODEL_STALL_MS: "3000",
        },
        stderr: "ignore",
      })
    );
    const call = async (tool, args) =>
      JSON.parse((await client.callTool({ name: tool, arguments: args })).content[0].text);

    try {
      const started = Date.now();
      const saved = await call("record", { kind: "tip", title: "bound the cache", body: "It had no limit." });
      assert.equal(saved.recorded, true);
      const loading = await call("search", { query: "cache limit" });
      assert.match(loading.note, /Keyword search only.*still loading/);
      assert.equal(loading.results[0].id, saved.id);
      assert.ok(Date.now() - started < 2900, "the calls did not wait for the download");
      assert.ok(requests > 0, "the server did ask the host");

      // After the stall limit the download fails, and the tool says why.
      await new Promise((resolve) => setTimeout(resolve, 3500));
      const failed = await call("search", { query: "cache limit" });
      assert.match(failed.note, /could not be loaded: .*no data from 127\.0\.0\.1:\d+ for 3 s/);
      assert.equal(failed.results[0].id, saved.id);
    } finally {
      await client.close();
      host.closeAllConnections();
      host.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("a sign-in page is not kept as a model file, and a damaged file is named", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "mcp-recall-test-"));
  let requests = 0;
  const host = createServer((req, res) => {
    requests++;
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end("<html>Please sign in</html>");
  });
  await new Promise((resolve) => host.listen(0, "127.0.0.1", resolve));
  const cache = join(dir, "model");
  /** The note of one search on a new server. */
  const searchNote = async () => {
    const client = new Client({ name: "test", version: "0" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
        env: {
          RECALL_DB_PATH: join(dir, "memory.db"),
          RECALL_MODEL_CACHE: cache,
          RECALL_MODEL_HOST: `http://127.0.0.1:${host.address().port}`,
        },
        stderr: "ignore",
      })
    );
    try {
      const result = await client.callTool({ name: "search", arguments: { query: "cache" } });
      return JSON.parse(result.content[0].text).note;
    } finally {
      await client.close();
    }
  };

  try {
    for (let start = 0; start < 2; start++) {
      requests = 0;
      assert.match(await searchNote(), /127\.0\.0\.1:\d+ sent a web page instead of a model file/);
      assert.ok(requests > 0, "each start asks the host again");
    }

    // What older versions left behind.
    const folder = join(cache, "Xenova", "all-MiniLM-L6-v2");
    mkdirSync(folder, { recursive: true });
    for (const file of ["config.json", "tokenizer.json", "tokenizer_config.json"]) {
      writeFileSync(join(folder, file), "<html>Please sign in</html>");
    }
    mkdirSync(join(folder, "onnx"));
    writeFileSync(join(folder, "onnx", "model_quantized.onnx"), "<html>Please sign in</html>");
    requests = 0;
    const note = await searchNote();
    assert.equal(requests, 0);
    assert.ok(note.includes(`Delete the folder ${folder} to download them again`), note);
  } finally {
    host.closeAllConnections();
    host.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

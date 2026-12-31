import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { MemoryStore } from "../dist/db.js";
import { linkEvidenceTool } from "../dist/tools/link_evidence.js";
import { fakeEmbed } from "./fake-embedder.js";

let dir;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "mcp-recall-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A database as the versions before `user_version = 1` wrote it. */
async function oldDatabase(path, { withFts }) {
  const db = new Database(path);
  sqliteVec.load(db);
  db.exec(`
    CREATE TABLE memory_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]', evidence_urls TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL);
    CREATE VIRTUAL TABLE memory_vec USING vec0(
      entry_id INTEGER PRIMARY KEY, embedding float[384] distance_metric=cosine);`);
  if (withFts) db.exec("CREATE VIRTUAL TABLE memory_fts USING fts5(title, body)");
  const notes = [["Cache had no limit", "Pods were OOMKilled."], ["Postgres 数据库连接池耗尽", "事务太长。"]];
  for (const [i, [title, body]] of notes.entries()) {
    db.prepare(
      `INSERT INTO memory_entries (kind, title, body, tags, evidence_urls, created_at)
       VALUES ('incident', ?, ?, '["a"]', '["https://example.com"]', 1700000000)`
    ).run(title, body);
    const vector = await fakeEmbed(`${title}\n\n${body}`);
    db.prepare("INSERT INTO memory_vec VALUES (?, ?)").run(BigInt(i + 1), Buffer.from(vector.buffer));
    if (withFts) db.prepare("INSERT INTO memory_fts (rowid, title, body) VALUES (?, ?, ?)").run(i + 1, title, body);
  }
  db.close();
}

for (const withFts of [true, false]) {
  test(`an old database ${withFts ? "with" : "without"} a keyword index keeps its entries`, async () => {
    const path = join(dir, "memory.db");
    await oldDatabase(path, { withFts });
    for (let start = 0; start < 2; start++) {
      const store = new MemoryStore(path);
      assert.deepEqual(store.getById(1), {
        id: 1,
        kind: "incident",
        title: "Cache had no limit",
        body: "Pods were OOMKilled.",
        tags: ["a"],
        evidence_urls: ["https://example.com"],
        created_at: 1700000000,
      });
      assert.deepEqual(store.ftsSearch("OOMKilled", 5).map((h) => h.id), [1]);
      assert.deepEqual(store.ftsSearch("连接池", 5).map((h) => h.id), [2]);
      assert.equal(store.knn(await fakeEmbed("Cache had no limit"), 5)[0].row.id, 1);
      assert.equal(store.entriesWithoutVector().length, 0);
      store.close();
    }
  });
}

test("a database path that starts with ~ is in the home folder", () => {
  const home = join(dir, "home");
  const env = { RECALL_DB_PATH: "~/notes/memory.db", HOME: home, USERPROFILE: home };
  cli("import", JSON.stringify({ kind: "tip", title: "a", body: "one" }), { cwd: dir, env });
  assert.ok(existsSync(join(home, "notes", "memory.db")));
  assert.ok(!existsSync(join(dir, "~")));
});

/** Runs `mcp-recall <command>` on memory.db in `dir`. */
function cli(command, input, { fake = true, env = {}, cwd } = {}) {
  const result = spawnSync(
    process.execPath,
    [
      ...(fake ? ["--import", new URL("./fake-embedder.js", import.meta.url).href] : []),
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      command,
    ],
    { input, cwd, encoding: "utf8", env: { ...process.env, RECALL_DB_PATH: join(dir, "memory.db"), ...env } }
  );
  assert.equal(result.status, 0, result.stderr);
  return result;
}

test("import skips entries that are already stored", () => {
  const lines = [
    { kind: "tip", title: "a", body: "one", tags: ["x"], created_at: 1700000000 },
    { kind: "tip", title: "a", body: "two" },
    { kind: "note", title: "a", body: "one" },
  ].map((row) => JSON.stringify(row) + "\n");
  assert.match(cli("import", lines.join("")).stderr, /imported 3 entries, already stored 0, skipped 0/);
  const exported = cli("export").stdout;
  assert.equal(exported.trim().split("\n").length, 3);
  assert.match(cli("import", exported).stderr, /imported 0 entries, already stored 3, skipped 0/);
});

test("import skips bad lines and stores the good ones", () => {
  const good = { kind: "tip", title: "a", body: "one" };
  const lines = [
    null,
    { ...good, body: { text: "one" } },
    { ...good, tags: "x" },
    { ...good, created_at: "yesterday" },
    good,
  ].map((row) => JSON.stringify(row) + "\n");
  assert.match(cli("import", lines.join("")).stderr, /imported 1 entry, already stored 0, skipped 4/);
});

test("import reads a date as text, in seconds or in milliseconds", () => {
  const dates = ["2026-01-01", "2026-01-01T00:00:00Z", 1767225600, 1767225600000];
  const lines = dates.map((created_at, i) => JSON.stringify({ kind: "tip", title: `t${i}`, body: "x", created_at }) + "\n");
  cli("import", lines.join(""));
  const exported = cli("export").stdout.trim().split("\n").map((line) => JSON.parse(line).created_at);
  assert.deepEqual(exported, dates.map(() => 1767225600));
});

test("import stores the entries when the model cannot be loaded", () => {
  const lines = ["one", "two"].map((title) => JSON.stringify({ kind: "tip", title, body: "x" }) + "\n");
  const { stderr } = cli("import", lines.join(""), {
    fake: false,
    // Nothing listens on port 1, so the connection is refused at once.
    env: { RECALL_MODEL_HOST: "http://127.0.0.1:1", RECALL_MODEL_CACHE: join(dir, "model") },
  });
  assert.match(stderr, /imported 2 entries, already stored 0, skipped 0/);
  assert.match(stderr, /2 of them only by keyword for now/);
  const store = new MemoryStore(join(dir, "memory.db"));
  assert.equal(store.entriesWithoutVector().length, 2);
  store.close();
});

test("two servers that link evidence at the same time lose no URL", async () => {
  const path = join(dir, "memory.db");
  const store = new MemoryStore(path);
  const entry = { kind: "note", title: "a", body: "b", tags: [], evidence_urls: [], created_at: 1700000000 };
  const id = store.insert(entry, null);
  const other = new Database(path, { timeout: 0 });
  const otherLinks = () =>
    other.prepare(`UPDATE memory_entries SET evidence_urls = '["https://example.com/other"]' WHERE id = ?`).run(id);

  // The other server writes right after this one has read the entry.
  let locked = false;
  const read = store.getById.bind(store);
  store.getById = (rowId) => {
    const row = read(rowId);
    try {
      otherLinks();
    } catch (err) {
      assert.equal(err.code, "SQLITE_BUSY");
      locked = true; // it has to wait, and then reads the new list
    }
    return row;
  };
  await linkEvidenceTool.handler({ entry_id: id, url: "https://example.com/mine" }, { store });
  assert.ok(locked, "the other server could write between the read and the write");
  assert.deepEqual(read(id).evidence_urls, ["https://example.com/mine"]);
  other.close();
  store.close();
});

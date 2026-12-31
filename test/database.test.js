import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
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
function cli(command, input, { fake = true, env = {}, cwd, status = 0 } = {}) {
  const result = spawnSync(
    process.execPath,
    [
      ...(fake ? ["--import", new URL("./fake-embedder.js", import.meta.url).href] : []),
      fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      command,
    ],
    { input, cwd, encoding: "utf8", env: { ...process.env, RECALL_DB_PATH: join(dir, "memory.db"), ...env } }
  );
  assert.equal(result.status, status, result.stderr);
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
    { ...good, created_at: { year: 2026 } },
    good,
  ].map((row) => JSON.stringify(row) + "\n");
  assert.match(cli("import", lines.join("")).stderr, /imported 1 entry, already stored 0, skipped 4/);
});

test("import reads a date as text, in seconds or in milliseconds", () => {
  const dates = ["2026-01-01", "2026-01-01T00:00:00Z", "1767225600", 1767225600, 1767225600000];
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

test("notes with odd values from an older version survive export and import", () => {
  const store = new MemoryStore(join(dir, "memory.db"));
  const dates = [-86400, 1767225600000000, "yesterday"];
  for (const [i, created_at] of dates.entries()) {
    store.insert({ kind: "tip", title: `t${i}`, body: "x", tags: [], evidence_urls: [], created_at }, null);
  }
  store.db.prepare(`UPDATE memory_entries SET evidence_urls = '"https://example.com/1"'`).run();
  store.addEvidenceUrl(1, "https://example.com/2");
  store.close();

  const exported = cli("export").stdout;
  const env = { RECALL_DB_PATH: join(dir, "copy.db") };
  assert.match(cli("import", exported, { env }).stderr, /imported 3 entries, already stored 0, skipped 0/);
  assert.equal(cli("export", "", { env }).stdout, exported);
  const rows = exported.trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(rows.map((row) => row.created_at), dates);
  assert.deepEqual(rows[0].evidence_urls, ["https://example.com/1", "https://example.com/2"]);
  assert.match(cli("import", '{"kind":"tip","title":"a","body":"b","tags":[2026]}', { env }).stderr, /imported 1 entry/);
});

/** Starts a real server on memory.db in `dir`. */
async function serve({ env = {}, cwd } = {}) {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [
        "--import",
        new URL("./fake-embedder.js", import.meta.url).href,
        fileURLToPath(new URL("../dist/index.js", import.meta.url)),
      ],
      cwd,
      env: { RECALL_DB_PATH: join(dir, "memory.db"), ...env },
      stderr: "ignore",
    })
  );
  return {
    call: async (name, args = {}) =>
      JSON.parse((await client.callTool({ name, arguments: args })).content[0].text),
    close: () => client.close(),
  };
}

test("a note with a Unicode line separator survives export and import", () => {
  const line = JSON.stringify({ kind: "tip", title: "a\u2028b", body: "one\u2029two\r\nthree", tags: ["c\u2028d"], evidence_urls: [], created_at: 1700000000 });
  assert.match(cli("import", `${line}\r\n\r\n${line}`).stderr, /imported 1 entry, already stored 1, skipped 0/);
  assert.equal(cli("export").stdout, line + "\n");
});

test("the server names a database that an older version left in a folder named ~", async () => {
  const home = join(dir, "home");
  const project = join(dir, "project");
  const old = join(project, "~", "notes", "memory.db");
  mkdirSync(join(project, "~", "notes"), { recursive: true });
  writeFileSync(old, "not opened");
  const env = { RECALL_DB_PATH: "~/notes/memory.db", HOME: home, USERPROFILE: home };
  const warnings = async () => {
    const server = await serve({ env, cwd: project });
    try {
      const found = [];
      for (const [name, args] of [["search", { query: "x" }], ["recent"], ["stats"]]) {
        found.push((await server.call(name, args)).warning);
      }
      return found;
    } finally {
      await server.close();
    }
  };
  for (const warning of await warnings()) assert.ok(warning?.includes(join("project", "~", "notes", "memory.db")), warning);
  assert.equal(readFileSync(old, "utf8"), "not opened");

  renameSync(old, `${old}.moved`);
  assert.deepEqual(await warnings(), [undefined, undefined, undefined]);

  // Some users may have made a link named ~ to the home folder. Then it is one file.
  rmSync(join(project, "~"), { recursive: true });
  symlinkSync(home, join(project, "~"), "junction");
  assert.deepEqual(await warnings(), [undefined, undefined, undefined]);
});

test("processes that open a new database at the same time all succeed", async () => {
  const path = join(dir, "memory.db");
  const code = `
    const { MemoryStore } = await import(${JSON.stringify(new URL("../dist/db.js", import.meta.url).href)});
    while (Date.now() < ${Date.now() + 1500});
    for (let i = 0; i < 20; i++) new MemoryStore(${JSON.stringify(path)} + i).close();`;
  const run = () =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", code]);
      let stderr = "";
      child.stderr.on("data", (data) => (stderr += data));
      child.on("close", () => resolve(stderr));
    });
  assert.deepEqual(await Promise.all([run(), run(), run()]), ["", "", ""]);
});

test("two servers that update one entry at the same time leave the vector of the stored text", async () => {
  const env = { FAKE_EMBED_MS: "300" };
  const servers = await Promise.all([serve({ env }), serve({ env })]);
  try {
    const { id } = await servers[0].call("record", { kind: "tip", title: "old title", body: "old body" });
    await Promise.all([
      servers[0].call("update", { id, title: "alpha beta" }),
      servers[1].call("update", { id, body: "gamma delta" }),
    ]);
  } finally {
    await Promise.all(servers.map((server) => server.close()));
  }
  const store = new MemoryStore(join(dir, "memory.db"));
  const { title, body } = store.getById(1);
  assert.deepEqual([title, body], ["alpha beta", "gamma delta"]);
  assert.ok(store.distanceTo(await fakeEmbed(`${title}\n\n${body}`), 1) < 1e-6);
  store.close();
});

/** Overwrites the first page of one table, as a broken disk could do. */
function damage(path, table) {
  const db = new Database(path);
  const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_master WHERE name = ?").get(table);
  const size = db.pragma("page_size", { simple: true });
  db.pragma("wal_checkpoint(TRUNCATE)");
  db.close();
  const file = readFileSync(path);
  file.fill(0, (rootpage - 1) * size, rootpage * size);
  writeFileSync(path, file);
}

for (const [table, matched] of [
  ["memory_vec_chunks", "keyword"],
  ["memory_vec_rowids", "semantic+keyword"],
  ["memory_vec_vector_chunks00", "keyword"],
  ["memory_fts_data", "semantic"],
]) {
  test(`notes can be found, stored and changed while ${table} is damaged, and rebuild repairs it`, async () => {
    const path = join(dir, "memory.db");
    const first = new MemoryStore(path);
    // More than the 30 candidates of each search, so that "queue stuck" is found by keyword only.
    const others = Array.from({ length: 40 }, () => "disk full");
    for (const title of ["disk full", "cache cold", "queue stuck", ...others]) {
      const entry = { kind: "tip", title, body: "x", tags: [], evidence_urls: [], created_at: 1700000000 };
      first.insert(entry, await fakeEmbed(`${title}\n\nx`));
    }
    first.close();
    damage(path, table);

    const server = await serve();
    try {
      const found = await server.call("search", { query: "disk full" });
      assert.deepEqual([found.results[0].title, found.results[0].matched], ["disk full", matched]);
      assert.match(found.note, /search index in .*memory\.db is damaged.*rebuild/);
      const both = await server.call("search", { query: "disk full disk full stuck" });
      assert.deepEqual([both.error, both.count], [undefined, 5]);
      const saved = await server.call("record", { kind: "tip", title: "node drained", body: "y" });
      assert.equal(saved.recorded, true);
      assert.match(saved.note, /^Stored\. The search index .* is damaged/);
      const updated = await server.call("update", { id: 2, body: "warm it" });
      assert.match(updated.note, /^Stored\. The search index .* is damaged/);
      assert.equal((await server.call("delete", { id: 3 })).deleted, true);

      // The server stays open during the rebuild.
      const before = cli("export").stdout;
      assert.match(cli("rebuild", "").stderr, /all entries have new vectors/);
      assert.equal(cli("export").stdout, before);
      assert.equal(before.trim().split("\n").length, 43);
      assert.ok(readdirSync(dir).some((name) => name.startsWith("memory.db.before-rebuild-")));
      for (const [query, id] of [["warm it", 2], ["node drained", saved.id]]) {
        const again = await server.call("search", { query });
        assert.equal(again.note, undefined);
        assert.deepEqual([again.results[0].id, again.results[0].matched], [id, "semantic+keyword"]);
      }
      const next = await server.call("record", { kind: "tip", title: "last one", body: "z" });
      assert.deepEqual([next.id, next.note], [saved.id + 1, undefined]);
    } finally {
      await server.close();
    }
  });
}

test("search says so when the keyword index cannot be opened", async () => {
  const path = join(dir, "memory.db");
  cli("import", JSON.stringify({ kind: "tip", title: "a", body: "one" }));
  const db = new Database(path);
  db.unsafeMode(true);
  db.exec("DELETE FROM memory_fts_config"); // SQLite reports this one as SQLITE_ERROR, not as SQLITE_CORRUPT
  db.close();
  const server = await serve();
  try {
    const found = await server.call("search", { query: "one" });
    assert.equal(found.results[0].matched, "semantic");
    assert.match(found.note, /search index in .*memory\.db is damaged.*rebuild/);
  } finally {
    await server.close();
  }
});

test("rebuild changes nothing when the notes themselves are damaged", async () => {
  const path = join(dir, "memory.db");
  cli("import", JSON.stringify({ kind: "tip", title: "a", body: "one" }));
  damage(path, "idx_kind");
  const store = new MemoryStore(path);
  const schema = () => store.db.prepare("SELECT * FROM sqlite_master").all();
  const before = schema();
  await assert.rejects(store.rebuildIndexes(join(dir, "copy.db")), /nothing was changed/);
  assert.deepEqual(schema(), before);
  assert.equal(store.getById(1).body, "one");
  store.close();
});

test("export saves the readable notes of a damaged file, and names the others", () => {
  const path = join(dir, "memory.db");
  const line = (i) => JSON.stringify({ kind: "tip", title: `note ${i}`, body: "x".repeat(300), created_at: 1700000000 - i });
  cli("import", Array.from({ length: 100 }, (_, i) => line(i + 1)).join("\n"));
  const all = cli("export");
  assert.equal(all.stdout.split("\n").length, 101);

  const db = new Database(path);
  const { rootpage } = db.prepare("SELECT rootpage FROM sqlite_master WHERE name = 'memory_entries'").get();
  const size = db.pragma("page_size", { simple: true });
  db.close();
  const file = readFileSync(path);
  // The root page is a list of the pages with the rows. Damage the page in the middle of it.
  const root = file.subarray((rootpage - 1) * size, rootpage * size);
  assert.equal(root[0], 5);
  const cell = root.readUInt16BE(12 + 2 * Math.floor(root.readUInt16BE(3) / 2));
  file.fill(0, (root.readUInt32BE(cell) - 1) * size, root.readUInt32BE(cell) * size);
  writeFileSync(path, file);

  const saved = cli("export", "", { status: 1 });
  const titles = saved.stdout.trim().split("\n").map((text) => JSON.parse(text).title);
  const lost = saved.stderr.match(/could not be read: ([\d, ]+)\./)[1].split(", ").map((id) => `note ${id}`);
  assert.ok(lost.length > 0 && lost.length < 20, saved.stderr);
  assert.equal(new Set([...titles, ...lost]).size, 100);
  assert.equal(titles.length + lost.length, 100);
});

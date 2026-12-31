import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MemoryStore } from "../dist/db.js";
import { EMBEDDING_DIM, ModelNotReady, setEmbedder } from "../dist/embeddings.js";
import { getTool } from "../dist/tools/get.js";
import { linkEvidenceTool } from "../dist/tools/link_evidence.js";
import { recordTool } from "../dist/tools/record.js";
import { recentTool } from "../dist/tools/recent.js";
import { searchTool } from "../dist/tools/search.js";
import { statsTool } from "../dist/tools/stats.js";
import { updateTool } from "../dist/tools/update.js";
import { fakeEmbed } from "./fake-embedder.js";

const MONTH = 60 * 60 * 24 * 30;
const now = () => Math.floor(Date.now() / 1000);

let store;

beforeEach(() => {
  setEmbedder(fakeEmbed);
  store = new MemoryStore(":memory:");
});
afterEach(() => store.close());

async function call(tool, args) {
  return JSON.parse((await tool.handler(args, { store })).content[0].text);
}

/** Write an entry directly, without the dedup guard and with a chosen date. */
async function insert({ kind = "note", title, body = "", tags = [], created_at = now() }) {
  const embedding = await fakeEmbed(`${title}\n\n${body}`);
  return store.insert({ kind, title, body, tags, evidence_urls: [], created_at }, embedding);
}

/** 20 incidents that all match "database timeout" better than the one decision does. */
async function insertCrowd() {
  for (let i = 0; i < 20; i++) {
    await insert({ kind: "incident", title: "database timeout", body: `case${i}`, tags: ["oncall"] });
  }
  return insert({
    kind: "decision",
    title: "Use a queue between the two services",
    body: "It keeps a slow database from blocking the web tier.",
    tags: ["architecture", "queue"],
  });
}

test("kind_filter finds the only decision behind 20 better matches", async () => {
  const id = await insertCrowd();
  const found = await call(searchTool, { query: "database timeout", kind_filter: "decision" });
  assert.deepEqual(found.results.map((r) => r.id), [id]);
  assert.equal(found.results[0].matched, "semantic+keyword");
});

test("tags_filter needs all tags, and finds a match behind 20 better ones", async () => {
  const id = await insertCrowd();
  const ids = async (args) =>
    (await call(searchTool, { query: "database timeout", ...args })).results.map((r) => r.id);
  assert.deepEqual(await ids({ tags_filter: ["queue"] }), [id]);
  assert.deepEqual(await ids({ tags_filter: ["queue", "architecture"] }), [id]);
  assert.deepEqual(await ids({ tags_filter: ["queue", "oncall"] }), []);
  assert.deepEqual(await ids({ tags_filter: ["queue"], kind_filter: "decision" }), [id]);
  assert.deepEqual(await ids({ tags_filter: ["queue"], kind_filter: "incident" }), []);
});

test("a filter that matches more than k entries returns k, best first", async () => {
  await insertCrowd();
  const found = await call(searchTool, { query: "timeout case7", k: 3, kind_filter: "incident" });
  assert.equal(found.count, 3);
  assert.match(found.results[0].snippet, /case7/);
});

test("a filter does not make the keyword search of a large store slow", () => {
  store.db.transaction(() => {
    for (let i = 0; i < 4000; i++) {
      store.insert({ kind: "incident", title: "database timeout", body: `case ${i}`, tags: [], evidence_urls: [], created_at: i }, null);
    }
  })();
  const times = [1, 2, 3].map(() => {
    const start = performance.now();
    assert.equal(store.ftsSearch("database timeout case", 30, { kind: "incident" }).length, 30);
    return performance.now() - start;
  });
  assert.ok(Math.min(...times) < 150, `${times} ms`);
});

test("empty filters do not filter", async () => {
  await insertCrowd();
  const found = await call(searchTool, { query: "queue", k: 50, kind_filter: "", tags_filter: [] });
  assert.equal(found.count, 21);
});

/** An embedder where the first word of a text decides its cosine to the query. */
function embedByCosine(cosines) {
  return async (text) => {
    const cos = cosines[text.split(/\s/)[0]] ?? 0;
    const vector = new Array(EMBEDDING_DIM).fill(0);
    vector[0] = cos;
    vector[1] = Math.sqrt(1 - cos * cos);
    return Float32Array.from(vector);
  };
}

test("the score is the cosine similarity plus at most 0.2 for matching words", async () => {
  const embed = embedByCosine({ query: 1, close: 0.6, exact: 0.58, filler: 0.5, far: 0.1 });
  setEmbedder(embed);
  const add = async (title, body) =>
    store.insert(
      { kind: "note", title, body, tags: [], evidence_urls: [], created_at: now() },
      await embed(title)
    );
  await add("close", "hay");
  await add("exact", "needle");
  await add("far", "needle");
  // More fillers than the candidate pool of 30, so only the keyword search finds "far".
  for (let i = 0; i < 40; i++) await add("filler", "hay");

  const { results } = await call(searchTool, { query: "query needle", k: 10 });
  assert.deepEqual(results.slice(0, 2).map((r) => [r.title, r.matched]), [
    ["exact", "semantic+keyword"],
    ["close", "semantic"],
  ]);
  assert.equal(results[1].score, 0.6);
  assert.ok(results[0].score > 0.6 && results[0].score < 0.78);

  assert.ok(Math.abs(store.distanceTo(await embed("query"), 3) - 0.9) < 1e-6);
});

test("age does not lower the score, and decides only between equal scores", async () => {
  const old = await insert({ title: "rotate the signing key", created_at: now() - 48 * MONTH });
  const other = await insert({ title: "rotate the log files" });
  const found = await call(searchTool, { query: "rotate the signing key" });
  assert.deepEqual(found.results.map((r) => r.id), [old, other]);
  assert.equal(found.results[1].created, new Date().toISOString().slice(0, 10));

  const same = await insert({ title: "rotate the signing key" });
  const again = await call(searchTool, { query: "rotate the signing key" });
  assert.deepEqual(again.results.map((r) => r.id), [same, old, other]);
});

test("keyword search works for Chinese and for accented words", async () => {
  setEmbedder(async () => {
    throw new ModelNotReady("off"); // keyword search only
  });
  const add = (title, body) =>
    store.insert({ kind: "note", title, body, tags: [], evidence_urls: [], created_at: now() }, null);
  const pool = add("数据库连接池耗尽", "所有线程都在等待空闲连接。");
  const cert = add("证书过期 on nginx", "代理没有重新加载证书文件。");
  const cafe = add("Déploiement échoué", "Le délai était trop court.");
  const ids = async (query) => (await call(searchTool, { query })).results.map((r) => r.id);
  assert.deepEqual(await ids("连接池满了怎么办"), [pool]);
  assert.deepEqual(await ids("证书"), [cert]);
  assert.deepEqual(await ids("nginx证书"), [cert]);
  assert.deepEqual(await ids("échoué"), [cafe]);
  assert.deepEqual(await ids("“” * ( ) - NEAR \" '"), []);
  assert.equal((await call(getTool, { id: pool })).title, "数据库连接池耗尽");
});

test("get returns the full text that search and recent cut", async () => {
  const body = "1. Stop writes.\n".repeat(50) + "51. Start writes.";
  const id = await insert({ kind: "runbook", title: "Fail over", body });
  assert.ok((await call(searchTool, { query: "fail over" })).results[0].snippet.length < 210);
  assert.equal((await call(getTool, { id })).body, body);
  await assert.rejects(call(getTool, { id: 999 }), /No memory entry with id 999/);
});

test("without the model, notes are stored and found by keyword, and get their vectors later", async () => {
  const before = await call(recordTool, { kind: "tip", title: "drain the node first", body: "Then restart it." });
  let working = false;
  setEmbedder(async (text) => {
    if (!working) throw new ModelNotReady("The model is still loading.");
    return fakeEmbed(text);
  });
  const vectors = () => store.db.prepare("SELECT count(*) AS n FROM memory_vec").get().n;

  const saved = await call(recordTool, { kind: "tip", title: "bound the cache", body: "It had no limit." });
  assert.equal(saved.recorded, true);
  assert.match(saved.note, /not ready/);
  const repeat = await call(recordTool, { kind: "tip", title: "bound the cache", body: "It had no limit." });
  assert.equal(repeat.recorded, false);

  // The old vector belongs to the old text, so it must go.
  const updated = await call(updateTool, { id: before.id, body: "Then reboot it." });
  assert.equal(updated.reembedded, false);
  assert.equal(vectors(), 0);

  const found = await call(searchTool, { query: "cache limit" });
  assert.match(found.note, /Keyword search only.*still loading/);
  assert.deepEqual(found.results.map((r) => [r.id, r.matched]), [[saved.id, "keyword"]]);

  working = true;
  const later = await call(searchTool, { query: "cache limit" });
  assert.equal(later.note, undefined);
  assert.equal(later.results[0].matched, "semantic+keyword");
  assert.equal(vectors(), 2);
});

test("a vector for a text that changed in the meantime is not stored", async () => {
  const entry = { kind: "note", title: "a", body: "old", tags: [], evidence_urls: [], created_at: now() };
  const id = store.insert(entry, null);
  const row = store.getById(id);
  store.update(id, { body: "new" });
  store.addVector(row, await fakeEmbed("a\n\nold"));
  assert.equal(store.entriesWithoutVector().length, 1);
});

test("record names close entries, but stores the note", async () => {
  setEmbedder(embedByCosine({ first: 1, close: 0.7, far: 0.5 }));
  const record = (title) => call(recordTool, { kind: "note", title, body: "x" });
  const first = await record("first");
  assert.equal(first.similar_entries, undefined);
  assert.equal((await record("far")).similar_entries, undefined);
  store.delete(first.id + 1);
  const close = await record("close");
  assert.equal(close.recorded, true);
  assert.deepEqual(close.similar_entries.map((s) => [s.id, s.distance]), [[first.id, 0.3]]);
});

test("record refuses a repeat, and force stores it", async () => {
  const entry = { kind: "tip", title: "vec0 needs BigInt keys", body: "Pass BigInt(id)." };
  const first = await call(recordTool, entry);
  assert.equal(first.recorded, true);

  const again = await call(recordTool, entry);
  assert.equal(again.recorded, false);
  assert.equal(again.reason, "near_duplicate");
  assert.equal(again.similar_entry.id, first.id);

  const forced = await call(recordTool, { ...entry, force: true });
  assert.equal(forced.recorded, true);
  assert.equal(store.stats().total, 2);
});

test("the dedup limit is a cosine distance of 0.08", async () => {
  const distance = { first: 0, near: 0.07, far: 0.09 };
  setEmbedder(async (text) => {
    const cos = 1 - distance[text.split("\n")[0]];
    const vector = new Array(EMBEDDING_DIM).fill(0);
    vector[0] = cos;
    vector[1] = Math.sqrt(1 - cos * cos);
    return Float32Array.from(vector);
  });
  const record = async (title) => (await call(recordTool, { kind: "note", title, body: "x" })).recorded;
  assert.equal(await record("first"), true);
  assert.equal(await record("near"), false);
  assert.equal(await record("far"), true);
});

test("lists and objects in `structured` are stored as text", async () => {
  const { id } = await call(recordTool, {
    kind: "incident",
    title: "Disk full",
    structured: {
      symptom: "Writes failed.",
      timeline: ["10:00 alert", "10:05 slot dropped"],
      fix: { now: "drop the slot", later: { max_slot_wal_keep_size: "10GB" } },
      retries: 0,
      follow_up: [],
      owner: null,
    },
  });
  assert.equal(
    (await call(getTool, { id })).body,
    `## Symptom
Writes failed.

## Timeline
- 10:00 alert
- 10:05 slot dropped

## Fix
- now: drop the slot
- later: {"max_slot_wal_keep_size":"10GB"}

## Retries
0`
  );
});

test("update returns the old values of the fields it changed", async () => {
  const id = await insert({ title: "Disk full", body: "## Symptom\nWrites failed.", tags: ["db"] });
  const updated = await call(updateTool, { id, structured: { fix: "Drop the slot." } });
  assert.equal(updated.entry.body, "## Fix\nDrop the slot.");
  assert.deepEqual(updated.previous, { body: "## Symptom\nWrites failed." });
});

test("record and update say that `structured` is not stored next to `body`", async () => {
  const structured = { fix: "Drop the slot." };
  const saved = await call(recordTool, { kind: "incident", title: "Disk full", body: "Writes failed.", structured });
  assert.equal(saved.recorded, true);
  assert.match(saved.warning, /`structured` was not stored/);
  assert.equal((await call(getTool, { id: saved.id })).body, "Writes failed.");
  assert.match((await call(updateTool, { id: saved.id, body: "New.", structured })).warning, /`structured` was not stored/);
  assert.equal((await call(updateTool, { id: saved.id, structured })).warning, undefined);
  assert.equal((await call(recordTool, { kind: "tip", title: "x", body: "y", structured: {} })).warning, undefined);
});

test("a vector for another text than the stored one is replaced", async () => {
  const id = await insert({ title: "alpha", body: "one" });
  let interfere = () => store.update(id, { title: "beta" });
  setEmbedder(async (text) => {
    interfere?.();
    interfere = null;
    return fakeEmbed(text);
  });
  // The title is the one that was read, so this call puts it back.
  const updated = await call(updateTool, { id, title: "alpha", kind: "tip", body: "two" });
  assert.deepEqual(updated.previous, { kind: "note", title: "beta", body: "one" });
  interfere = () => store.update(id, { title: "gamma" });
  await call(updateTool, { id, body: "three" });
  assert.equal(store.getById(id).title, "gamma");
  assert.ok(store.distanceTo(await fakeEmbed("gamma\n\nthree"), id) < 1e-6);
});

test("link_evidence adds a URL once", async () => {
  const id = await insert({ title: "Disk full" });
  const link = (url) => call(linkEvidenceTool, { entry_id: id, url });
  assert.equal((await link("https://example.com/1")).added, true);
  assert.equal((await link("https://example.com/1")).added, false);
  assert.deepEqual((await link("https://example.com/2")).evidence_urls, [
    "https://example.com/1",
    "https://example.com/2",
  ]);
  await assert.rejects(call(linkEvidenceTool, { entry_id: 999, url: "x" }), /No memory entry with id 999/);
});

test("an entry with a broken date does not break the tools", async () => {
  // Older versions imported any created_at.
  const text = await insert({ title: "disk full", created_at: "2026-01-01" });
  const millis = await insert({ title: "disk slow", created_at: 1767225600000 });
  for (const [tool, args] of [[searchTool, { query: "disk" }], [recentTool, {}]]) {
    const { results } = await call(tool, args);
    assert.deepEqual(results.map((r) => [r.id, r.created]).sort(), [[text, null], [millis, null]]);
  }
  assert.equal((await call(getTool, { id: text })).created, null);
  assert.equal((await call(statsTool, {})).latest_iso, null);
});

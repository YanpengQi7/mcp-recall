import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { MemoryStore } from "../dist/db.js";
import { EMBEDDING_DIM, setEmbedder } from "../dist/embeddings.js";
import { recordTool } from "../dist/tools/record.js";
import { searchTool } from "../dist/tools/search.js";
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

test("empty filters do not filter", async () => {
  await insertCrowd();
  const found = await call(searchTool, { query: "queue", k: 50, kind_filter: "", tags_filter: [] });
  assert.equal(found.count, 21);
});

test("rank fusion adds 1/(60 + rank) from each list", async () => {
  // The angle to the query decides the semantic order. Fillers are at 0.5.
  const angle = { query: 0, both: 0.1, semanticOnly: 0.2, keywordOnly: 1.5 };
  const embed = async (text) => {
    const a = angle[text.split(/\s/)[0]] ?? 0.5;
    const vector = new Array(EMBEDDING_DIM).fill(0);
    vector[0] = Math.cos(a);
    vector[1] = Math.sin(a);
    return Float32Array.from(vector);
  };
  setEmbedder(embed);
  const add = async (title, body) =>
    store.insert(
      { kind: "note", title, body, tags: [], evidence_urls: [], created_at: now() },
      await embed(title)
    );
  await add("both", "needle needle needle");
  await add("semanticOnly", "hay");
  await add("keywordOnly", "one needle in a longer text about something else");
  for (let i = 0; i < 8; i++) await add(`filler${i}`, "hay");

  // k=3 takes 9 candidates per list, so the semantic list ends before keywordOnly.
  const { results } = await call(searchTool, { query: "query needle", k: 3 });
  assert.deepEqual(
    results.map((r) => [r.title, r.matched, r.score]),
    [
      ["both", "semantic+keyword", 0.033333], // 1/60 + 1/60
      ["semanticOnly", "semantic", 0.016393], // 1/61
      ["keywordOnly", "keyword", 0.016393], // 1/61
    ]
  );
});

test("the score falls by 5% a month and reaches 0 after 20 months", async () => {
  for (const [months, factor] of [[0, 1], [4, 0.8], [10, 0.5], [20, 0], [40, 0]]) {
    const id = await insert({ title: "same text", created_at: now() - months * MONTH });
    const { results } = await call(searchTool, { query: "same text" });
    assert.ok(Math.abs(results[0].score - (2 / 60) * factor) < 1e-5, `${months} months`);
    store.delete(id);
  }
});

test("a newer entry passes a slightly better but older one, also with a filter", async () => {
  const old = await insert({ kind: "tip", title: "rotate the signing key", created_at: now() - 12 * MONTH });
  const recent = await insert({ kind: "tip", title: "rotate the signing key now" });
  for (const args of [{}, { kind_filter: "tip" }]) {
    const found = await call(searchTool, { query: "rotate the signing key", ...args });
    assert.deepEqual(found.results.map((r) => r.id), [recent, old]);
  }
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

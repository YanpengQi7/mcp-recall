/**
 * Measures search and the duplicate check with the real model.
 * Needs a build: `npm run build && npm run eval`.
 */
import { MemoryStore } from "../dist/db.js";
import { embed } from "../dist/embeddings.js";
import { recordTool } from "../dist/tools/record.js";
import { searchTool } from "../dist/tools/search.js";
import { chineseNotes, exactTerms, lookalikes, notes, replaced, reworded, secondQueries } from "./data.js";

const MONTH = 60 * 60 * 24 * 30;
const now = Math.floor(Date.now() / 1000);

const vectors = new Map();

async function insert(store, [title, body], months = 0) {
  const text = `${title}\n\n${body}`;
  if (!vectors.has(text)) vectors.set(text, await embed(text));
  return store.insert(
    { kind: "note", title, body, tags: [], evidence_urls: [], created_at: now - months * MONTH },
    vectors.get(text)
  );
}

async function call(tool, store, args) {
  return JSON.parse((await tool.handler(args, { store })).content[0].text);
}

/** How often the right note is first, and how often it is in the top 5. */
async function hits(set, months = 0) {
  let first = 0;
  let top5 = 0;
  for (const [target, query] of set) {
    const store = new MemoryStore(":memory:");
    for (const note of all) if (note !== target) await insert(store, note);
    const id = await insert(store, target, months);
    const found = await call(searchTool, store, { query });
    const rank = found.results.findIndex((r) => r.id === id);
    if (rank === 0) first++;
    if (rank >= 0) top5++;
    store.close();
  }
  return `first ${first}/${set.length}, in the top 5 ${top5}/${set.length}`;
}

const all = [...notes, ...chineseNotes];

console.log(`Search among ${all.length} notes. The right note has the age given, all others are new.`);
for (const months of [0, 3, 12, 48]) {
  const age = `${String(months).padStart(2)} months`;
  console.log(`  first queries,  ${age}: ${await hits(notes.map((n) => [n, n[2]]), months)}`);
  console.log(`  second queries, ${age}: ${await hits(notes.map((n, i) => [n, secondQueries[i]]), months)}`);
}
console.log(`  exact terms,     0 months: ${await hits(exactTerms.map(([term, i]) => [notes[i], term]))}`);
console.log(`  exact terms,    12 months: ${await hits(exactTerms.map(([term, i]) => [notes[i], term]), 12)}`);
console.log(`  Chinese,         0 months: ${await hits(chineseNotes.map((n) => [n, n[2]]))}`);

console.log("\nA new note replaces a 6 months old one on the same subject:");
let newerFirst = 0;
let bothFound = 0;
for (const [older, newer, query] of replaced) {
  const store = new MemoryStore(":memory:");
  for (const note of all) await insert(store, note);
  const oldId = await insert(store, older, 6);
  const newId = await insert(store, newer);
  const ids = (await call(searchTool, store, { query })).results.map((r) => r.id);
  if (ids[0] === newId) newerFirst++;
  if (ids.includes(oldId) && ids.includes(newId)) bothFound++;
  store.close();
}
console.log(`  new note first ${newerFirst}/${replaced.length}, both in the top 5 ${bothFound}/${replaced.length}`);

/** What `record` says about `second` when `first` and all other notes are stored. */
async function recordAfter(first, second) {
  const store = new MemoryStore(":memory:");
  for (const note of all) if (note !== first) await insert(store, note);
  const id = await insert(store, first);
  const result = await call(recordTool, store, { kind: "note", title: second[0], body: second[1] });
  store.close();
  const similar = result.similar_entries ?? (result.similar_entry ? [result.similar_entry] : []);
  return { refused: !result.recorded, named: similar.some((s) => s.id === id), count: similar.length };
}

function summary(results) {
  const refused = results.filter((r) => r.refused).length;
  const named = results.filter((r) => r.named).length;
  const shown = results.reduce((sum, r) => sum + r.count, 0);
  return `refused ${refused}/${results.length}, similar entry named ${named}/${results.length} (${shown} entries named in total)`;
}

console.log("\nrecord, when a similar entry exists:");
const again = [];
for (const [i, title, body] of reworded) again.push(await recordAfter(notes[i], [title, body]));
console.log(`  same lesson in other words: ${summary(again)}`);
const different = [];
for (const [a, b] of lookalikes) different.push(await recordAfter(a, b));
console.log(`  different fact, similar text: ${summary(different)}`);
const unrelated = [];
for (const note of notes) {
  const store = new MemoryStore(":memory:");
  for (const other of notes) if (other !== note) await insert(store, other);
  const result = await call(recordTool, store, { kind: "note", title: note[0], body: note[1] });
  unrelated.push({ refused: !result.recorded, named: false, count: result.similar_entries?.length ?? 0 });
  store.close();
}
console.log(
  `  no similar entry: refused ${unrelated.filter((r) => r.refused).length}/${notes.length}, ` +
    `entries named by mistake ${unrelated.reduce((sum, r) => sum + r.count, 0)}`
);

# mcp-recall

A **local-first structured memory** for Claude Code, exposed over [MCP](https://modelcontextprotocol.io).

Store the things you'd otherwise forget — incidents you've handled, code you've read, architecture decisions you've made, bugs that bit you, notes from a paper — into a local SQLite database, and let Claude pull them back out by **semantic search** the next time they're relevant.

It closes a simple loop:

> **investigate → respond → remember** … and next time, **recall**.

The server needs no API key and no account. The database and the embeddings stay on your machine. The server's only network access is a one-time model download on first run. What Claude records or finds is part of your Claude conversation, like any other tool call.

---

## Why

LLM coding assistants are stateless across sessions. You solve a gnarly OOM at 3am, and three months later you (or your assistant) start from zero on the same class of bug. `mcp-recall` gives the assistant a small, deliberate long-term memory it can write to and search — so hard-won lessons compound instead of evaporating.

It's intentionally **small**: 7 tools (`record`, `search`, `recent`, `link_evidence`, `update`, `delete`, `stats`), 1 table + a vector index + a full-text index, no web UI. It does one thing.

## What you can store

`kind` is **free text** — invent your own categories. These eight are good defaults:

| `kind`     | Use it for |
|------------|------------|
| `incident` | On-call: symptom / root cause / fix |
| `runbook`  | Step-by-step operational procedures |
| `learning` | Structured notes from reading code, papers, or a new framework |
| `decision` | Architecture choices, selection tradeoffs, ADR summaries |
| `debug`    | A weird bug's reproduction path and the lesson |
| `tip`      | CI/CD gotchas, env-config footguns, day-to-day dev tricks |
| `note`     | Anything that doesn't fit a box |
| `meeting`  | Key decisions and follow-ups from a discussion |

## How it works

```
record(...)  ──►  SQLite (memory_entries)
                       │
                       ├─ embed(title + body) ── all-MiniLM-L6-v2 (local, 384-dim) ──► sqlite-vec (memory_vec)
                       │
                       └─ title + body ──────────────────────────────────────────────► FTS5 (memory_fts)

search(query) ──► vector KNN  ┐
                              ├─ Reciprocal Rank Fusion ──► recency-decay ──► top k
                  FTS5 (BM25) ┘
```

- **Embeddings**: `Xenova/all-MiniLM-L6-v2` via [`@huggingface/transformers`](https://github.com/huggingface/transformers.js) — runs locally, 384-dim, L2-normalized. ~25MB downloaded once to a local cache, then fully offline. The model is made for English; semantic search in other languages is weak. It reads only the first 512 tokens (about 350 words) of an entry; the full-text index covers the whole text.
- **Vector search**: [`sqlite-vec`](https://github.com/asg017/sqlite-vec) `vec0` virtual table with cosine distance.
- **Hybrid retrieval**: each query runs both a vector KNN and a full-text BM25 search (SQLite FTS5), fused with [Reciprocal Rank Fusion](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf). This catches both fuzzy intent (*"why did it OOM at night"*) and exact-term recall (*"the note that mentioned `OOMKilled`"*). Each result reports which method matched it (`semantic`, `keyword`, or `semantic+keyword`). Keyword search uses only the letters a–z, digits and `_` of the query.
- **Filters**: `kind_filter` and `tags_filter` are applied inside both queries, so a matching entry is found even if many others score better.
- **Recency-aware ranking**: the fused score is multiplied by `max(0, 1 − 0.05 × months_since_created)`, so an entry loses 5% of its score per month and has a score of 0 after 20 months. This is strong: in a test with 24 entries, the best match was no longer in the top 5 when it was 12 months old. New entries about other things came first. Use `kind_filter`, `tags_filter` or a larger `k` to find old entries.
- **Dedup guard**: `record` refuses to store an entry with almost the same text as an existing one (cosine distance ≤ 0.08) and points you at the existing entry instead — pass `force: true` to override. It catches repeats, not rewordings: in a test with 12 reworded pairs it caught none (distances 0.12 to 0.36). A higher limit would refuse notes that are different but look alike. One such pair is already refused: "Upgrade from Node 18 to 20" and "Upgrade from Node 20 to 22" with the same body.

## Install

Requires **Node 22+**, on macOS (Apple silicon), Linux x64/arm64 (glibc) or Windows x64. Other platforms, such as Intel Macs, have no prebuilt ONNX Runtime or `sqlite-vec` binary.

```bash
git clone https://github.com/YanpengQi7/mcp-recall.git
cd mcp-recall
npm install --ignore-scripts
npm run build
```

The npm packages contain the native binaries, so no install script is needed. Without `--ignore-scripts`, npm calls `node-gyp`, and the install fails if Python is missing.

### Verify it works

```bash
npm run smoke      # runs all seven tools with the real model, in a temporary database
```

The first run downloads the embedding model (one time). It is stored in `node_modules/@huggingface/transformers/.cache`, so it is downloaded again after `npm ci`. Set `RECALL_MODEL_CACHE` to a folder of your choice to keep it.

### Upgrade from an older version

Existing databases keep working. The new library runs the same model file, but the vectors differ a little from the stored ones (cosine similarity 0.988 or more in a test with 58 texts). In a test with 20 queries, the top result was the same for 19. To recompute all vectors, export the database and import it into a new file; see [Sync between machines](#sync-between-machines).

## Configure Claude Code

Add it to your MCP config (`~/.claude.json`, or your project's `.mcp.json`):

```json
{
  "mcpServers": {
    "recall": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-recall/dist/index.js"]
    }
  }
}
```

Or with the CLI:

```bash
claude mcp add recall -- node /absolute/path/to/mcp-recall/dist/index.js
```

Restart Claude Code; you should see the `record`, `search`, `recent`, `link_evidence`, `update`, `delete`, and `stats` tools available.

### First-run sanity check (in Claude Code)

After restarting, paste these one at a time into a Claude Code session to confirm every tool works end-to-end. The server starts the one-time model download (~25MB) when it starts, and the **first** message waits for it. If the download fails, restart Claude Code to try again.

1. **record** — *"Record a tip titled 'vec0 needs BigInt primary keys' with body 'sqlite-vec rejects plain JS numbers as PK binds; pass BigInt(id).'"*
   → Claude shows a de-identified version, you confirm, and it returns `recorded: true` with an id.
2. **dedup guard** — repeat the same request, with the same title and body.
   → it should come back `recorded: false`, `reason: near_duplicate`, pointing at the entry from step 1.
3. **search (semantic)** — *"Search my memory for how to fix a sqlite-vec insert error."*
   → the BigInt tip ranks first.
4. **search (exact keyword)** — *"Search recall for the note mentioning BigInt."*
   → same entry, with `matched: semantic+keyword`.
5. **recent** — *"Show my most recent recall entries."*
6. **link_evidence** — *"Attach https://github.com/asg017/sqlite-vec to that entry."*
7. **update** — *"Update that entry's body to add: only INSERT is picky; DELETE accepts plain numbers."*
8. **stats** — *"What's in my recall memory right now?"* → totals + per-kind breakdown.
9. **delete** — *"Delete that test entry."* (cleanup)

If all nine behave, the server is healthy. `npm run smoke` runs similar checks without Claude Code.

### Database location

Defaults to `~/.local/share/mcp-recall/memory.db`. Override with the `RECALL_DB_PATH` environment variable:

```json
{
  "mcpServers": {
    "recall": {
      "command": "node",
      "args": ["/absolute/path/to/mcp-recall/dist/index.js"],
      "env": { "RECALL_DB_PATH": "/Users/me/notes/recall.db" }
    }
  }
}
```

It's a SQLite database, not encrypted. You can read `memory_entries` with any SQLite client. While a server is running, new entries can be in `memory.db-wal` and not yet in `memory.db`, so stop Claude Code before you copy the file.

## The tools

### `record(kind, title, body?, tags?, evidence_urls?, structured?, force?)`
Writes a memory entry and indexes it for recall.

- `kind` — free-text category (see table above).
- `body` — markdown. Optional **only** if `structured` is supplied.
- `structured` — a dict (e.g. `{ symptom, root_cause, fix }`). If `body` is omitted, it's generated from these as markdown headers (`## Symptom`, `## Root cause`, `## Fix`).
- `force` — by default a near-duplicate is refused (with a pointer to the existing entry); set `force: true` to store anyway.

> [!IMPORTANT]
> **The server does not filter secrets.** It stores the text it receives. The tool description tells the assistant to rewrite content into *pattern-level* language first — without customer IDs, PII, internal hostnames/IPs, secrets, and other specifics — and to confirm the rewritten version with you. This is an instruction to the model, not a check in the code, so read the text before you confirm.
>
> - Raw: `shopper-api-prod-us-west-2 OOM at 3am, customer abc123 lost order`
> - Recorded: `Service OOM during overnight low-traffic window — root cause was cache TTL misconfig, not load. Lesson: pre-deploy load tests should also warm cache.`

### `search(query, k=5, kind_filter?, tags_filter?)`
Semantic and keyword search with recency-decay reranking. Returns `{ id, kind, title, snippet, score, matched, created_at, tags }`. `tags_filter` matches entries containing **all** the given tags.

### `recent(k=10, kind_filter?)`
Most recent entries, newest first — for "what was that thing I jotted down the other day?"

### `link_evidence(entry_id, url)`
Attaches an evidence URL (PR, dashboard, doc, ticket) to an existing entry. Idempotent.

### `update(id, kind?, title?, body?, tags?, evidence_urls?, structured?)`
Revises an entry in place — only the fields you pass change. If `title` or `body` changes, the embedding is recomputed so search stays accurate. The de-identification instruction from `record` applies here too.

### `delete(id)`
Permanently removes an entry and its embedding. Use for wrong/obsolete notes; prefer `update` if you only want to revise.

### `stats()`
Returns total entry count, a breakdown by `kind`, and the oldest/newest timestamps (epoch + ISO). Handy for getting a sense of the store before searching.

## Sync between machines

The simplest way is to stop Claude Code and copy `memory.db`. Do not copy or sync the file while a server is running; the copy can be incomplete. There are also CLI subcommands that export/import **JSON Lines** (embeddings are recomputed on import, so files stay small). Import adds every line and does not check for duplicates, so importing the same file twice stores each entry twice:

```bash
# on machine A
RECALL_DB_PATH=~/.local/share/mcp-recall/memory.db node dist/index.js export > memories.jsonl

# on machine B (adds to its store)
RECALL_DB_PATH=~/.local/share/mcp-recall/memory.db node dist/index.js import < memories.jsonl
```

## Data model

```sql
CREATE TABLE memory_entries (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT NOT NULL,             -- free text, no CHECK constraint
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,             -- markdown
  tags          TEXT NOT NULL DEFAULT '[]',          -- JSON array
  evidence_urls TEXT NOT NULL DEFAULT '[]',          -- JSON array
  created_at    INTEGER NOT NULL           -- unix epoch seconds
);
CREATE INDEX idx_kind    ON memory_entries(kind);
CREATE INDEX idx_created ON memory_entries(created_at);

-- sqlite-vec virtual table, cosine distance
CREATE VIRTUAL TABLE memory_vec USING vec0(
  entry_id INTEGER PRIMARY KEY,
  embedding float[384] distance_metric=cosine
);

-- FTS5 full-text index (rowid mirrors memory_entries.id), kept in sync on writes
CREATE VIRTUAL TABLE memory_fts USING fts5(title, body);
```

## Development

```bash
npm run build     # compile TypeScript -> dist/
npm run dev       # tsc --watch
npm run typecheck # check types only
npm test          # build + tests with a fake embedder, no model download
npm run smoke     # all tools with the real model, needs a build first
```

```
mcp-recall/
├── src/
│   ├── index.ts            # MCP server + export/import CLI subcommands
│   ├── db.ts               # SQLite + sqlite-vec + FTS5 store
│   ├── embeddings.ts       # local all-MiniLM-L6-v2 embeddings
│   ├── cli.ts              # JSONL export / import
│   ├── smoke.ts            # smoke test with the real model
│   └── tools/
│       ├── types.ts
│       ├── structured.ts   # structured-dict -> markdown body helper
│       ├── record.ts
│       ├── search.ts
│       ├── recent.ts
│       ├── link_evidence.ts
│       ├── update.ts
│       ├── delete.ts
│       └── stats.ts
├── test/                   # Node test runner; fake-embedder.js replaces the model
└── dist/                   # build output
```

## Tech stack

TypeScript (ESM, strict) · [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk) (stdio) · [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3) · [`sqlite-vec`](https://github.com/asg017/sqlite-vec) · [`@huggingface/transformers`](https://github.com/huggingface/transformers.js)

## License

[MIT](LICENSE)

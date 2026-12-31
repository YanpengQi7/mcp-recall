# mcp-recall

> **No longer developed.** Claude Code now has its own memory, which is enough for most people. The code still works, and you may use or fork it.

**Incident and runbook memory for Claude Code.** Tell Claude what broke and what fixed it. Months later, in any project, Claude finds that note again when you describe the symptom, even in other words.

It is a small [MCP](https://modelcontextprotocol.io) server. Your notes are in one SQLite file on your machine, and the embedding model runs locally. No API key and no account.

```
You:     Postgres storage keeps growing though the tables are small.
Claude:  search("Postgres storage keeps growing though tables are small")

         #7  incident  2026-05-03   Disk full on the primary database
             An unused replication slot kept the WAL files.
             Fix: drop the slot and set max_slot_wal_keep_size.
```

This is a real search result from the invented test notes in [`eval/data.js`](eval/data.js), shortened. The note does not contain the words "Postgres", "storage" or "growing".

## Is it for you?

Claude Code already has a memory. [Auto memory](https://code.claude.com/docs/en/memory) keeps notes per repository and loads an index of them at the start of each session. For facts about one project, use that. You need nothing else.

mcp-recall is for knowledge that does not belong to one repository, such as what you learned on call:

| | Auto memory | mcp-recall |
|---|---|---|
| Scope | one repository | all your projects |
| At session start | loads the index, up to 200 lines or 25 KB | loads a few lines of instructions, no notes |
| How a note is found | Claude reads the index and opens files | search by meaning and by keyword |
| Who decides what is stored | Claude | you confirm each note |

Other memory servers record your sessions automatically, or build a knowledge graph. This one does not. It stores only what you confirm, and it has no web page, no sync service and no team features.

## Install

You need **Node 22+** on macOS (Apple silicon), Linux x64/arm64 (glibc) or Windows x64. Other platforms, such as Intel Macs, have no prebuilt ONNX Runtime or `sqlite-vec` binary.

```bash
git clone https://github.com/YanpengQi7/mcp-recall.git
cd mcp-recall
npm install --ignore-scripts
npm run build
claude mcp add --scope user recall -- node "$PWD/dist/index.js"
```

`--scope user` makes the memory available in all your projects. Without it, Claude Code adds the server only to the current folder. The npm packages contain the native binaries, so no install script is needed; without `--ignore-scripts`, npm calls `node-gyp`, and the install fails if Python is missing.

> [!WARNING]
> **Do not install this from npm.** It is not published there. The npm package named `mcp-recall` is a different tool by another author, so `npx mcp-recall` and `npm install mcp-recall` give you that one. It also uses the folder `~/.local/share/mcp-recall/` and the variable `RECALL_DB_PATH`. If you use both, set `RECALL_DB_PATH` only in the config of this server, not in your shell profile.

Then start a new Claude Code session and try it:

1. *"Record an incident: checkout pods were OOMKilled every night. The cache had no size limit. Fix: bound the cache."* Claude shows you the text it wants to store. Confirm it.
2. In another project: *"A service runs out of memory while traffic is low. Have we seen this before?"*

The first start downloads the embedding model once (about 25 MB). You do not have to wait for it: until it is there, notes are stored and found by keyword, and semantic search follows when the model has loaded.

To check the installation without Claude Code, run `npm run smoke`. It uses all tools with the real model, in a temporary database.

## What to store

`kind` is free text. These are good defaults:

| `kind`     | Use it for |
|------------|------------|
| `incident` | Symptom, root cause, fix |
| `runbook`  | Step-by-step operational procedures |
| `debug`    | How you found a strange bug, and the lesson |
| `decision` | Architecture choices and their trade-offs |
| `learning` | Notes from reading code, papers or a new framework |
| `tip`, `note`, `meeting` | Everything else |

> [!IMPORTANT]
> **The server does not filter secrets.** It stores the text it receives. The tool description tells Claude to remove customer IDs, personal data, internal host names, secrets and other specifics first, and to show you the result. This is an instruction to the model, not a check in the code, so read the text before you confirm.
>
> - Raw: `checkout-prod-1 OOM at 3am, customer abc123 lost order`
> - Recorded: `Service OOM during overnight low-traffic window — root cause was cache TTL misconfig, not load. Lesson: pre-deploy load tests should also warm cache.`
>
> The database is not encrypted.

## The tools

| Tool | What it does |
|---|---|
| `search(query, k=5, kind_filter?, tags_filter?)` | Search by meaning and keyword. Returns the first 200 characters of each entry, its date and its score. `tags_filter` needs **all** given tags. |
| `get(id)` | One entry with its full text and links. |
| `record(kind, title, body?, tags?, evidence_urls?, structured?, force?)` | Store an entry. `structured` is a dict such as `{symptom, root_cause, fix}`; without a `body`, the body is made from it. |
| `update(id, ...)` | Change only the fields you pass. The answer holds their old values, so that Claude can put them back. A new `body` or `structured` replaces the whole text. |
| `link_evidence(entry_id, url)` | Attach a PR, dashboard or ticket. |
| `recent(k=10, kind_filter?)` | Newest entries first. |
| `stats()` | Number of entries, by kind, with the oldest and newest date. |
| `delete(id)` | Remove an entry for good. |

The server also gives Claude short instructions: search before you investigate an error, read the full note before you follow it, say how old it is, and offer to record the lesson at the end. You can read them in [`src/index.ts`](src/index.ts). Whether Claude follows them in a given session is up to the model. How often it does has not been measured.

## How search works

```
search(query) ──► vector search (cosine similarity)  ┐
                                                     ├─ similarity + up to 0.2 for matching words ──► top k
                  keyword search (FTS5, BM25)        ┘
```

- **Embeddings**: `Xenova/all-MiniLM-L6-v2`, 384 dimensions. It reads only the first 512 tokens (about 350 words) of an entry. Keyword search covers the whole text.
- **Languages**: the model is made for English. For Chinese, Japanese and Korean, keyword search compares pairs of characters, which helps where the model is weak.
- **Age does not lower the score.** An incident from last year is as easy to find as one from last week. Each result has its date, and Claude is told to prefer the newer entry if two disagree.
- **Duplicates**: `record` refuses almost the same text (cosine distance up to 0.08; `force: true` stores it anyway). Up to a distance of 0.4 it stores the entry and names up to three close older ones, so that Claude can offer to merge them.

### Measured

`npm run eval` runs these tests with the real model. The set is small: 24 English and 8 Chinese notes, all invented for this test, with queries by the same author. Use the numbers to compare versions, not to predict your results. "Before" is commit [`ff27c2f`](https://github.com/YanpengQi7/mcp-recall/commit/ff27c2f), which merged the two result lists by rank and lowered the score by 5% per month.

| The right note is in the top 5 | Before | Now |
|---|---|---|
| 24 queries in other words, note is new | 17 | 23 |
| the same, note is 12 months old | 0 | 23 |
| 24 more queries, not used to choose the ranking, note is new | 21 | 24 |
| the same, note is 12 months old | 0 | 24 |
| 12 exact terms such as `JWKS`, note is 12 months old | 0 | 12 |
| 8 Chinese queries, note is new | 7 | 8 |

The numbers can differ a little between machines: on a Linux x64 CI runner, the first row of "Now" was 22 instead of 23, and the second too. All other rows were the same.

What it still does badly:

- When a new note replaced an old one, the new one was first in 3 of 6 cases. Before, it was 6 of 6, but then the old note was often missing. Now both are in the top 5 in 6 of 6 cases, with their dates.
- Of 12 lessons recorded again in other words, `record` refused 1 and named the older note for 10. It also refused 1 of 6 pairs that are different: "Upgrade from Node 18 to 20" and "Upgrade from Node 20 to 22" with the same body.
- In a separate test with 2,000 sections of real technical documentation as extra notes (not in this repository), the first 24 queries found the right note in the top 5 only 6 times, and the second 24 found it 20 times. Use `kind_filter` or `tags_filter` in a large collection.

### When the model cannot be downloaded

A blocked network often does not refuse a connection; it just never answers. So no tool call waits for the download longer than 20 seconds after its start. Until the model is there, `search` uses keywords only and says so, and `record` stores the entry without a vector. The missing vectors are added when the model has loaded. A download that receives nothing for 30 seconds is given up, and a call after one minute tries again. The sign-in page of a hotel or company network is not stored as a model file. If the stored files are damaged, `search` names the folder to delete.

## Settings

All are environment variables. Pass them with `claude mcp add --scope user recall -e NAME=value -- node ...`, or in the `env` part of the JSON config ([example](.mcp.json.example)).

| Variable | Default | |
|---|---|---|
| `RECALL_DB_PATH` | `~/.local/share/mcp-recall/memory.db` | The database file. Use a full path or one that starts with `~/`. A relative path gives each project its own database. |
| `RECALL_MODEL_CACHE` | inside `node_modules` | Where the model is stored. Set it to keep the model after `npm ci`. |
| `RECALL_MODEL_HOST` | `https://huggingface.co` | A mirror with the same paths, if you cannot reach Hugging Face |
| `RECALL_MODEL_WAIT_MS` | `20000` | How long a tool call waits for the model |
| `RECALL_MODEL_STALL_MS` | `30000` | When a silent download is given up |

## Upgrade

Close all Claude Code sessions, then run `git pull`, `npm install --ignore-scripts` and `npm run build`. Existing databases keep working: the first start rebuilds the keyword index, and your entries and vectors stay as they are.

If you had set `RECALL_DB_PATH` to a path that starts with `~/`, older versions could create a folder with the name `~` in each project and put the database there. Now `~` is your home folder. If the project has such a file, `search`, `recent` and `stats` say where it is; it is never changed. To move the notes, run this in the project folder (here for the setting `~/notes/memory.db`), and then rename the old file:

```bash
RECALL_DB_PATH="$PWD/~/notes/memory.db" node /path/to/mcp-recall/dist/index.js export > old-notes.jsonl
RECALL_DB_PATH="$HOME/notes/memory.db" node /path/to/mcp-recall/dist/index.js import < old-notes.jsonl
```

If your database is from before the change to `@huggingface/transformers` (December 2026), its vectors differ a little from new ones (cosine similarity 0.988 or more in a test with 58 texts). To recompute them, run `rebuild` (see below). It also repairs entries that two sessions changed at the same moment: until December 2026, such an entry could keep the vector of another text.

## Backup and sync

```bash
node dist/index.js export > memories.jsonl     # one JSON object per line, without vectors
node dist/index.js import < memories.jsonl     # adds to the store
```

Import skips entries that are already stored with the same kind, title and text, so you can import the same file again. A line that is not a valid entry is skipped and named. A date that cannot be read is kept as it is. Import also works when the model cannot be loaded: the vectors are added later. If you changed an entry on one machine, import adds the changed version as a new entry. Both commands use `RECALL_DB_PATH`.

You can also copy `memory.db`, but close Claude Code first. While a server is running, new entries can be in `memory.db-wal`, and the copy can be incomplete.

### When the search index is damaged

The two search indexes are made from the notes, and are stored apart from them in the same file. If one is damaged, for example by a disk error, you can still read, record, change and delete notes, and the other kind of search goes on. The tools then say that the index is damaged, and where. To make both indexes again:

```bash
RECALL_DB_PATH=/path/to/memory.db node dist/index.js rebuild
```

This first copies the file to `memory.db.before-rebuild-<number>`; delete the copy when all is well. The notes are only read, and if their table is damaged too, nothing is changed. Then run `export`: it writes all entries that can still be read, and names the others. `import` them into a new file. Without the model, search is by keyword until the server can load it. The space of the old indexes stays in the file.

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

-- FTS5 full-text index (rowid mirrors memory_entries.id), kept in sync on writes.
-- Chinese, Japanese and Korean characters are stored with spaces around them.
CREATE VIRTUAL TABLE memory_fts USING fts5(title, body);
```

## Development

```bash
npm test          # build + tests with a fake embedder, no model download
npm run smoke     # all tools with the real model, needs a build first
npm run eval      # search quality with the real model, needs a build first
npm run typecheck
```

TypeScript, [`@modelcontextprotocol/sdk`](https://github.com/modelcontextprotocol/typescript-sdk), [`better-sqlite3`](https://github.com/WiseLibs/better-sqlite3), [`sqlite-vec`](https://github.com/asg017/sqlite-vec), [`@huggingface/transformers`](https://github.com/huggingface/transformers.js).

## License

[MIT](LICENSE)

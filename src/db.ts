/**
 * SQLite storage + sqlite-vec vector index + FTS5 keyword index.
 *
 *   - memory_entries: the durable records (plain table)
 *   - memory_vec:     a vec0 virtual table holding one 384-dim embedding per entry,
 *                     configured with cosine distance so KNN `distance` is cosine distance.
 *                     An entry can lack its vector for a while, see entriesWithoutVector().
 *   - memory_fts:     an FTS5 table; the rowid is the entry id. The text goes in
 *                     through ftsText().
 */
import { homedir } from "node:os";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { EMBEDDING_DIM } from "./embeddings.js";
import { expandHome } from "./paths.js";

export interface MemoryRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  tags: string[];
  evidence_urls: string[];
  created_at: number;
}

/** Limits search to one kind and/or to entries that have all of the given tags. */
export interface EntryFilter {
  kind?: string;
  tags?: string[];
}

/** PRAGMA user_version. 1: the FTS index holds ftsText() instead of the plain text. */
const SCHEMA_VERSION = 1;

export function defaultDbPath(): string {
  if (process.env.RECALL_DB_PATH) return expandHome(process.env.RECALL_DB_PATH);
  return join(homedir(), ".local", "share", "mcp-recall", "memory.db");
}

export class MemoryStore {
  readonly db: Database.Database;

  constructor(dbPath: string = defaultDbPath()) {
    mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    sqliteVec.load(this.db);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS memory_entries (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        kind          TEXT NOT NULL,
        title         TEXT NOT NULL,
        body          TEXT NOT NULL,
        tags          TEXT NOT NULL DEFAULT '[]',
        evidence_urls TEXT NOT NULL DEFAULT '[]',
        created_at    INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_kind    ON memory_entries(kind);
      CREATE INDEX IF NOT EXISTS idx_created ON memory_entries(created_at);
    `);

    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_vec USING vec0(
        entry_id INTEGER PRIMARY KEY,
        embedding float[${EMBEDDING_DIM}] distance_metric=cosine
      );
    `);

    // Full-text index for keyword/hybrid search. Standalone FTS5 table whose
    // rowid mirrors memory_entries.id; kept in sync manually on write paths.
    this.db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(title, body);
    `);

    // Databases from before version 1 have no FTS rows, or rows with the plain text.
    this.db
      .transaction(() => {
        // Read inside the transaction: another server may start at the same time.
        const version = this.db.pragma("user_version", { simple: true }) as number;
        if (version >= SCHEMA_VERSION) return;
        this.db.exec(`DELETE FROM memory_fts`);
        const rows = this.db
          .prepare(`SELECT id, title, body FROM memory_entries`)
          .all() as Array<{ id: number; title: string; body: string }>;
        for (const r of rows) this.indexText(r.id, r.title, r.body);
        this.db.pragma(`user_version = ${SCHEMA_VERSION}`);
      })
      .immediate();
  }

  private indexText(id: number, title: string, body: string): void {
    this.db
      .prepare(`INSERT INTO memory_fts (rowid, title, body) VALUES (?, ?, ?)`)
      .run(id, ftsText(title), ftsText(body));
  }

  private indexVector(id: number, embedding: Float32Array): void {
    // sqlite-vec's vec0 requires the primary key bound as a BigInt.
    this.db
      .prepare(`INSERT INTO memory_vec (entry_id, embedding) VALUES (?, ?)`)
      .run(BigInt(id), vecToBlob(embedding));
  }

  /**
   * Insert an entry and its embedding atomically; returns the new row id.
   * Without an embedding, only the keyword search finds the entry until
   * addVector() is called.
   */
  insert(entry: Omit<MemoryRow, "id">, embedding: Float32Array | null): number {
    const tx = this.db.transaction(() => {
      const info = this.db
        .prepare(
          `INSERT INTO memory_entries (kind, title, body, tags, evidence_urls, created_at)
           VALUES (@kind, @title, @body, @tags, @evidence_urls, @created_at)`
        )
        .run({
          kind: entry.kind,
          title: entry.title,
          body: entry.body,
          tags: JSON.stringify(entry.tags),
          evidence_urls: JSON.stringify(entry.evidence_urls),
          created_at: entry.created_at,
        });
      const id = Number(info.lastInsertRowid);
      if (embedding) this.indexVector(id, embedding);
      this.indexText(id, entry.title, entry.body);
      return id;
    });
    return tx.immediate();
  }

  /** Entries that were stored or changed while the model was not ready. */
  entriesWithoutVector(): MemoryRow[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM memory_entries WHERE id NOT IN (SELECT entry_id FROM memory_vec) ORDER BY id`
      )
      .all() as RawRow[];
    return rows.map(hydrate);
  }

  /** Add the missing vector of `row`, unless the entry has changed or got one since. */
  addVector(row: MemoryRow, embedding: Float32Array): void {
    this.db
      .transaction(() => {
        const current = this.getById(row.id);
        if (!current || current.title !== row.title || current.body !== row.body) return;
        const has = this.db.prepare(`SELECT 1 FROM memory_vec WHERE entry_id = ?`).get(row.id);
        if (!has) this.indexVector(row.id, embedding);
      })
      .immediate();
  }

  /** The entry with exactly this title and body (and kind, if given), or null. */
  findSameText(title: string, body: string, kind?: string): MemoryRow | null {
    const row = this.db
      .prepare(
        `SELECT * FROM memory_entries
          WHERE title = @title AND body = @body AND (@kind IS NULL OR kind = @kind)
          LIMIT 1`
      )
      .get({ title, body, kind: kind ?? null }) as RawRow | undefined;
    return row ? hydrate(row) : null;
  }

  getById(id: number): MemoryRow | null {
    const row = this.db
      .prepare(`SELECT * FROM memory_entries WHERE id = ?`)
      .get(id) as RawRow | undefined;
    return row ? hydrate(row) : null;
  }

  recent(k: number, kindFilter?: string): MemoryRow[] {
    const rows = (
      kindFilter
        ? this.db
            .prepare(
              `SELECT * FROM memory_entries WHERE kind = ? ORDER BY created_at DESC LIMIT ?`
            )
            .all(kindFilter, k)
        : this.db
            .prepare(`SELECT * FROM memory_entries ORDER BY created_at DESC LIMIT ?`)
            .all(k)
    ) as RawRow[];
    return rows.map(hydrate);
  }

  /**
   * KNN over the vector index. Returns candidate rows joined with cosine distance.
   *
   * A filter has to be an `entry_id IN (...)` condition: vec0 applies that one
   * during the scan, before it cuts to k. It would see a condition on a joined
   * table only after the cut, and matches would be lost.
   */
  knn(
    embedding: Float32Array,
    limit: number,
    filter?: EntryFilter
  ): Array<{ row: MemoryRow; distance: number }> {
    const matches = this.db
      .prepare(
        `SELECT entry_id, distance
           FROM memory_vec
          WHERE embedding MATCH @embedding
            AND k = @limit
            ${isActive(filter) ? `AND entry_id IN (${FILTERED_IDS})` : ""}
          ORDER BY distance`
      )
      .all({ embedding: vecToBlob(embedding), limit, ...filterParams(filter) }) as Array<{
      entry_id: number;
      distance: number;
    }>;

    const results: Array<{ row: MemoryRow; distance: number }> = [];
    for (const m of matches) {
      const row = this.getById(m.entry_id);
      if (row) results.push({ row, distance: m.distance });
    }
    return results;
  }

  /** Cosine distance between a vector and an entry; null if the entry has no vector. */
  distanceTo(embedding: Float32Array, id: number): number | null {
    const row = this.db
      .prepare(`SELECT vec_distance_cosine(embedding, ?) AS d FROM memory_vec WHERE entry_id = ?`)
      .get(vecToBlob(embedding), id) as { d: number } | undefined;
    return row ? row.d : null;
  }

  /**
   * Attach a URL, unless the entry has it already. Returns null if there is no such entry.
   * Reads and writes in one transaction: another server can add a URL at the same time.
   */
  addEvidenceUrl(id: number, url: string): { urls: string[]; added: boolean } | null {
    const tx = this.db.transaction(() => {
      const row = this.getById(id);
      if (!row) return null;
      if (row.evidence_urls.includes(url)) return { urls: row.evidence_urls, added: false };
      const urls = [...row.evidence_urls, url];
      this.db
        .prepare(`UPDATE memory_entries SET evidence_urls = ? WHERE id = ?`)
        .run(JSON.stringify(urls), id);
      return { urls, added: true };
    });
    return tx.immediate();
  }

  /**
   * Update an existing entry's fields. Only provided columns change. When a new
   * embedding is supplied (because title/body changed), the vector row is replaced;
   * null removes the old vector, for a text that could not be embedded yet.
   * Returns the updated row, or null if no entry with that id exists.
   */
  update(
    id: number,
    fields: Partial<Pick<MemoryRow, "kind" | "title" | "body" | "tags" | "evidence_urls">>,
    embedding?: Float32Array | null
  ): MemoryRow | null {
    const tx = this.db.transaction(() => {
      const existing = this.getById(id);
      if (!existing) return null;

      const sets: string[] = [];
      const params: Record<string, unknown> = { id };
      if (fields.kind !== undefined) {
        sets.push("kind = @kind");
        params.kind = fields.kind;
      }
      if (fields.title !== undefined) {
        sets.push("title = @title");
        params.title = fields.title;
      }
      if (fields.body !== undefined) {
        sets.push("body = @body");
        params.body = fields.body;
      }
      if (fields.tags !== undefined) {
        sets.push("tags = @tags");
        params.tags = JSON.stringify(fields.tags);
      }
      if (fields.evidence_urls !== undefined) {
        sets.push("evidence_urls = @evidence_urls");
        params.evidence_urls = JSON.stringify(fields.evidence_urls);
      }
      if (sets.length > 0) {
        this.db
          .prepare(`UPDATE memory_entries SET ${sets.join(", ")} WHERE id = @id`)
          .run(params);
      }

      if (embedding !== undefined) {
        this.db.prepare(`DELETE FROM memory_vec WHERE entry_id = ?`).run(id);
        if (embedding) this.indexVector(id, embedding);
      }

      // Keep the FTS index in sync when searchable text changed.
      if (fields.title !== undefined || fields.body !== undefined) {
        const updated = this.getById(id)!;
        this.db.prepare(`DELETE FROM memory_fts WHERE rowid = ?`).run(id);
        this.indexText(id, updated.title, updated.body);
      }

      return this.getById(id);
    });
    return tx.immediate();
  }

  /** Delete an entry and its vector + FTS rows. Returns true if a row was removed. */
  delete(id: number): boolean {
    const tx = this.db.transaction(() => {
      this.db.prepare(`DELETE FROM memory_vec WHERE entry_id = ?`).run(id);
      this.db.prepare(`DELETE FROM memory_fts WHERE rowid = ?`).run(id);
      const info = this.db.prepare(`DELETE FROM memory_entries WHERE id = ?`).run(id);
      return info.changes > 0;
    });
    return tx.immediate();
  }

  /** Keyword search via FTS5. Returns ids ranked best-first (lower bm25 = better). */
  ftsSearch(
    query: string,
    limit: number,
    filter?: EntryFilter
  ): Array<{ id: number; rank: number }> {
    const match = buildFtsQuery(query);
    if (!match) return [];
    try {
      return this.db
        .prepare(
          `SELECT rowid AS id, bm25(memory_fts) AS rank
             FROM memory_fts
            WHERE memory_fts MATCH @match
              ${isActive(filter) ? `AND rowid IN (${FILTERED_IDS})` : ""}
            ORDER BY rank
            LIMIT @limit`
        )
        .all({ match, limit, ...filterParams(filter) }) as Array<{ id: number; rank: number }>;
    } catch {
      // Malformed FTS expression — degrade gracefully to no keyword hits.
      return [];
    }
  }

  stats(): {
    total: number;
    by_kind: Array<{ kind: string; count: number }>;
    earliest: number | null;
    latest: number | null;
  } {
    const total = (
      this.db.prepare(`SELECT count(*) AS n FROM memory_entries`).get() as { n: number }
    ).n;
    const by_kind = this.db
      .prepare(
        `SELECT kind, count(*) AS count FROM memory_entries GROUP BY kind ORDER BY count DESC, kind`
      )
      .all() as Array<{ kind: string; count: number }>;
    const range = this.db
      .prepare(`SELECT min(created_at) AS earliest, max(created_at) AS latest FROM memory_entries`)
      .get() as { earliest: number | null; latest: number | null };
    return { total, by_kind, earliest: range.earliest, latest: range.latest };
  }

  /** All entries oldest-first, for export. */
  allEntries(): MemoryRow[] {
    const rows = this.db
      .prepare(`SELECT * FROM memory_entries ORDER BY created_at ASC, id ASC`)
      .all() as RawRow[];
    return rows.map(hydrate);
  }

  close(): void {
    this.db.close();
  }
}

/** Ids of the entries that pass an EntryFilter; takes filterParams(). */
const FILTERED_IDS = `
  SELECT id FROM memory_entries AS e
   WHERE (@kind IS NULL OR e.kind = @kind)
     AND NOT EXISTS (
       SELECT 1 FROM json_each(@tags) AS wanted
        WHERE wanted.value NOT IN (
          SELECT CAST(value AS TEXT)
            FROM json_each(CASE WHEN json_valid(e.tags) THEN e.tags ELSE '[]' END)))`;

function isActive(filter?: EntryFilter): boolean {
  return Boolean(filter?.kind || filter?.tags?.length);
}

function filterParams(filter?: EntryFilter): { kind: string | null; tags: string } {
  return { kind: filter?.kind || null, tags: JSON.stringify(filter?.tags ?? []) };
}

/**
 * Chinese, Japanese and Korean text. FTS5 splits text at spaces and punctuation,
 * so it would store a whole Chinese sentence as one word.
 */
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const CJK_CHAR = new RegExp(CJK.source, "gu");
const CJK_RUN = new RegExp(`${CJK.source}+`, "gu");

/** The text as it goes into the FTS index: each CJK character is a word of its own. */
function ftsText(text: string): string {
  return text.replace(CJK_CHAR, " $& ");
}

/**
 * Turn a free-text query into a safe FTS5 MATCH expression (OR of quoted terms).
 * CJK text becomes pairs of neighbouring characters: 连接池 -> "连 接" OR "接 池".
 */
function buildFtsQuery(query: string): string | null {
  const terms = new Set<string>();
  for (const [run] of query.matchAll(CJK_RUN)) {
    const chars = [...run];
    if (chars.length === 1) terms.add(chars[0]);
    for (let i = 0; i + 1 < chars.length; i++) terms.add(`${chars[i]} ${chars[i + 1]}`);
  }
  const rest = query.toLowerCase().replace(CJK_RUN, " ");
  for (const [word] of rest.matchAll(/[\p{L}\p{M}\p{N}_]+/gu)) {
    if (word.length > 1) terms.add(word);
  }
  return terms.size > 0 ? [...terms].map((t) => `"${t}"`).join(" OR ") : null;
}

interface RawRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  tags: string;
  evidence_urls: string;
  created_at: number;
}

function hydrate(row: RawRow): MemoryRow {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    tags: safeJsonArray(row.tags),
    evidence_urls: safeJsonArray(row.evidence_urls),
    created_at: row.created_at,
  };
}

function safeJsonArray(s: string): string[] {
  try {
    const v = JSON.parse(s);
    // Older versions imported a single text as it was. An update must not drop it.
    return Array.isArray(v) ? v.map(String) : typeof v === "string" ? [v] : [];
  } catch {
    return [];
  }
}

/** sqlite-vec accepts a raw little-endian float32 blob for vector columns. */
function vecToBlob(v: Float32Array): Buffer {
  return Buffer.from(v.buffer, v.byteOffset, v.byteLength);
}

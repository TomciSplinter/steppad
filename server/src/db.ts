import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";

export type Db = DatabaseSync;

export function openDb(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "step-pad.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;

    -- Current state of every launch, mirrored from the chain.
    CREATE TABLE IF NOT EXISTS launches (
      mint          TEXT PRIMARY KEY,
      launch        TEXT NOT NULL,
      creator       TEXT NOT NULL,
      name          TEXT NOT NULL DEFAULT '',
      symbol        TEXT NOT NULL DEFAULT '',
      uri           TEXT NOT NULL DEFAULT '',
      image         TEXT NOT NULL DEFAULT '',
      description   TEXT NOT NULL DEFAULT '',
      links         TEXT NOT NULL DEFAULT '{}',
      meta_loaded   INTEGER NOT NULL DEFAULT 0,
      status        TEXT NOT NULL,
      created_at    INTEGER NOT NULL,
      deadline      INTEGER NOT NULL,
      graduated_at  INTEGER NOT NULL,
      clearing_price TEXT NOT NULL DEFAULT '0',
      tokens_sold   TEXT NOT NULL,
      sol_escrowed  TEXT NOT NULL,
      pool          TEXT,
      terms         TEXT NOT NULL
    );

    -- Open positions, mirrored from the chain.
    CREATE TABLE IF NOT EXISTS positions (
      address   TEXT PRIMARY KEY,
      owner     TEXT NOT NULL,
      launch    TEXT NOT NULL,
      sol_paid  TEXT NOT NULL,
      tokens    TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS positions_owner ON positions(owner);
    CREATE INDEX IF NOT EXISTS positions_launch ON positions(launch);

    -- Everything that ever happened, from program events.
    CREATE TABLE IF NOT EXISTS events (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      signature     TEXT NOT NULL,
      seq           INTEGER NOT NULL,
      type          TEXT NOT NULL,
      launch        TEXT NOT NULL,
      wallet        TEXT,
      sol           TEXT,
      tokens        TEXT,
      fee           TEXT,
      price         TEXT,
      tokens_sold   TEXT,
      sol_escrowed  TEXT,
      slot          INTEGER NOT NULL,
      block_time    INTEGER NOT NULL,
      UNIQUE(signature, seq)
    );
    CREATE INDEX IF NOT EXISTS events_launch ON events(launch, id);

    CREATE TABLE IF NOT EXISTS cursor (key TEXT PRIMARY KEY, value TEXT NOT NULL);

    -- Token metadata documents hosted by this server.
    CREATE TABLE IF NOT EXISTS metadata (
      id          TEXT PRIMARY KEY,
      json        TEXT NOT NULL,
      created_at  INTEGER NOT NULL
    );
  `);
  return db;
}

export const getCursor = (db: Db, key: string): string | null =>
  ((db.prepare("SELECT value FROM cursor WHERE key = ?").get(key) as { value: string } | undefined)?.value) ?? null;

export const setCursor = (db: Db, key: string, value: string) =>
  db.prepare("INSERT INTO cursor(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);

export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

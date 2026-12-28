import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { config } from './config.js';

let db;

export function getDb() {
  if (db) return db;
  const dbPath = process.env.DB_PATH || config.dbPath;
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS challenges (
      nonce TEXT PRIMARY KEY,
      created_at INTEGER NOT NULL,
      used INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      address TEXT NOT NULL,
      pubkey TEXT NOT NULL,
      handle TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL,
      balance INTEGER NOT NULL,
      kills INTEGER NOT NULL DEFAULT 0,
      deaths INTEGER NOT NULL DEFAULT 0,
      buyin_txid TEXT UNIQUE,
      payout_txid TEXT,
      payout_beef TEXT,
      client_num INTEGER,
      created_at INTEGER NOT NULL,
      settled_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS ledger (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      kind TEXT NOT NULL,
      amount INTEGER NOT NULL,
      note TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT,
      message TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_blocks (
      height INTEGER PRIMARY KEY,
      merkle_root TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chain_txs (
      txid TEXT PRIMARY KEY,
      raw_hex TEXT NOT NULL,
      height INTEGER,
      mined INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS spent_outpoints (
      outpoint TEXT PRIMARY KEY,
      spending_txid TEXT NOT NULL
    );
  `);
  return db;
}

export function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}

export function metaGet(key) {
  const row = getDb().prepare('SELECT v FROM meta WHERE k = ?').get(key);
  return row ? row.v : null;
}

export function metaSet(key, value) {
  getDb().prepare('INSERT INTO meta(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(key, String(value));
}

export function addEvent(sessionId, message) {
  getDb().prepare('INSERT INTO events(session_id, message, created_at) VALUES(?, ?, ?)').run(sessionId, message, Date.now());
}

export function listEvents(sessionId, limit = 12) {
  return getDb().prepare('SELECT message, created_at FROM events WHERE session_id = ? ORDER BY id DESC LIMIT ?').all(sessionId, limit);
}

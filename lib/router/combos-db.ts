/**
 * Lưu cấu hình combo trong SQLite riêng của app: `data/router.sqlite`.
 *
 * Combo = tập model dùng làm nhóm; khi model trong combo lỗi (429/401/timeout)
 * router thử model tiếp theo (chiến lược fallback).
 */
import fs from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';

const DATA_DIR = path.join(process.cwd(), 'data');
const DB_FILE = path.join(DATA_DIR, 'router.sqlite');

export interface Combo {
  id: string;
  /** tên combo — dùng làm model string khi client gọi (`model: "haiku"`) */
  name: string;
  /** danh sách model, thứ tự = thứ tự thử */
  models: string[];
  createdAt: string;
  updatedAt: string;
}

let db: Database | null = null;

function getDb(): Database {
  if (db) return db;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  db = new Database(DB_FILE, { create: true });
  db.exec(`
    CREATE TABLE IF NOT EXISTS combos (
      id         TEXT PRIMARY KEY,
      name       TEXT NOT NULL UNIQUE,
      models     TEXT NOT NULL DEFAULT '[]',
      createdAt  TEXT NOT NULL,
      updatedAt  TEXT NOT NULL
    )
  `);
  return db;
}

function rowToCombo(row: Record<string, unknown>): Combo {
  let models: string[] = [];
  try {
    const parsed = JSON.parse(String(row.models ?? '[]')) as unknown;
    if (Array.isArray(parsed)) models = parsed.filter((m): m is string => typeof m === 'string');
  } catch {
    models = [];
  }
  return {
    id: String(row.id),
    name: String(row.name),
    models,
    createdAt: String(row.createdAt),
    updatedAt: String(row.updatedAt),
  };
}

export function listCombos(): Combo[] {
  const rows = getDb().prepare('SELECT * FROM combos ORDER BY createdAt ASC').all() as Record<string, unknown>[];
  return rows.map(rowToCombo);
}

export function getComboByName(name: string): Combo | null {
  const row = getDb().prepare('SELECT * FROM combos WHERE name = ?').get(name) as
    | Record<string, unknown>
    | undefined;
  return row ? rowToCombo(row) : null;
}

export function createCombo(name: string, models: string[]): Combo {
  const now = new Date().toISOString();
  const id = crypto.randomUUID();
  getDb()
    .prepare('INSERT INTO combos (id, name, models, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, JSON.stringify(models), now, now);
  return { id, name, models, createdAt: now, updatedAt: now };
}

export function updateCombo(id: string, patch: { name?: string; models?: string[] }): Combo | null {
  const existing = getDb().prepare('SELECT * FROM combos WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
  if (!existing) return null;
  const current = rowToCombo(existing);
  const next = {
    ...current,
    name: patch.name ?? current.name,
    models: patch.models ?? current.models,
    updatedAt: new Date().toISOString(),
  };
  getDb()
    .prepare('UPDATE combos SET name = ?, models = ?, updatedAt = ? WHERE id = ?')
    .run(next.name, JSON.stringify(next.models), next.updatedAt, id);
  return next;
}

export function deleteCombo(id: string): boolean {
  const res = getDb().prepare('DELETE FROM combos WHERE id = ?').run(id);
  return (res?.changes ?? 0) > 0;
}

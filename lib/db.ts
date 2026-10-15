import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

export const DB_FILENAME = 'db.sqlite';

function firstExistingDir(candidates: string[]): string {
  for (const dir of candidates) {
    try {
      if (fs.statSync(dir).isDirectory()) return dir;
    } catch {
      // keep looking
    }
  }
  return candidates[candidates.length - 1];
}

/** Đường dẫn folder chứa db.sqlite: biến môi trường > /data (container) > ~/.zcode (máy thật). */
export function dbDir(): string {
  const custom = process.env.ZCODE_DB_DIR;
  if (custom) return custom;
  return firstExistingDir([
    '/data/zcode-db',
    path.join(os.homedir(), '.zcode', 'cli', 'db'),
  ]);
}

export function liveDbPath(): string {
  return path.join(dbDir(), DB_FILENAME);
}

/** Folder bridge chia sẻ qua Syncthing: biến môi trường > /data (container) > ~/zcode-usage-sync. */
export function bridgeDir(): string {
  const custom = process.env.BRIDGE_DIR;
  if (custom) return custom;
  return firstExistingDir([
    '/data/bridge',
    path.join(os.homedir(), 'zcode-usage-sync'),
  ]);
}

/** Nhãn máy (home/work/...) hiện trong dashboard và tên file snapshot. */
export function machineLabel(): string {
  const env = process.env.MACHINE_LABEL;
  if (env) return env;
  try {
    return os.hostname();
  } catch {
    return 'unknown';
  }
}

export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}

/** Mở connection SQLite chỉ-đọc (WAL cho phép nhiều reader cùng lúc, không lock app ZCode). */
export function openReadonly(file: string) {
  // serverExternalPackages: 'better-sqlite3' đảm bảo import này ở runtime, không bị bundle
  return new Database(file, { readonly: true, fileMustExist: true });
}

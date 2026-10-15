import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { DB_FILENAME, dbDir, bridgeDir, machineLabel, openReadonly } from './db';
import { CLAUDE_SOURCE_ID, claudeSourceInfo, openClaudeDb } from './claude';

export type SourceKind = 'live' | 'snapshot' | 'claude';

export interface SourceInfo {
  /** 'live' | 'snap:<label>' | 'claude-live' */
  id: string;
  kind: SourceKind;
  /** Nhãn máy hoặc tên label của snapshot */
  label: string;
  file: string;
  sizeBytes: number;
  mtimeMs: number;
  /** Nguồn thuộc máy hiện tại */
  isSelf: boolean;
}

const connections = new Map<string, Database.Database>();

export function liveSourceId(): string {
  return 'live';
}

export function snapshotSourceId(label: string): string {
  return `snap:${label}`;
}

/** Liệt kê DB live của máy + mọi *.snapshot.sqlite trong folder bridge. */
export function listSources(): SourceInfo[] {
  const out: SourceInfo[] = [];
  const self = machineLabel();

  const livePath = path.join(dbDir(), DB_FILENAME);
  try {
    const st = fs.statSync(livePath);
    out.push({
      id: liveSourceId(),
      kind: 'live',
      label: self,
      file: livePath,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
      isSelf: true,
    });
  } catch {
    // Máy này không có DB zcode (chưa cài / đường dẫn khác) — chỉ còn snapshot trong bridge
  }

  let bridge: string;
  try {
    bridge = bridgeDir();
    for (const f of fs.readdirSync(bridge)) {
      if (!f.endsWith('.snapshot.sqlite')) continue;
      const label = f.replace(/\.snapshot\.sqlite$/, '');
      try {
        const file = path.join(bridge, f);
        const st = fs.statSync(file);
        out.push({
          id: snapshotSourceId(label),
          kind: 'snapshot',
          label,
          file,
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
          isSelf: label === self,
        });
      } catch {
        // file biến mất giữa lúc quét — bỏ qua
      }
    }
  } catch {
    // bridge chưa tồn tại
  }

  // nguồn Claude Code (~/.claude/projects jsonl) — nếu máy có cài
  const claude = claudeSourceInfo();
  if (claude) out.push(claude);

  return out;
}

export function findSource(id: string): SourceInfo | undefined {
  return listSources().find((s) => s.id === id);
}

/** Mở connection readonly + cache theo source id. Ném Error nếu thiếu nguồn/DB hỏng. */
export function openSource(id: string): Database.Database {
  const cached = connections.get(id);
  if (cached) return cached;

  if (id === CLAUDE_SOURCE_ID) {
    if (!claudeSourceInfo()) throw new Error('Máy này không có lịch sử Claude Code (~/.claude/projects)');
    const db = openClaudeDb();
    connections.set(id, db);
    return db;
  }

  const src = findSource(id);
  if (!src) throw new Error(`Không tìm thấy nguồn dữ liệu: ${id}`);

  const db = openReadonly(src.file);
  try {
    db.prepare('SELECT count(*) FROM session').get();
  } catch {
    db.close();
    throw new Error(`File không phải DB ZCode hợp lệ: ${src.file}`);
  }
  connections.set(id, db);
  return db;
}

export function closeSource(id: string): void {
  const db = connections.get(id);
  if (db) {
    db.close();
    connections.delete(id);
  }
}

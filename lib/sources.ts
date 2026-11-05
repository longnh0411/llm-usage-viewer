import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { DB_FILENAME, dbDir, machineLabel, openReadonly } from './db';
import { CLAUDE_SOURCE_ID, claudeSourceInfo, openClaudeDb } from './claude';
import { OPENCODE_SOURCE_ID, opencodeSourceInfo, openOpencodeDb } from './opencode';

export type SourceKind = 'live' | 'claude' | 'opencode';

export interface SourceInfo {
  /** 'live' | 'snap:<label>' | 'claude-live' */
  id: string;
  kind: SourceKind;
  /** Nhãn hiển thị (nhãn máy / Claude Code) */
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

/** Liệt kê nguồn của máy: DB sống ZCode + Claude Code (jsonl) — snapshot đã gỡ (27/10/2026). */
export function listSources(): SourceInfo[] {
  const out: SourceInfo[] = [];

  const livePath = path.join(dbDir(), DB_FILENAME);
  try {
    const st = fs.statSync(livePath);
    out.push({
      id: liveSourceId(),
      kind: 'live',
      label: machineLabel(),
      file: livePath,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
      isSelf: true,
    });
  } catch {
    // máy này không có DB ZCode — chỉ còn Claude Code nếu có jsonl
  }

  const claude = claudeSourceInfo();
  if (claude) out.push(claude);

  const opencode = opencodeSourceInfo();
  if (opencode) out.push(opencode);

  return out;
}

export function findSource(id: string): SourceInfo | undefined {
  return listSources().find((s) => s.id === id);
}

/** Mở connection readonly + cache theo source id. Ném Error nếu thiếu nguồn/DB hỏng. */
export function openSource(id: string): Database.Database {
  // Claude: mở QUA openClaudeDb() mỗi lần — nó tự cache theo fingerprint jsonl,
  // đặt trước check connections để session mới (jsonl đổi) được rebuild.
  if (id === CLAUDE_SOURCE_ID) {
    if (!claudeSourceInfo()) throw new Error('Máy này không có lịch sử Claude Code (~/.claude/projects)');
    const prev = connections.get(id);
    const db = openClaudeDb();
    if (prev && prev !== db) prev.close();
    connections.set(id, db);
    return db;
  }

  // OpenCode: rebuild in-memory khi DB/WAL đổi — openOpencodeDb tự đóng cache cũ.
  if (id === OPENCODE_SOURCE_ID) {
    if (!opencodeSourceInfo()) throw new Error('Máy này không có dữ liệu OpenCode (~/.local/share/opencode/opencode.db)');
    const db = openOpencodeDb();
    connections.set(id, db);
    return db;
  }

  const cached = connections.get(id);
  if (cached) return cached;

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

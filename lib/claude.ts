import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { SourceInfo } from './sources';

/**
 * Adapter Claude Code: đọc transcript JSONL (~/.claude/projects/**.jsonl)
 * và ép về đúng schema bảng lớp ZCode (session/model_usage/tool_usage)
 * thành sqlite in-memory → dùng lại mọi SQL của viewer không sửa.
 */

export const CLAUDE_SOURCE_ID = 'claude-live';

const CLAUDE_TABLE_DDL = `
CREATE TABLE session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer);
CREATE TABLE tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);
CREATE INDEX mu_session_idx ON model_usage(session_id);
CREATE INDEX tool_session_idx ON tool_usage(session_id);
`;

function claudeProjectsDir(): string {
  const custom = process.env.CLAUDE_PROJECTS_DIR;
  if (custom) return custom;
  return firstExisting([
    '/data/claude-projects', // container (compose mount)
    path.join(os.homedir(), '.claude', 'projects'),
  ]);
}

function firstExisting(paths: string[]): string {
  for (const p of paths) {
    try {
      if (fs.statSync(p).isDirectory()) return p;
    } catch {
      // tiếp tục
    }
  }
  return paths[paths.length - 1];
}

function listClaudeFiles(): { file: string; mtimeMs: number; size: number }[] {
  const root = claudeProjectsDir();
  let out: { file: string; mtimeMs: number; size: number }[] = [];
  try {
    for (const proj of fs.readdirSync(root)) {
      const dir = path.join(root, proj);
      let stat: fs.Stats;
      try { stat = fs.statSync(dir); } catch { continue; }
      if (!stat.isDirectory()) continue;
      for (const f of fs.readdirSync(dir)) {
        if (!f.endsWith('.jsonl')) continue;
        try {
          const st = fs.statSync(path.join(dir, f));
          out.push({ file: path.join(dir, f), mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // file biến mất giữa lúc quét
        }
      }
    }
  } catch {
    return out;
  }
  return out;
}

interface ClaudeParseResult {
  sessions: Record<string, unknown>[];
  modelUsage: Record<string, unknown>[];
  toolUsage: Record<string, unknown>[];
}

interface SessionState {
  /** usage của các assistant message — key message.id, giữ bản CUỐI (streaming ghi lại nhiều lần) */
  lastUsage: Map<string, { startedAt: number; usage: Record<string, unknown>; model: string | null; tools: { id: string; name: string }[] }>;
  title: string | null;
  firstUserTitle: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
}

function firstUserText(d: Record<string, unknown>): string | null {
  const m = d.message as Record<string, unknown> | undefined;
  if (!m) return null;
  const content = m.content;
  let text: string | null = null;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const part = content.find(
      (c) => (c as Record<string, unknown>)?.type === 'text',
    ) as Record<string, unknown> | undefined;
    text = typeof part?.text === 'string' ? part.text : null;
  }
  if (!text) return null;
  // bỏ phần meta IDE-selection/heading tag phổ biến trong log claude
  text = text.replace(/<(ide_selection|ide_open|system-reminder|command-name|local-command-stdout)[\s\S]*?<\/\1>/g, ' ').trim();
  if (!text || text.startsWith('<')) return null;
  return text.slice(0, 120);
}

function parseClaudeFile(file: string, projectIdFb: string, st: SessionState): void {
  const raw = fs.readFileSync(file, 'utf8');
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // dòng hỏng giữa chừng khi đang ghi
    }

    const tsIso = typeof d.timestamp === 'string' ? d.timestamp : null;
    const ts = tsIso ? Date.parse(tsIso) : null;
    if (ts && Number.isFinite(ts)) {
      if (st.created === null || ts < st.created) st.created = ts;
      if (st.updated === null || ts > st.updated) st.updated = ts;
    }
    if (!st.cwd && typeof d.cwd === 'string') st.cwd = d.cwd;

    const type = d.type;
    if (type === 'ai-title' && typeof d.aiTitle === 'string') {
      st.title = d.aiTitle;
      continue;
    }
    if (type !== 'assistant') continue;

    const m = d.message as Record<string, unknown> | undefined;
    if (!m) continue;
    const mid = typeof m.id === 'string' ? m.id : null;
    if (!mid) continue;

    const usage = (m.usage ?? {}) as Record<string, unknown>;
    const tools: { id: string; name: string }[] = [];
    const content = m.content;
    if (Array.isArray(content)) {
      for (const c of content) {
        const cc = c as Record<string, unknown>;
        if (cc?.type === 'tool_use' && typeof cc.name === 'string') {
          tools.push({ id: typeof cc.id === 'string' ? cc.id : `t${tools.length}`, name: cc.name });
        }
      }
    }
    // giữ bản CUỐI của message (bản đầy đủ nhất sau streaming)
    st.lastUsage.set(mid, {
      startedAt: ts ?? (st.updated ?? 0),
      usage,
      model: typeof m.model === 'string' ? m.model : null,
      tools,
    });
    if (!st.firstUserTitle) {
      // không đọc user từ file assistant-only — lưu tạm qua file
    }
    void projectIdFb;
  }
}

function parseFirstUser(file: string): string | null {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      try {
        const d = JSON.parse(line) as Record<string, unknown>;
        if (d.type !== 'user' || d.isMeta) continue;
        const t = firstUserText(d);
        if (t) return t;
      } catch {
        continue;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function buildClaudeDb(): Database.Database {
  const files = listClaudeFiles();
  const db = new Database(':memory:');
  db.exec(CLAUDE_TABLE_DDL);

  const insSession = db.prepare(
    `INSERT INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
     VALUES (?, NULL, ?, ?, ?, ?, NULL, 'interactive')`,
  );
  const insUsage = db.prepare(
    `INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id, model_id, agent, task_type, status,
       started_at, completed_at, tool_call_count, input_tokens, output_tokens, reasoning_tokens,
       cache_read_input_tokens, cache_creation_input_tokens)
     VALUES (?, ?, ?, 'main_turn', NULL, ?, NULL, 'interactive', 'completed', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTool = db.prepare(
    `INSERT INTO tool_usage (id, session_id, turn_id, tool_call_id, tool_name, status, started_at, duration_ms, output_bytes)
     VALUES (?, ?, ?, ?, ?, 'completed', ?, 0, 0)`,
  );

  const tx = db.transaction(() => {
    // session id có thể bị copy qua 2 project folder — giữ bản MỚI NHẤT (mtime) trước, bỏ bản sau
    const sorted = [...files].sort((a, b) => b.mtimeMs - a.mtimeMs);
    const seen = new Set<string>();
    for (const f of sorted) {
      const sessionId = path.basename(f.file, '.jsonl');
      if (seen.has(sessionId)) continue;
      seen.add(sessionId);
      const st: SessionState = {
        lastUsage: new Map(),
        title: null,
        firstUserTitle: null,
        cwd: null,
        created: null,
        updated: null,
      };
      parseClaudeFile(f.file, sessionId, st);
      if (st.lastUsage.size === 0) continue; // phiên rỗng — viewer tự lọc, bỏ hẳn

      const title = st.title ?? st.firstUserTitle ?? parseFirstUser(f.file);
      insSession.run(sessionId, st.cwd, title, st.created ?? 0, st.updated ?? 0);

      for (const [mid, rec] of st.lastUsage) {
        const num = (k: string): number => {
          const v = rec.usage[k];
          return typeof v === 'number' && Number.isFinite(v) ? v : 0;
        };
        // Claude: input_tokens = CHỈ token mới (tách riêng cache_read/cache_creation).
        // ZCode: input_tokens = TỔNG context gửi đi (bao gồm cả cache).
        // → chuẩn hoá: zc_input = claude_in + cacheR + cacheW để công thức "fresh = input − cacheRead" giữ nguyên.
        const cacheRead = num('cache_read_input_tokens');
        const cacheWrite = num('cache_creation_input_tokens');
        const inputTotal = num('input_tokens') + cacheRead + cacheWrite;
        insUsage.run(
          `${sessionId}:${mid}`,
          sessionId,
          mid,
          rec.model,
          rec.startedAt,
          rec.startedAt,
          rec.tools.length,
          inputTotal,
          num('output_tokens'),
          num('reasoning_tokens'),
          cacheRead,
          cacheWrite,
        );
        for (const t of rec.tools) {
          insTool.run(`${sessionId}:${mid}:${t.id}`, sessionId, mid, t.id, t.name, rec.startedAt);
        }
      }
    }
  });
  tx();
  return db;
}

/* ---------- cache theo mtime + size (được code claude ghi liên tục) ---------- */

interface ClaudeCache {
  files: Map<string, string>;
  db: Database.Database;
}
let cache: ClaudeCache | null = null;

function fingerprint(files: { file: string; mtimeMs: number; size: number }[]): Map<string, string> {
  const fp = new Map<string, string>();
  for (const f of files) fp.set(f.file, `${f.mtimeMs}:${f.size}`);
  return fp;
}

function sameFingerprint(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) {
    if (b.get(k) !== v) return false;
  }
  return true;
}

export function claudeSourceInfo(): SourceInfo | null {
  const files = listClaudeFiles();
  if (files.length === 0) return null;
  return {
    id: CLAUDE_SOURCE_ID,
    kind: 'claude',
    label: 'Claude Code',
    file: claudeProjectsDir(),
    sizeBytes: files.reduce((a, f) => a + f.size, 0),
    mtimeMs: Math.max(...files.map((f) => f.mtimeMs)),
    isSelf: true,
  };
}

export function openClaudeDb(): Database.Database {
  const files = listClaudeFiles();
  const fp = fingerprint(files);
  if (cache && sameFingerprint(cache.files, fp)) return cache.db;
  const db = buildClaudeDb();
  cache = { files: fp, db };
  return db;
}

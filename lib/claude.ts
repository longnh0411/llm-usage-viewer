import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import type { SourceInfo } from './sources';

/**
 * Adapter Claude Code: đọc transcript JSONL (~/.claude/projects/**.jsonl)
 * và ép về đúng schema bảng lớp ZCode (session/model_usage/tool_usage).
 *
 * Cache bền vững trong `data/claude-cache.sqlite`:
 * - Transcript là append-only → mỗi lần chỉ đọc phần byte MỚI của file.
 * - Trạng thái parse (read_pos, carry) lưu trong bảng `parsed_file` → restart
 *   server không phải đọc lại toàn bộ transcript.
 * - Message đã parse lưu ở bảng `file_msg`/`file_tool` theo từng file (kèm
 *   src_path) vì 1 session id có thể nằm ở 2 project folder; bảng chính
 *   `model_usage`/`tool_usage`/`session` dựng lại từ file MỚI NHẤT.
 *
 * Schema bảng chính giống hệt bảng in-memory cũ → mọi SQL trong queries.ts
 * chạy không đổi.
 */

export const CLAUDE_SOURCE_ID = 'claude-live';

const CACHE_FILE = path.join(process.cwd(), 'data', 'claude-cache.sqlite');

const CACHE_SCHEMA = `
-- bảng chính (viewer đọc bảng này)
CREATE TABLE IF NOT EXISTS session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE IF NOT EXISTS model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer);
CREATE TABLE IF NOT EXISTS tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);

-- bảng phụ: message đã parse, gắn với file nguồn
-- synced = 0 → message mới, chưa chép sang bảng chính
CREATE TABLE IF NOT EXISTS file_msg (
  src_path text, session_id text, message_id text, turn_id text, model_id text,
  started_at integer, tool_call_count integer,
  input_tokens integer, output_tokens integer, reasoning_tokens integer,
  cache_read integer, cache_write integer, synced integer not null default 0,
  PRIMARY KEY (src_path, message_id));
CREATE TABLE IF NOT EXISTS file_tool (
  src_path text, session_id text, turn_id text, tool_call_id text, tool_name text,
  started_at integer, synced integer not null default 0,
  PRIMARY KEY (src_path, turn_id, tool_call_id));

-- trạng thái parse từng file
CREATE TABLE IF NOT EXISTS parsed_file (
  path text primary key, session_id text, size integer, mtime_ms real,
  read_pos integer, carry blob, title text, first_user_title text, cwd text,
  created integer, updated integer);

CREATE INDEX IF NOT EXISTS mu_started_idx ON model_usage(started_at);
CREATE INDEX IF NOT EXISTS mu_session_idx ON model_usage(session_id);
CREATE INDEX IF NOT EXISTS tool_session_idx ON tool_usage(session_id);
CREATE INDEX IF NOT EXISTS fm_path_idx ON file_msg(src_path);
CREATE INDEX IF NOT EXISTS ft_path_idx ON file_tool(src_path);
`;

/** Index phụ thêm sau migration (cột `synced` có thể chưa tồn tại ở cache cũ). */
const SYNC_INDEXES = `
CREATE INDEX IF NOT EXISTS fm_unsynced_idx ON file_msg(synced, src_path);
CREATE INDEX IF NOT EXISTS ft_unsynced_idx ON file_tool(synced, src_path);
`;

function claudeProjectsDir(): string {
  const custom = process.env.CLAUDE_PROJECTS_DIR;
  if (custom) return custom;
  return firstExisting([path.join(os.homedir(), '.claude', 'projects')]);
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
  const out: { file: string; mtimeMs: number; size: number }[] = [];
  try {
    for (const proj of fs.readdirSync(root)) {
      const dir = path.join(root, proj);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(dir);
      } catch {
        continue;
      }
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

/* ---------- parse ---------- */

interface UsageRec {
  mid: string;
  startedAt: number;
  model: string | null;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  tools: { id: string; name: string }[];
}

interface Chunk {
  title: string | null;
  firstUserTitle: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
  usage: UsageRec[];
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

const num = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : 0;

/**
 * Parse các dòng đã lọc của 1 chunk byte.
 * Giữ bản CUỐI của mỗi message trong chunk (streaming ghi lại nhiều lần).
 */
function parseChunk(lines: string[]): Chunk {
  const chunk: Chunk = {
    title: null,
    firstUserTitle: null,
    cwd: null,
    created: null,
    updated: null,
    usage: [],
  };
  const byMid = new Map<string, UsageRec>();

  for (const line of lines) {
    let d: Record<string, unknown>;
    try {
      d = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // dòng hỏng giữa chừng khi đang ghi
    }

    const tsIso = typeof d.timestamp === 'string' ? d.timestamp : null;
    const ts = tsIso ? Date.parse(tsIso) : null;
    if (ts && Number.isFinite(ts)) {
      if (chunk.created === null || ts < chunk.created) chunk.created = ts;
      if (chunk.updated === null || ts > chunk.updated) chunk.updated = ts;
    }
    if (!chunk.cwd && typeof d.cwd === 'string') chunk.cwd = d.cwd;

    const type = d.type;
    if (type === 'ai-title' && typeof d.aiTitle === 'string') {
      chunk.title = d.aiTitle;
      continue;
    }
    if (type === 'user') {
      if (d.isMeta) continue;
      if (!chunk.firstUserTitle) {
        const t = firstUserText(d);
        if (t) chunk.firstUserTitle = t;
      }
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

    byMid.set(mid, {
      mid,
      startedAt: ts ?? 0,
      model: typeof m.model === 'string' ? m.model : null,
      input: num(usage.input_tokens),
      output: num(usage.output_tokens),
      reasoning: num(usage.reasoning_tokens),
      cacheRead: num(usage.cache_read_input_tokens),
      cacheWrite: num(usage.cache_creation_input_tokens),
      tools,
    });
  }

  chunk.usage = [...byMid.values()];
  return chunk;
}

/** Trạng thái parse đã lưu của 1 file. */
interface FileState {
  readPos: number;
  carry: Buffer;
  title: string | null;
  firstUserTitle: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
}

interface FileRow {
  path: string;
  session_id: string;
  size: number;
  mtime_ms: number;
  read_pos: number;
  carry: Uint8Array | null;
  title: string | null;
  first_user_title: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
}

const EMPTY_STATE: FileState = {
  readPos: 0,
  carry: Buffer.alloc(0),
  title: null,
  firstUserTitle: null,
  cwd: null,
  created: null,
  updated: null,
};

function rowToState(row: FileRow | undefined): FileState {
  if (!row) return { ...EMPTY_STATE };
  return {
    readPos: row.read_pos ?? 0,
    carry: row.carry ? Buffer.from(row.carry) : Buffer.alloc(0),
    title: row.title,
    firstUserTitle: row.first_user_title,
    cwd: row.cwd,
    created: row.created,
    updated: row.updated,
  };
}

/**
 * Đọc phần byte MỚI của file (append-only) → trả chunk đã parse + trạng thái mới.
 */
function readNewBytes(
  file: string,
  size: number,
  state: FileState,
): { chunk: Chunk; next: FileState; truncated: boolean } {
  const next: FileState = { ...state };
  let truncated = false;

  // file bị truncate / ghi lại → đọc lại từ đầu
  if (size < next.readPos) {
    truncated = true;
    next.readPos = 0;
    next.carry = Buffer.alloc(0);
  }
  if (size === next.readPos) {
    return { chunk: parseChunk([]), next, truncated };
  }

  let all: Buffer;
  if (next.readPos === 0 && !next.carry.length) {
    // lần đầu: readFileSync nhanh gấp 5 lần manual readSync chunks
    all = fs.readFileSync(file);
    next.readPos = all.length;
  } else {
    const fd = fs.openSync(file, 'r');
    const chunks: Buffer[] = next.carry.length ? [next.carry] : [];
    const want = size - next.readPos;
    try {
      let consumed = 0;
      while (consumed < want) {
        const sizeChunk = Math.min(want - consumed, 4 << 20);
        const buf = Buffer.alloc(sizeChunk);
        const n = fs.readSync(fd, buf, 0, sizeChunk, next.readPos + consumed);
        if (n <= 0) break;
        chunks.push(buf.subarray(0, n));
        consumed += n;
      }
      next.readPos += consumed;
    } finally {
      fs.closeSync(fd);
    }
    all = Buffer.concat(chunks);
  }

  const nl = all.lastIndexOf(0x0a);
  if (nl < 0) {
    // chưa có dòng hoàn chỉnh nào → giữ lại byte cho lần sau
    next.carry = all;
    return { chunk: parseChunk([]), next, truncated };
  }
  const complete = all.subarray(0, nl + 1);
  next.carry = all.subarray(nl + 1);

  // Chỉ decode dòng thực sự cần: dòng nào chứa "type":"assistant|ai-title|user"
  // mới decode (Buffer.includes so khớp byte, không tạo string cho dòng khác).
  const lines: string[] = [];
  {
    let start = 0;
    while (start <= complete.length) {
      const end = complete.indexOf(0x0a, start);
      const seg = complete.subarray(start, end < 0 ? complete.length : end);
      if (
        seg.length > 0 &&
        (seg.includes('"type":"assistant"') ||
          seg.includes('"type":"ai-title"') ||
          seg.includes('"type":"user"'))
      ) {
        lines.push(seg.toString('utf8'));
      }
      if (end < 0) break;
      start = end + 1;
    }
  }

  const chunk = parseChunk(lines);

  // gộp metadata chunk mới vào trạng thái (giữ giá trị cũ nếu chunk mới không có)
  if (chunk.title) next.title = chunk.title;
  if (!next.firstUserTitle && chunk.firstUserTitle) next.firstUserTitle = chunk.firstUserTitle;
  if (chunk.cwd) next.cwd = chunk.cwd;
  if (chunk.created !== null) {
    next.created = next.created === null ? chunk.created : Math.min(next.created, chunk.created);
  }
  if (chunk.updated !== null) {
    next.updated = next.updated === null ? chunk.updated : Math.max(next.updated, chunk.updated);
  }

  return { chunk, next, truncated };
}

/* ---------- cache DB ---------- */

let db: Database | null = null;

function getDb(): Database {
  if (db) return db;
  fs.mkdirSync(path.dirname(CACHE_FILE), { recursive: true });
  db = new Database(CACHE_FILE, { create: true });
  db.exec(CACHE_SCHEMA);

  // migration: cache tạo ở bản cũ chưa có cột `synced` → thêm và đánh dấu
  // toàn bộ message là đã sync (bảng chính đã có chúng rồi).
  const cols = (t: string): string[] =>
    (db!.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);

  for (const t of ['file_msg', 'file_tool']) {
    if (!cols(t).includes('synced')) {
      db!.exec(`ALTER TABLE ${t} ADD COLUMN synced integer NOT NULL DEFAULT 1`);
    }
  }

  db!.exec(SYNC_INDEXES);
  return db;
}

/**
 * Chép message MỚI (synced = 0) của file chủ sang bảng chính.
 *
 * Cờ `synced` tránh phải so khớp từng dòng với bảng chính (NOT EXISTS trên
 * `model_usage.id` không có index → O(n²), 3.6k dòng thành 1.1s).
 * `full=true` dùng khi file bị truncate → xoá hẳn rồi chép lại từ đầu.
 */
function rebuildSession(d: Database, sessionId: string, ownerPath: string, full = false): void {
  if (full) {
    d.prepare('DELETE FROM model_usage WHERE session_id = ?').run(sessionId);
    d.prepare('DELETE FROM tool_usage WHERE session_id = ?').run(sessionId);
    d.prepare('UPDATE file_msg SET synced = 0 WHERE src_path = ?').run(ownerPath);
    d.prepare('UPDATE file_tool SET synced = 0 WHERE src_path = ?').run(ownerPath);
  }

  const owner = d
    .prepare('SELECT * FROM parsed_file WHERE path = ?')
    .get(ownerPath) as FileRow | undefined;
  if (!owner) {
    d.prepare('DELETE FROM session WHERE id = ?').run(sessionId);
    return;
  }

  const title = owner.title ?? owner.first_user_title;
  d.prepare(
    `INSERT OR REPLACE INTO session
     (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
     VALUES (?, NULL, ?, ?, ?, ?, NULL, 'interactive')`,
  ).run(sessionId, owner.cwd, title, owner.created ?? 0, owner.updated ?? 0);

  // Claude: input_tokens = CHỈ token mới (tách riêng cache_read/cache_creation).
  // ZCode: input_tokens = TỔNG context gửi đi (bao gồm cả cache).
  // → chuẩn hoá: zc_input = claude_in + cacheR + cacheW để công thức
  //   "fresh = input − cacheRead" giữ nguyên.
  d.prepare(
    `INSERT OR REPLACE INTO model_usage
     (id, session_id, turn_id, query_source, provider_id, model_id, agent, task_type, status,
      started_at, completed_at, tool_call_count, input_tokens, output_tokens, reasoning_tokens,
      cache_read_input_tokens, cache_creation_input_tokens)
     SELECT ? || ':' || m.message_id, ?, m.message_id, 'main_turn', NULL, m.model_id, NULL, 'interactive',
            'completed', m.started_at, m.started_at, m.tool_call_count,
            m.input_tokens + m.cache_read + m.cache_write, m.output_tokens, m.reasoning_tokens,
            m.cache_read, m.cache_write
     FROM file_msg m
     WHERE m.src_path = ? AND m.synced = 0`,
  ).run(sessionId, sessionId, ownerPath);

  d.prepare(
    `INSERT OR REPLACE INTO tool_usage
     (id, session_id, turn_id, tool_call_id, tool_name, status, started_at, duration_ms, output_bytes)
     SELECT ? || ':' || t.turn_id || ':' || t.tool_call_id, ?, t.turn_id, t.tool_call_id, t.tool_name,
            'completed', t.started_at, 0, 0
     FROM file_tool t
     WHERE t.src_path = ? AND t.synced = 0`,
  ).run(sessionId, sessionId, ownerPath);

  d.prepare('UPDATE file_msg SET synced = 1 WHERE src_path = ? AND synced = 0').run(ownerPath);
  d.prepare('UPDATE file_tool SET synced = 1 WHERE src_path = ? AND synced = 0').run(ownerPath);
}

/**
 * Đồng bộ cache với trạng thái đĩa hiện tại.
 *
 * - File không đổi (size + mtime) → bỏ qua.
 * - File đổi → đọc phần byte mới, ghi vào file_msg/file_tool.
 * - Session có nhiều file (copy sang 2 project folder) → file MỚI NHẤT là chủ.
 * - File bị xoá → dọn dữ liệu.
 */
function syncCache(files: { file: string; mtimeMs: number; size: number }[]): void {
  const d = getDb();

  const known = new Map<string, FileRow>();
  for (const r of d.prepare('SELECT * FROM parsed_file').all() as FileRow[]) {
    known.set(r.path, r);
  }

  // mới nhất trước → session trùng sẽ do file mới hơn làm chủ
  const sorted = [...files].sort((a, b) => b.mtimeMs - a.mtimeMs);
  const owner = new Map<string, string>(); // sessionId → path chủ
  const seenPaths = new Set<string>();
  const touchedSessions = new Set<string>();
  const truncatedSessions = new Set<string>();

  const tx = d.transaction(() => {
    for (const f of sorted) {
      seenPaths.add(f.file);
      const sessionId = path.basename(f.file, '.jsonl');
      const isOwner = !owner.has(sessionId);
      if (isOwner) owner.set(sessionId, f.file);

      const prev = known.get(f.file);
      const unchanged =
        prev !== undefined && prev.size === f.size && prev.mtime_ms === f.mtimeMs;
      if (unchanged) continue;

      const state = rowToState(prev);
      const { chunk, next, truncated } = readNewBytes(f.file, f.size, state);

      if (truncated) {
        // file bị ghi lại → xoá dữ liệu cũ của file này rồi nạp lại
        d.prepare('DELETE FROM file_msg WHERE src_path = ?').run(f.file);
        d.prepare('DELETE FROM file_tool WHERE src_path = ?').run(f.file);
        truncatedSessions.add(sessionId);
      }

      for (const rec of chunk.usage) {
        // synced = 0 → message mới, chưa chép sang bảng chính.
        // Streaming ghi lại cùng message id nhiều lần → REPLACE giữ bản cuối
        // (bản sau có usage đầy đủ hơn). Nhưng nếu message đã synced=1 thì
        // REPLACE sẽ reset cờ → message cần chép lại (đúng, vì usage đổi).
        d.prepare(
          `INSERT OR REPLACE INTO file_msg
           (src_path, session_id, message_id, turn_id, model_id, started_at, tool_call_count,
            input_tokens, output_tokens, reasoning_tokens, cache_read, cache_write, synced)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
        ).run(
          f.file,
          sessionId,
          rec.mid,
          rec.mid,
          rec.model,
          rec.startedAt,
          rec.tools.length,
          rec.input,
          rec.output,
          rec.reasoning,
          rec.cacheRead,
          rec.cacheWrite,
        );
        for (const t of rec.tools) {
          d.prepare(
            `INSERT OR REPLACE INTO file_tool
             (src_path, session_id, turn_id, tool_call_id, tool_name, started_at, synced)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
          ).run(f.file, sessionId, rec.mid, t.id, t.name, rec.startedAt);
        }
      }

      d.prepare(
        `INSERT OR REPLACE INTO parsed_file
         (path, session_id, size, mtime_ms, read_pos, carry, title, first_user_title, cwd, created, updated)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        f.file,
        sessionId,
        f.size,
        f.mtimeMs,
        next.readPos,
        next.carry.length ? next.carry : null,
        next.title,
        next.firstUserTitle,
        next.cwd,
        next.created,
        next.updated,
      );

      touchedSessions.add(sessionId);
    }

    // dọn file đã bị xoá khỏi đĩa
    for (const [p, row] of known) {
      if (seenPaths.has(p)) continue;
      d.prepare('DELETE FROM file_msg WHERE src_path = ?').run(p);
      d.prepare('DELETE FROM file_tool WHERE src_path = ?').run(p);
      d.prepare('DELETE FROM parsed_file WHERE path = ?').run(p);
      touchedSessions.add(row.session_id);
    }

    // dựng lại bảng chính cho các session bị đụng
    for (const sessionId of touchedSessions) {
      const ownerPath = owner.get(sessionId);
      if (ownerPath) {
        rebuildSession(d, sessionId, ownerPath, truncatedSessions.has(sessionId));
      } else {
        // không còn file nào giữ phiên này → xoá hẳn
        d.prepare('DELETE FROM model_usage WHERE session_id = ?').run(sessionId);
        d.prepare('DELETE FROM tool_usage WHERE session_id = ?').run(sessionId);
        d.prepare('DELETE FROM session WHERE id = ?').run(sessionId);
      }
    }
  });
  tx();
}

/* ---------- cache theo mtime + size (được code claude ghi liên tục) ---------- */

interface ClaudeCache {
  files: Map<string, string>;
  db: Database;
}
let cache: ClaudeCache | null = null;
/** đang có 1 lần sync nền đã hẹn → không hẹn thêm (dedupe). */
let syncScheduled = false;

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

export function openClaudeDb(): Database {
  const files = listClaudeFiles();
  const fp = fingerprint(files);
  const d = getDb();

  if (cache && sameFingerprint(cache.files, fp)) return d;

  // Stale-while-revalidate: file jsonl vừa đổi (Claude Code đang chạy) → nếu
  // sync ngay thì mọi API khác phải xếp hàng sau (sync chặn event loop).
  // Trả DB cũ (lệch vài chục ms, không ai thấy) và sync ở tick sau.
  //
  // Dedupe: nhiều route gọi cùng lúc (dashboard gọi /api/sessions + /api/daily)
  // → chỉ hẹn MỘT lần sync, không sync song song.
  if (cache) {
    if (!syncScheduled) {
      syncScheduled = true;
      setTimeout(() => {
        syncScheduled = false;
        const f2 = listClaudeFiles();
        const fp2 = fingerprint(f2);
        if (!cache || !sameFingerprint(cache.files, fp2)) {
          syncCache(f2);
          cache = { files: fp2, db: d };
        }
      }, 0);
    }
    return d;
  }

  syncCache(files);
  cache = { files: fp, db: d };
  return d;
}

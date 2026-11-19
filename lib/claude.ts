import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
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

/** Chỉ 3 loại dòng JSONL mà viewer cần — lọc bằng regex trước khi JSON.parse
 *  (56k dòng → 18.5k, JSON.parse là phần tốn nhất). */
const NEEDED_TYPE = /"type":"(?:assistant|ai-title|user)"/;

function parseClaudeLines(lines: string[], st: SessionState): void {
  for (const line of lines) {
    if (!NEEDED_TYPE.test(line)) continue;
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
    if (type === 'user') {
      if (d.isMeta) continue;
      if (!st.firstUserTitle) {
        const t = firstUserText(d);
        if (t) st.firstUserTitle = t;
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
    // giữ bản CUỐI của message (bản đầy đủ nhất sau streaming)
    st.lastUsage.set(mid, {
      startedAt: ts ?? (st.updated ?? 0),
      usage,
      model: typeof m.model === 'string' ? m.model : null,
      tools,
    });
  }
}

/** Kết quả parse 1 file jsonl — cache theo offset byte đã đọc để chỉ đọc phần mới. */
interface ParsedFile {
  title: string | null;
  firstUserTitle: string | null;
  cwd: string | null;
  created: number | null;
  updated: number | null;
  usage: { mid: string; startedAt: number; model: string | null; input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number; tools: { id: string; name: string }[] }[];
}

/** cache mỗi file: byte đã đọc từ đĩa + phần dư chưa hoàn chỉnh + kết quả parse tích luỹ */
const fileCache = new Map<
  string,
  { readPos: number; carry: Buffer; st: SessionState; usage: Map<string, ParsedFile['usage'][number]> }
>();

/**
 * File jsonl của Claude Code là append-only (đã kiểm: 64KB đầu mọi file
 * không đổi khi file lớn lên) → chỉ đọc phần mới thay vì parse lại toàn bộ.
 * Nếu size < readPos (file bị truncate/ghi lại) → đọc lại từ đầu.
 */
function parseClaudeFile(file: string, size: number): ParsedFile {
  let c = fileCache.get(file);
  if (!c || size < c.readPos) {
    c = {
      readPos: 0,
      carry: Buffer.alloc(0),
      st: {
        lastUsage: new Map(),
        title: null,
        firstUserTitle: null,
        cwd: null,
        created: null,
        updated: null,
      },
      usage: new Map(),
    };
    fileCache.set(file, c);
  }
  if (size === c.readPos) {
    return { ...c.st, usage: [...c.usage.values()] };
  }

  let all: Buffer;
  if (c.readPos === 0 && !c.carry.length) {
    // lần đầu: readFileSync nhanh gấp 5 lần manual readSync chunks
    all = fs.readFileSync(file);
    c.readPos = all.length;
  } else {
    const fd = fs.openSync(file, 'r');
    const chunks: Buffer[] = c.carry.length ? [c.carry] : [];
    const want = size - c.readPos;
    try {
      let consumed = 0;
      while (consumed < want) {
        const sizeChunk = Math.min(want - consumed, 4 << 20);
        const buf = Buffer.alloc(sizeChunk);
        const n = fs.readSync(fd, buf, 0, sizeChunk, c.readPos + consumed);
        if (n <= 0) break;
        chunks.push(buf.subarray(0, n));
        consumed += n;
      }
      c.readPos += consumed;
    } finally {
      fs.closeSync(fd);
    }
    all = Buffer.concat(chunks);
  }

  const nl = all.lastIndexOf(0x0a);
  if (nl < 0) {
    // chưa có dòng hoàn chỉnh nào → giữ lại byte cho lần sau
    c.carry = all;
    return { ...c.st, usage: [...c.usage.values()] };
  }
  const complete = all.subarray(0, nl + 1);
  c.carry = all.subarray(nl + 1);

  // Chỉ decode dòng thực sự cần: dòng nào chứa "type":"assistant|ai-title|user"
  // mới decode (Buffer.includes so khớp byte, không tạo string cho dòng khác).
  // decode toàn bộ 180MB mất 3.3s, quét byte + decode 19k dòng chỉ mất ~2s.
  const lines: string[] = [];
  {
    let start = 0;
    while (start <= complete.length) {
      const end = complete.indexOf(0x0a, start);
      const seg = complete.subarray(start, end < 0 ? complete.length : end);
      if (seg.length > 0) {
        if (
          seg.includes('"type":"assistant"') ||
          seg.includes('"type":"ai-title"') ||
          seg.includes('"type":"user"')
        ) {
          lines.push(seg.toString('utf8'));
        }
      }
      if (end < 0) break;
      start = end + 1;
    }
  }
  const before = new Map(c.st.lastUsage);
  parseClaudeLines(lines, c.st);

  // chỉ message mới hoặc bản streaming mới hơn mới cần cập nhật
  for (const [mid, rec] of c.st.lastUsage) {
    if (before.get(mid) === rec) continue;
    const num = (k: string): number => {
      const v = rec.usage[k];
      return typeof v === 'number' && Number.isFinite(v) ? v : 0;
    };
    c.usage.set(mid, {
      mid,
      startedAt: rec.startedAt,
      model: rec.model,
      input: num('input_tokens'),
      output: num('output_tokens'),
      reasoning: num('reasoning_tokens'),
      cacheRead: num('cache_read_input_tokens'),
      cacheWrite: num('cache_creation_input_tokens'),
      tools: rec.tools,
    });
  }

  return { ...c.st, usage: [...c.usage.values()] };
}

function buildClaudeDb(files: { file: string; mtimeMs: number; size: number }[]): Database {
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
      const p = parseClaudeFile(f.file, f.size);
      if (p.usage.length === 0) continue; // phiên rỗng — viewer tự lọc, bỏ hẳn

      const title = p.title ?? p.firstUserTitle;
      insSession.run(sessionId, p.cwd, title, p.created ?? 0, p.updated ?? 0);

      for (const rec of p.usage) {
        // Claude: input_tokens = CHỈ token mới (tách riêng cache_read/cache_creation).
        // ZCode: input_tokens = TỔNG context gửi đi (bao gồm cả cache).
        // → chuẩn hoá: zc_input = claude_in + cacheR + cacheW để công thức "fresh = input − cacheRead" giữ nguyên.
        const inputTotal = rec.input + rec.cacheRead + rec.cacheWrite;
        insUsage.run(
          `${sessionId}:${rec.mid}`,
          sessionId,
          rec.mid,
          rec.model,
          rec.startedAt,
          rec.startedAt,
          rec.tools.length,
          inputTotal,
          rec.output,
          rec.reasoning,
          rec.cacheRead,
          rec.cacheWrite,
        );
        for (const t of rec.tools) {
          insTool.run(`${sessionId}:${rec.mid}:${t.id}`, sessionId, rec.mid, t.id, t.name, rec.startedAt);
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
  db: Database;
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

export function openClaudeDb(): Database {
  const files = listClaudeFiles();
  const fp = fingerprint(files);
  if (cache && sameFingerprint(cache.files, fp)) return cache.db;

  // Stale-while-revalidate: file jsonl vừa đổi (Claude Code đang chạy) → nếu
  // rebuild ngay thì mọi API khác phải xếp hàng sau (build chặn event loop).
  // Trả DB cũ (lệch vài trăm ms, không ai thấy) và rebuild ở tick sau.
  if (cache) {
    setTimeout(() => {
      const f2 = listClaudeFiles();
      const fp2 = fingerprint(f2);
      if (cache && !sameFingerprint(cache.files, fp2)) {
        cache = { files: fp2, db: buildClaudeDb(f2) };
      }
    }, 0);
    return cache.db;
  }

  const db = buildClaudeDb(files);
  cache = { files: fp, db };
  return db;
}

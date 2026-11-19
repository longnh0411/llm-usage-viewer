import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import type { SourceInfo } from './sources';

/**
 * Adapter OpenCode: đọc DB SQLite của OpenCode (~/.local/share/opencode/opencode.db)
 * và ép về schema bảng lớp ZCode (session/model_usage/tool_usage + message/part)
 * thành sqlite in-memory → dùng lại mọi SQL của viewer không sửa.
 *
 * OpenCode CLI và app desktop dùng chung 1 DB này trên cùng máy.
 */

export const OPENCODE_SOURCE_ID = 'opencode-live';

const OPENCODE_TABLE_DDL = `
CREATE TABLE session (
  id text primary key, parent_id text, directory text, title text,
  time_created integer, time_updated integer, time_archived integer, task_type text);
CREATE TABLE model_usage (
  id text, session_id text, turn_id text, query_source text, provider_id text, model_id text,
  agent text, task_type text, status text, started_at integer, completed_at integer,
  tool_call_count integer, input_tokens integer, output_tokens integer,
  reasoning_tokens integer, cache_read_input_tokens integer, cache_creation_input_tokens integer,
  first_token_at integer, duration_ms integer, time_to_first_token_ms integer);
CREATE TABLE tool_usage (
  id text, session_id text, turn_id text, tool_call_id text, tool_name text,
  status text, started_at integer, duration_ms integer, output_bytes integer);
CREATE TABLE message (
  id text primary key, session_id text, sequence integer, data text);
CREATE TABLE part (
  id text primary key, message_id text, session_id text, sequence integer, data text);
CREATE INDEX mu_session_idx ON model_usage(session_id);
CREATE INDEX tool_session_idx ON tool_usage(session_id);
CREATE INDEX message_session_idx ON message(session_id);
CREATE INDEX part_session_idx ON part(session_id);
`;

export function opencodeDbPath(): string {
  const custom = process.env.OPENCODE_DB_PATH;
  if (custom) return custom;
  return path.join(os.homedir(), '.local', 'share', 'opencode', 'opencode.db');
}

function statFiles(file: string): fs.Stats[] {
  const out: fs.Stats[] = [];
  // KHÔNG gồm -shm: đó chỉ là shared-memory index, mtime của nó đổi mỗi lần
  // có reader → fingerprint luôn khác → rebuild DB 1.2s dù dữ liệu không đổi.
  for (const f of [file, `${file}-wal`]) {
    try {
      out.push(fs.statSync(f));
    } catch {
      // file phụ không tồn tại
    }
  }
  return out;
}

function fingerprint(file: string): string {
  return statFiles(file)
    .map((st) => `${st.mtimeMs}:${st.size}`)
    .join('|');
}

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);

interface OcUsageRow {
  id: string;
  session_id: string;
  turnId: string | null;
  providerId: string | null;
  modelId: string | null;
  agent: string | null;
  taskType: string;
  status: string;
  startedAt: number;
  completedAt: number | null;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

interface OcToolRow {
  id: string;
  sessionId: string;
  turnId: string | null;
  callId: string;
  name: string;
  status: string;
  startedAt: number;
  durationMs: number;
  outputBytes: number;
}

function buildOpencodeDb(file: string): Database {
  const src = new Database(file, { readonly: true });
  const db = new Database(':memory:');
  db.exec(OPENCODE_TABLE_DDL);

  const insSession = db.prepare(
    `INSERT OR REPLACE INTO session (id, parent_id, directory, title, time_created, time_updated, time_archived, task_type)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insUsage = db.prepare(
    `INSERT INTO model_usage (id, session_id, turn_id, query_source, provider_id, model_id, agent, task_type, status,
       started_at, completed_at, tool_call_count, input_tokens, output_tokens, reasoning_tokens,
       cache_read_input_tokens, cache_creation_input_tokens, first_token_at, duration_ms, time_to_first_token_ms)
     VALUES (?, ?, ?, 'main_turn', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insTool = db.prepare(
    `INSERT INTO tool_usage (id, session_id, turn_id, tool_call_id, tool_name, status, started_at, duration_ms, output_bytes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insMessage = db.prepare(
    `INSERT OR REPLACE INTO message (id, session_id, sequence, data) VALUES (?, ?, ?, ?)`,
  );
  const insPart = db.prepare(
    `INSERT OR REPLACE INTO part (id, message_id, session_id, sequence, data) VALUES (?, ?, ?, ?, ?)`,
  );

  const tx = db.transaction(() => {
    const sessionParent = new Map<string, string | null>();
    const sessionRows = src
      .prepare(
        `SELECT id, parent_id, directory, title, time_created, time_updated, time_archived
         FROM session`,
      )
      .all() as Record<string, unknown>[];
    for (const row of sessionRows) {
      const sessionId = String(row.id);
      const parentId = s(row.parent_id);
      sessionParent.set(sessionId, parentId);
      insSession.run(
        sessionId,
        parentId,
        s(row.directory),
        s(row.title),
        n(row.time_created),
        n(row.time_updated),
        row.time_archived != null ? n(row.time_archived) : null,
        parentId && parentId !== sessionId ? 'subagent_child' : 'interactive',
      );
    }

    const usageRows: OcUsageRow[] = [];
    const toolRows: OcToolRow[] = [];
    const turnByMessage = new Map<string, string | null>();
    const seqBySession = new Map<string, number>();
    const seqByMessage = new Map<string, number>();
    const toolCountByMessage = new Map<string, number>();
    const firstPartByMessage = new Map<string, number>();

    const messageRows = src
      .prepare(
        `SELECT id, session_id, time_created, data FROM message
         ORDER BY session_id, time_created, id`,
      )
      .all() as Record<string, unknown>[];
    for (const row of messageRows) {
      const id = String(row.id);
      const sessionId = String(row.session_id);
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(String(row.data)) as Record<string, unknown>;
      } catch {
        data = {};
      }
      const seq = (seqBySession.get(sessionId) ?? 0) + 1;
      seqBySession.set(sessionId, seq);

      const role = data.role === 'user' ? 'user' : 'assistant';
      const time = (data.time ?? {}) as Record<string, unknown>;
      const created = n(time.created) || n(row.time_created);
      const model = (data.model ?? {}) as Record<string, unknown>;
      const modelId = s(data.modelID) ?? s(model.modelID);
      const parentId = s(data.parentID);

      insMessage.run(
        id,
        sessionId,
        seq,
        JSON.stringify({
          role,
          time: { created },
          modelId,
          semantics: data.semantics,
        }),
      );
      turnByMessage.set(id, parentId);

      if (role !== 'assistant') continue;
      const tokens = (data.tokens ?? {}) as Record<string, unknown>;
      const cache = (tokens.cache ?? {}) as Record<string, unknown>;
      const input = n(tokens.input);
      const output = n(tokens.output);
      const reasoning = n(tokens.reasoning);
      const cacheRead = n(cache.read);
      const cacheWrite = n(cache.write);
      const total = n(tokens.total) || input + output + reasoning + cacheRead + cacheWrite;
      if (total <= 0) continue;

      const startedAt = created;
      const completedAt = n(time.completed) || null;
      const sessionParentId = sessionParent.get(sessionId) ?? null;
      usageRows.push({
        id,
        session_id: sessionId,
        turnId: parentId ?? id,
        providerId: s(data.providerID) ?? s(model.providerID),
        modelId,
        agent: s(data.agent),
        taskType: sessionParentId && sessionParentId !== sessionId ? 'subagent_child' : 'interactive',
        status: completedAt ? 'completed' : 'running',
        startedAt,
        completedAt,
        // Chuẩn hoá giống Claude: input_tokens = TỔNG context (gồm cache)
        // để công thức fresh = input − cacheRead của viewer giữ nguyên.
        input: input + cacheRead + cacheWrite,
        output,
        reasoning,
        cacheRead,
        cacheWrite,
      });
    }

    const partRows = src
      .prepare(
        `SELECT id, message_id, session_id, time_created, time_updated, data FROM part
         ORDER BY session_id, message_id, time_created, id`,
      )
      .all() as Record<string, unknown>[];
    for (const row of partRows) {
      const id = String(row.id);
      const messageId = String(row.message_id);
      const sessionId = String(row.session_id);
      const startedAt = n(row.time_created);
      const durationMs = Math.max(0, n(row.time_updated) - startedAt);
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(String(row.data)) as Record<string, unknown>;
      } catch {
        data = {};
      }

      const seq = (seqByMessage.get(messageId) ?? 0) + 1;
      seqByMessage.set(messageId, seq);
      insPart.run(id, messageId, sessionId, seq, JSON.stringify(data));

      if (!firstPartByMessage.has(messageId) || startedAt < (firstPartByMessage.get(messageId) ?? startedAt)) {
        firstPartByMessage.set(messageId, startedAt);
      }

      if (data.type !== 'tool') continue;
      const state = (data.state ?? {}) as Record<string, unknown>;
      const output = typeof state.output === 'string' ? state.output : '';
      toolCountByMessage.set(messageId, (toolCountByMessage.get(messageId) ?? 0) + 1);
      toolRows.push({
        id,
        sessionId,
        turnId: turnByMessage.get(messageId) ?? null,
        callId: s(data.callID) ?? id,
        name: s(data.tool) ?? 'tool',
        status: s(state.status) ?? 'completed',
        startedAt,
        durationMs,
        outputBytes: Buffer.byteLength(output),
      });
    }

    for (const u of usageRows) {
      const firstPart = firstPartByMessage.get(u.id);
      const ttft = firstPart && firstPart > u.startedAt ? firstPart - u.startedAt : null;
      const duration =
        u.completedAt && u.completedAt > u.startedAt ? u.completedAt - u.startedAt : null;
      insUsage.run(
        u.id,
        u.session_id,
        u.turnId,
        u.providerId,
        u.modelId,
        u.agent,
        u.taskType,
        u.status,
        u.startedAt,
        u.completedAt,
        toolCountByMessage.get(u.id) ?? 0,
        u.input,
        u.output,
        u.reasoning,
        u.cacheRead,
        u.cacheWrite,
        firstPart ?? null,
        duration,
        ttft,
      );
    }

    for (const t of toolRows) {
      insTool.run(
        t.id,
        t.sessionId,
        t.turnId,
        t.callId,
        t.name,
        t.status,
        t.startedAt,
        t.durationMs,
        t.outputBytes,
      );
    }
  });
  tx();
  src.close();
  return db;
}

/* ---------- cache theo mtime + size của db/wal/shm ---------- */

interface OpencodeCache {
  fp: string;
  db: Database;
}
let cache: OpencodeCache | null = null;

export function opencodeSourceInfo(): SourceInfo | null {
  const file = opencodeDbPath();
  let st: fs.Stats;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  if (!st.isFile()) return null;

  const stats = statFiles(file);
  return {
    id: OPENCODE_SOURCE_ID,
    kind: 'opencode',
    label: 'OpenCode',
    file,
    sizeBytes: stats.reduce((a, x) => a + x.size, 0),
    mtimeMs: Math.max(...stats.map((x) => x.mtimeMs)),
    isSelf: true,
  };
}

export function openOpencodeDb(): Database {
  const file = opencodeDbPath();
  const fp = fingerprint(file);
  if (cache && cache.fp === fp) return cache.db;
  if (cache) cache.db.close();
  const db = buildOpencodeDb(file);
  cache = { fp, db };
  return db;
}

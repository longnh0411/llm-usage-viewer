import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { contextWindowFor } from './context-window';
import type { DailyRow } from './types-daily';
import type {
  AgentRow,
  ContextMessage,
  ContextPart,
  ContextWindowInfo,
  LiveBucket,
  LiveFeed,
  LiveLatest,
  ModelRow,
  NoToolTokens,
  SessionContext,
  SessionDetail,
  SessionRow,
  ToolRow,
  TurnRow,
  Usage,
} from './types';

/* ---------- helpers ---------- */

const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function likePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => '\\' + c)}%`;
}

/* ---------- danh sách session ---------- */

interface RawUsageRow {
  sid: string;
  reqCount: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface ListSessionsOpts {
  q?: string;
  /** unix ms */
  from?: number;
  includeSub?: boolean;
}

export interface ListSessionsResult {
  sessions: SessionRow[];
  /** Số dòng bị ẩn vì hoàn toàn không có dữ liệu (0 request, 0 tool call, 0 agent) */
  hiddenEmpty: number;
}

export function listSessions(db: Database, opts: ListSessionsOpts = {}): ListSessionsResult {
  const where: string[] = [];
  const params: SQLQueryBindings[] = [];
  if (opts.q) {
    const pat = likePattern(opts.q);
    where.push("(s.title LIKE ? ESCAPE '\\' OR s.directory LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  if (opts.from) {
    where.push('s.time_updated >= ?');
    params.push(opts.from);
  }

  type RawSession = { id: string; title: string; parent_id: string | null; directory: string | null; created: number; updated: number; taskType: string };
  // lấy cả 2 tầng (main + subagent) trong 1 query — subagent được gom vào card cha ở listSessions
  const rows = db
    .prepare(
      `SELECT s.id, s.title, s.parent_id, s.directory,
              s.time_created AS created, s.time_updated AS updated,
              s.task_type AS taskType
       FROM session s
       ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
       ORDER BY s.time_updated DESC
       LIMIT 5000`,
    )
    .all(...params) as RawSession[];

  const usage = new Map(
    (
      db
        .prepare(
          `SELECT session_id AS sid, COUNT(*) AS reqCount,
                  SUM(input_tokens) AS input, SUM(output_tokens) AS output,
                  SUM(reasoning_tokens) AS reasoning,
                  SUM(cache_read_input_tokens) AS cacheRead,
                  SUM(cache_creation_input_tokens) AS cacheWrite
           FROM model_usage GROUP BY session_id`,
        )
        .all() as RawUsageRow[]
    ).map((r) => [r.sid, r]),
  );

  // model từng phiên — sắp theo LẦN DÙNG GẦN NHẤT (models[0] = model mới nhất)
  const models = new Map<string, string[]>();
  {
    const rows = db
      .prepare(
        `SELECT session_id AS sid, model_id AS model, MAX(completed_at) AS lastAt
         FROM model_usage WHERE model_id IS NOT NULL
         GROUP BY session_id, model_id`,
      )
      .all() as { sid: string; model: string; lastAt: number | null }[];
    const bySid = new Map<string, { model: string; lastAt: number }[]>();
    for (const r of rows) {
      const list = bySid.get(r.sid) ?? [];
      list.push({ model: r.model, lastAt: r.lastAt ?? 0 });
      bySid.set(r.sid, list);
    }
    for (const [sid, list] of bySid) {
      models.set(
        sid,
        list
          .sort((a, b) => b.lastAt - a.lastAt || a.model.localeCompare(b.model))
          .map((x) => x.model),
      );
    }
  }

  const tools = new Map(
    (
      db
        .prepare(
          `SELECT session_id AS sid, COUNT(*) AS c
           FROM tool_usage GROUP BY session_id`,
        )
        .all() as { sid: string; c: number }[]
    ).map((r) => [r.sid, r.c]),
  );

  const childCount = new Map(
    (
      db
        .prepare(
          `SELECT parent_id AS pid, COUNT(*) AS c
           FROM session WHERE parent_id IS NOT NULL AND parent_id != id
           GROUP BY parent_id`,
        )
        .all() as { pid: string; c: number }[]
    ).map((r) => [r.pid, r.c]),
  );

  type RawChildUsage = { pid: string; reqCount: number; input: number; output: number; cacheRead: number };
  const childUsage = new Map(
    (
      db
        .prepare(
          `SELECT se.parent_id AS pid, COUNT(mu.id) AS reqCount,
                  SUM(mu.input_tokens) AS input, SUM(mu.output_tokens) AS output,
                  SUM(mu.cache_read_input_tokens) AS cacheRead
           FROM model_usage mu JOIN session se ON se.id = mu.session_id
           WHERE se.parent_id IS NOT NULL AND se.parent_id != se.id
           GROUP BY pid`,
        )
        .all() as RawChildUsage[]
    ).map((r) => [r.pid, r]),
  );

  const toRow = (r: RawSession): SessionRow => {
    const u = usage.get(r.id);
    return {
      id: r.id,
      title: r.title,
      parentId: r.parent_id,
      directory: r.directory,
      created: r.created,
      updated: r.updated,
      taskType: r.taskType,
      reqCount: n(u?.reqCount),
      inputTokens: n(u?.input),
      outputTokens: n(u?.output),
      reasoningTokens: n(u?.reasoning),
      cacheRead: n(u?.cacheRead),
      cacheWrite: n(u?.cacheWrite),
      toolCalls: tools.get(r.id) ?? 0,
      models: models.get(r.id) ?? [],
      agentCount: childCount.get(r.id) ?? 0,
      agentReqCount: childUsage.get(r.id)?.reqCount ?? 0,
      agentFreshIn: Math.max(0, n(childUsage.get(r.id)?.input) - n(childUsage.get(r.id)?.cacheRead)),
      agentOut: n(childUsage.get(r.id)?.output),
      agentCacheRead: n(childUsage.get(r.id)?.cacheRead),
    };
  };

  // ẩn phiên hoàn toàn không có dữ liệu (0 request + 0 tool call + 0 agent)
  const hasData = (s: SessionRow): boolean =>
    s.reqCount > 0 || s.toolCalls > 0 || s.agentReqCount > 0;

  // gom subagent đã lọc rỗng vào card cha
  const childrenByParent = new Map<string, SessionRow[]>();
  let hiddenChildren = 0;
  for (const r of rows) {
    if (!r.parent_id || r.parent_id === r.id) continue;
    const child = toRow(r);
    if (!hasData(child)) {
      hiddenChildren += 1;
      continue;
    }
    const list = childrenByParent.get(r.parent_id) ?? [];
    list.push(child);
    childrenByParent.set(r.parent_id, list);
  }

  const mains = rows
    .filter((r) => !r.parent_id || r.parent_id === r.id)
    .map((r) => {
      const parent = toRow(r);
      return { ...parent, children: childrenByParent.get(parent.id) ?? [] };
    })
    .filter(hasData);
  const hiddenMains = rows.filter((r) => {
    if (r.parent_id && r.parent_id !== r.id) return false;
    return !hasData(toRow(r));
  }).length;

  return { sessions: mains, hiddenEmpty: hiddenMains + hiddenChildren };
}

/* ---------- token theo ngày ---------- */

export type TimelineWindow = 'today' | '7d' | '30d' | '90d' | 'all';

export interface TimelineOpts {
  mode: 'hour' | 'day';
  count: number;
  /** mode 'hour': chỉ lấy từ 00:00 hôm nay (không lăn ngược 24h) */
  todayOnly?: boolean;
  /** IANA timezone (mặc định Việt Nam) */
  tz?: string;
}

const dateKeyFmt = new Map<string, Intl.DateTimeFormat>();

function dateKey(ts: number | null, tz: string): string | null {
  if (!ts) return null;
  let fmt = dateKeyFmt.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    dateKeyFmt.set(tz, fmt);
  }
  return fmt.format(new Date(ts));
}

const hourKeyFmt = new Map<string, Intl.DateTimeFormat>();

function hourKey(ts: number, tz: string): string {
  // Cache formatter theo tz — tạo Intl.DateTimeFormat mới cho mỗi dòng là
  // phần tốn nhất của chế độ 'hour' (vài nghìn dòng → vài chục ms).
  let fmt = hourKeyFmt.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hour12: false });
    hourKeyFmt.set(tz, fmt);
  }
  return fmt.format(new Date(ts)).padStart(2, '0');
}

function isoOf(d: Date, tz: string): string {
  const key = dateKey(d.getTime(), tz);
  return key ?? d.toISOString().slice(0, 10);
}

function tzOffsetMs(tz: string, utcMiddayToday: number): number {
  // lệch múi giờ (ms) — format giờ-wall rồi chênh so với UTC
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(utcMiddayToday));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
    const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
    return asUtc - utcMiddayToday;
  } catch {
    return 7 * 3_600_000;
  }
}

/** Gộp model_usage thành timeline: mode 'hour' (cột theo giờ) hoặc 'day' (n ngày quá khứ; count<0 = toàn bộ). */
export function usageTimeline(db: Database, opts: TimelineOpts): DailyRow[] {
  const tz = opts.tz && opts.tz.trim() ? opts.tz.trim() : 'Asia/Ho_Chi_Minh';
  const now = Date.now();

  const newBucket = (k: string): DailyRow => ({ date: k, freshIn: 0, cacheRead: 0, output: 0, reasoning: 0, reqCount: 0, agentFreshIn: 0, toolCalls: 0 });
  const todayKey = dateKey(now, tz) ?? new Date().toISOString().slice(0, 10);
  // nửa đêm local (VN = UTC+7 → midnight local = midnight-UTC TRỪ offset)
  const midnightLocal = Date.parse(`${todayKey}T00:00:00Z`) - tzOffsetMs(tz, Date.parse(`${todayKey}T00:00:00Z`));
  let fromTs: number;
  let keys: string[];

  if (opts.mode === 'hour') {
    if (opts.todayOnly) {
      // 'Hôm nay': các cột giờ từ 00:00 hôm nay tới giờ hiện tại
      fromTs = midnightLocal;
      const count = Math.max(1, Math.floor((now - midnightLocal) / 3_600_000) + 1);
      keys = Array.from({ length: count }, (_, i) => {
        const t = fromTs + i * 3_600_000;
        return `${dateKey(t, tz)} ${hourKey(t, tz)}:00`;
      });
    } else {
      // lăn N giờ kể từ giờ hiện tại
      const nowHour = Math.floor(now / 3_600_000) * 3_600_000;
      const count = Math.min(240, Math.max(1, opts.count));
      fromTs = nowHour - (count - 1) * 3_600_000;
      keys = Array.from({ length: count }, (_, i) => {
        const t = fromTs + i * 3_600_000;
        return `${dateKey(t, tz)} ${hourKey(t, tz)}:00`;
      });
    }
  } else {
    let count: number;
    if (opts.count < 0) {
      // 'all': tính từ ngày request đầu tiên trong nguồn (capped 400 ngày cho chart khả thi)
      const minTs = (db.prepare('SELECT MIN(started_at) m FROM model_usage WHERE started_at IS NOT NULL').get() as { m: number | null }).m ?? now;
      const minKey = dateKey(minTs, tz) ?? todayKey;
      const diffDays = Math.round((midnightLocal - (Date.parse(`${minKey}T00:00:00Z`) - tzOffsetMs(tz, Date.parse(`${minKey}T00:00:00Z`)))) / 86_400_000);
      count = Math.min(400, Math.max(1, diffDays + 1));
    } else {
      count = Math.min(400, Math.max(1, opts.count));
    }
    fromTs = midnightLocal - (count - 1) * 86_400_000;
    // đi LÙI từ hôm nay: keys[0] ngày cũ nhất … keys[last] hôm nay
    keys = Array.from({ length: count }, (_, i) => isoOf(new Date(midnightLocal - (count - 1 - i) * 86_400_000), tz));
  }

  type RawDay = {
    startedAt: number;
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
    toolCalls: number;
    taskType: string;
  };
  const rows = db
    .prepare(
      `SELECT started_at AS startedAt, input_tokens AS input, output_tokens AS output,
              reasoning_tokens AS reasoning, cache_read_input_tokens AS cacheRead,
              cache_creation_input_tokens AS cacheWrite, task_type AS taskType,
              tool_call_count AS toolCalls
       FROM model_usage
       WHERE started_at >= ? AND started_at IS NOT NULL
       ORDER BY started_at`,
    )
    .all(fromTs) as RawDay[];

  const buckets = new Map<string, DailyRow>();
  for (const k of keys) buckets.set(k, newBucket(k));

  for (const r of rows) {
    const key =
      opts.mode === 'hour'
        ? `${dateKey(r.startedAt, tz)} ${hourKey(r.startedAt, tz)}:00`
        : (dateKey(r.startedAt, tz) ?? '');
    const b = buckets.get(key);
    if (!b) continue;
    const cacheRead = n(r.cacheRead);
    const fresh = Math.max(0, n(r.input) - cacheRead);
    if (r.taskType === 'subagent_child') {
      b.agentFreshIn += fresh;
    } else {
      b.freshIn += fresh;
    }
    b.cacheRead += cacheRead;
    b.output += n(r.output);
    b.reasoning += n(r.reasoning);
    b.reqCount += 1;
    b.toolCalls += n(r.toolCalls);
  }
  return [...buckets.values()];
}

/* ---------- chi tiết 1 session ---------- */

const emptyUsage = (): Usage => ({
  reqCount: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cacheRead: 0,
  cacheWrite: 0,
  toolCalls: 0,
});

function usageOf(db: Database, sessionId: string): Usage {
  const r = db
    .prepare(
      `SELECT COUNT(*) AS reqCount, SUM(input_tokens) AS input, SUM(output_tokens) AS output,
              SUM(reasoning_tokens) AS reasoning, SUM(cache_read_input_tokens) AS cacheRead,
              SUM(cache_creation_input_tokens) AS cacheWrite, SUM(tool_call_count) AS toolCalls
       FROM model_usage WHERE session_id = ?`,
    )
    .get(sessionId) as Record<string, unknown>;
  const u = emptyUsage();
  u.reqCount = n(r.reqCount);
  u.inputTokens = n(r.input);
  u.outputTokens = n(r.output);
  u.reasoningTokens = n(r.reasoning);
  u.cacheRead = n(r.cacheRead);
  u.cacheWrite = n(r.cacheWrite);
  u.toolCalls = n(r.toolCalls);
  return u;
}

export function sessionNotFound(): Error {
  return new Error('Session không tồn tại trong nguồn dữ liệu này');
}

export function getSessionDetail(db: Database, id: string): SessionDetail {
  const row = db
    .prepare(
      `SELECT id, title, directory, task_type AS taskType, time_created AS created,
              time_updated AS updated, time_archived AS archived, parent_id
       FROM session WHERE id = ?`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!row) throw sessionNotFound();

  const totals = usageOf(db, id);

  // model gộp theo từng model_id (+provider) — mỗi request đều ghi model đã dùng
  type RawModel = {
    modelId: string;
    providerId: string | null;
    reqCount: number;
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
  };
  const models = (
    db
      .prepare(
        `SELECT model_id AS modelId, provider_id AS providerId, COUNT(*) AS reqCount,
                SUM(input_tokens) AS input, SUM(output_tokens) AS output,
                SUM(reasoning_tokens) AS reasoning,
                SUM(cache_read_input_tokens) AS cacheRead,
                SUM(cache_creation_input_tokens) AS cacheWrite
         FROM model_usage WHERE session_id = ? AND model_id IS NOT NULL
         GROUP BY model_id, provider_id`,
      )
      .all(id) as RawModel[]
  )
    .map<ModelRow>((m) => ({
      modelId: m.modelId,
      providerId: m.providerId,
      reqCount: n(m.reqCount),
      freshIn: Math.max(0, n(m.input) - n(m.cacheRead)),
      cacheRead: n(m.cacheRead),
      output: n(m.output),
      reasoning: n(m.reasoning),
      cacheWrite: n(m.cacheWrite),
    }))
    .sort((a, b) => b.freshIn - a.freshIn || b.reqCount - a.reqCount);

  // turns — nguồn chân lý là model_usage theo turn_id
  type RawTurn = {
    turnId: string;
    reqCount: number;
    startedAt: number | null;
    completedAt: number | null;
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
    cacheWrite: number;
    toolCalls: number;
  };
  const turns = (
    db
      .prepare(
        `SELECT turn_id AS turnId, COUNT(*) AS reqCount,
                MIN(started_at) AS startedAt, MAX(completed_at) AS completedAt,
                SUM(input_tokens) AS input, SUM(output_tokens) AS output,
                SUM(reasoning_tokens) AS reasoning,
                SUM(cache_read_input_tokens) AS cacheRead,
                SUM(cache_creation_input_tokens) AS cacheWrite,
                SUM(tool_call_count) AS toolCalls
         FROM model_usage
         WHERE session_id = ? AND turn_id IS NOT NULL
         GROUP BY turn_id
         ORDER BY MIN(started_at)`,
      )
      .all(id) as RawTurn[]
  ).map<TurnRow>((t) => ({
    turnId: t.turnId,
    startedAt: t.startedAt,
    completedAt: t.completedAt,
    reqCount: n(t.reqCount),
    inputTokens: n(t.input),
    outputTokens: n(t.output),
    reasoningTokens: n(t.reasoning),
    cacheRead: n(t.cacheRead),
    cacheWrite: n(t.cacheWrite),
    toolCalls: n(t.toolCalls),
  }));

  // tool theo (turn, tool) — token sẽ phân bổ từ turn
  type RawTool = {
    turnId: string | null;
    name: string;
    calls: number;
    durMs: number;
    outBytes: number;
    errs: number;
  };
  const toolRows = db
    .prepare(
      `SELECT turn_id AS turnId, tool_name AS name, COUNT(*) AS calls,
              SUM(duration_ms) AS durMs, SUM(output_bytes) AS outBytes,
              SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS errs
       FROM tool_usage
       WHERE session_id = ?
       GROUP BY turn_id, tool_name`,
    )
    .all(id) as RawTool[];

  const turnFresh = new Map<string, { fresh: number; cacheRead: number; output: number; reasoning: number }>();
  for (const t of turns) {
    turnFresh.set(t.turnId, {
      fresh: Math.max(0, t.inputTokens - t.cacheRead),
      cacheRead: t.cacheRead,
      output: t.outputTokens,
      reasoning: t.reasoningTokens,
    });
  }
  const byTurn = new Map<string, typeof toolRows>();
  for (const tr of toolRows) {
    const key = tr.turnId ?? '__none__';
    const list = byTurn.get(key) ?? [];
    list.push(tr);
    byTurn.set(key, list);
  }

  const toolMap = new Map<string, ToolRow>();
  const noTool: NoToolTokens = { freshIn: 0, cacheRead: 0, output: 0, reasoning: 0 };
  const addNoTool = (d: { fresh: number; cacheRead: number; output: number; reasoning: number }) => {
    noTool.freshIn += d.fresh;
    noTool.cacheRead += d.cacheRead;
    noTool.output += d.output;
    noTool.reasoning += d.reasoning;
  };
  const budgetWithTools = { fresh: 0, cacheRead: 0, output: 0, reasoning: 0 };

  for (const turnId of new Set([...turnFresh.keys(), ...byTurn.keys()])) {
    const toolsInTurn = byTurn.get(turnId) ?? [];
    const budget = turnFresh.get(turnId) ?? { fresh: 0, cacheRead: 0, output: 0, reasoning: 0 };
    if (turnId === '__none__' || toolsInTurn.length === 0) {
      addNoTool(budget);
      continue;
    }
    budgetWithTools.fresh += budget.fresh;
    budgetWithTools.cacheRead += budget.cacheRead;
    budgetWithTools.output += budget.output;
    budgetWithTools.reasoning += budget.reasoning;
    const cnt = Math.max(1, toolsInTurn.reduce((a, t) => a + n(t.calls), 0));
    const share = (v: number, calls: number) => (v * calls) / cnt;
    for (const tr of toolsInTurn) {
      const calls = Math.max(1, n(tr.calls));
      const cur: ToolRow = toolMap.get(tr.name) ?? {
        name: tr.name,
        calls: 0,
        errors: 0,
        durMs: 0,
        outBytes: 0,
        freshIn: 0,
        cacheRead: 0,
        output: 0,
        reasoning: 0,
      };
      cur.calls += n(tr.calls);
      cur.errors += n(tr.errs);
      cur.durMs += n(tr.durMs);
      cur.outBytes += n(tr.outBytes);
      cur.freshIn += Math.round(share(budget.fresh, calls));
      cur.cacheRead += Math.round(share(budget.cacheRead, calls));
      cur.output += Math.round(share(budget.output, calls));
      cur.reasoning += Math.round(share(budget.reasoning, calls));
      toolMap.set(tr.name, cur);
    }
  }
  // Hiệu chỉnh tỉnh: chênh lệch làm tròn được sửa lại cho từng category, dồn vào tool có token lớn nhất
  const biggest = [...toolMap.values()].sort((a, b) => b.freshIn - a.freshIn)[0];
  if (biggest) {
    const alloc = { fresh: 0, cacheRead: 0, output: 0, reasoning: 0 };
    for (const t of toolMap.values()) {
      alloc.fresh += t.freshIn;
      alloc.cacheRead += t.cacheRead;
      alloc.output += t.output;
      alloc.reasoning += t.reasoning;
    }
    biggest.freshIn = Math.max(0, biggest.freshIn + budgetWithTools.fresh - alloc.fresh);
    biggest.cacheRead = Math.max(0, biggest.cacheRead + budgetWithTools.cacheRead - alloc.cacheRead);
    biggest.output = Math.max(0, biggest.output + budgetWithTools.output - alloc.output);
    biggest.reasoning = Math.max(0, biggest.reasoning + budgetWithTools.reasoning - alloc.reasoning);
  }

  const tools = [...toolMap.values()].sort((a, b) => b.freshIn - a.freshIn);

  // agent (phiên con) — mỗi task chạy bằng Agent tool là 1 session có parent_id
  type RawAgent = {
    id: string;
    title: string;
    created: number;
    updated: number;
    reqCount: number | null;
    input: number | null;
    output: number | null;
    reasoning: number | null;
    cacheRead: number | null;
    cacheWrite: number | null;
    toolCalls: number | null;
    agentName: string | null;
  };
  const agents = (
    db
      .prepare(
        `SELECT c.id, c.title, c.time_created AS created, c.time_updated AS updated,
                COUNT(mu.id) AS reqCount,
                SUM(mu.input_tokens) AS input, SUM(mu.output_tokens) AS output,
                SUM(mu.reasoning_tokens) AS reasoning,
                SUM(mu.cache_read_input_tokens) AS cacheRead,
                SUM(mu.cache_creation_input_tokens) AS cacheWrite,
                SUM(mu.tool_call_count) AS toolCalls,
                (SELECT MAX(agent) FROM model_usage m2 WHERE m2.session_id = c.id) AS agentName
         FROM session c
         LEFT JOIN model_usage mu ON mu.session_id = c.id
         WHERE c.parent_id = ? AND c.parent_id != c.id
         GROUP BY c.id
         ORDER BY c.time_updated DESC`,
      )
      .all(id) as RawAgent[]
  ).map<AgentRow>((a) => ({
    id: a.id,
    title: a.title,
    agentName: a.agentName,
    created: a.created,
    updated: a.updated,
    reqCount: n(a.reqCount),
    inputTokens: n(a.input),
    outputTokens: n(a.output),
    reasoningTokens: n(a.reasoning),
    cacheRead: n(a.cacheRead),
    cacheWrite: n(a.cacheWrite),
    toolCalls: n(a.toolCalls),
  }));

  // agent không chạy model/tool nào cũng là session rỗng — ẩn khỏi bảng task
  const activeAgents = agents.filter((a) => a.reqCount > 0 || a.toolCalls > 0);

  const agentsTotals = activeAgents.reduce<Usage>((acc, a) => {
    acc.reqCount += a.reqCount;
    acc.inputTokens += a.inputTokens;
    acc.outputTokens += a.outputTokens;
    acc.reasoningTokens += a.reasoningTokens;
    acc.cacheRead += a.cacheRead;
    acc.cacheWrite += a.cacheWrite;
    acc.toolCalls += a.toolCalls;
    return acc;
  }, emptyUsage());

  return {
    id: row.id as string,
    title: row.title as string,
    directory: s(row.directory),
    taskType: s(row.taskType) ?? 'interactive',
    created: n(row.created),
    updated: n(row.updated),
    archived: row.archived != null,
    totals,
    models,
    turns,
    tools,
    noTool,
    agents: activeAgents,
    agentsTotals,
  };
}

/* ---------- feed realtime (chỉ nguồn live — model_usage có cột ms) ---------- */

const notAvailable = (reason: string): LiveFeed => ({
  live: false,
  reason,
  running: false,
  totals: emptyUsage(),
  buckets: [],
  latest: null,
});

/** Cột timestamp miligiây của live DB (first_token_at/duration_ms) — claude adapter không có. */
function hasLiveColumns(db: Database): boolean {
  try {
    db.prepare('SELECT first_token_at, completed_at, duration_ms FROM model_usage LIMIT 0').all();
    return true;
  } catch {
    return false;
  }
}

/** Nạp feed realtime của 1 phiên: tổng token + buckets token/s 60 giây cũ → mới + request mới nhất. */
export function getLiveFeed(db: Database, id: string, windowSec = 60): LiveFeed {
  if (!hasLiveColumns(db)) {
    return notAvailable('Nguồn này không ghi được real-time (chỉ có DB live của máy này)');
  }

  // tổng token của phiên (include cả cancelled/error khi có token — cùng kỳ vọng getSessionDetail)
  const totals = usageOf(db, id);

  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const buckets: LiveBucket[] = Array.from({ length: windowSec }, (_, i) => ({
    sec: nowSec - windowSec + 1 + i,
    fresh: 0,
    gen: 0,
    req: 0,
  }));
  const bySec = new Map(buckets.map((b) => [b.sec, b]));

  type RawBucket = { sec: number; fresh: number | null; gen: number | null; req: number };
  for (const r of db
    .prepare(
      `SELECT CAST(completed_at/1000 AS INTEGER) AS sec,
              SUM(input_tokens - cache_read_input_tokens) AS fresh,
              SUM(output_tokens + reasoning_tokens) AS gen,
              COUNT(*) AS req
       FROM model_usage
       WHERE session_id = ? AND status = 'completed'
         AND completed_at IS NOT NULL AND completed_at >= ?
       GROUP BY sec`,
    )
    .all(id, (nowSec - windowSec) * 1000) as RawBucket[]) {
    const b = bySec.get(r.sec);
    if (b) {
      b.fresh = n(r.fresh);
      b.gen = n(r.gen);
      b.req = n(r.req);
    }
  }

  const last = db
    .prepare(
      `SELECT model_id, completed_at, duration_ms, time_to_first_token_ms,
              output_tokens, reasoning_tokens
       FROM model_usage
       WHERE session_id = ? AND completed_at IS NOT NULL
       ORDER BY completed_at DESC LIMIT 1`,
    )
    .get(id) as Record<string, unknown> | undefined;

  let latest: LiveLatest | null = null;
  if (last) {
    const dur = n(last.duration_ms);
    const gen = n(last.output_tokens) + n(last.reasoning_tokens);
    latest = {
      modelId: s(last.model_id),
      completedAt: n(last.completed_at),
      durationMs: dur > 0 ? dur : null,
      ttftMs: n(last.time_to_first_token_ms) > 0 ? n(last.time_to_first_token_ms) : null,
      genTokS: dur > 0 ? Math.round((gen * 1000) / dur) : null,
      outTokens: gen,
    };
  }

  // "đang chạy": có request được ghi started_at (kể cả chưa hoàn tất) mới hơn completed_at cuối
  let running = false;
  try {
    const m = db
      .prepare('SELECT MAX(started_at) AS ms, MAX(completed_at) AS mc FROM model_usage WHERE session_id = ?')
      .get(id) as Record<string, unknown>;
    running = n(m.ms) > n(m.mc) && n(m.ms) > 0;
  } catch {
    running = false;
  }

  return { live: true, running, totals, buckets, latest };
}

/* ---------- context (transcript) của phiên — đọc message + part (chỉ live) ---------- */

function hasTables(db: Database, tables: string[]): boolean {
  const names = new Set(
    (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]
    ).map((r) => r.name),
  );
  return tables.every((t) => names.has(t));
}

const CLIP = 240;

/** N transcript của phiên: user prompt → assistant (text/reasoning gập/tool) — chỉ DB live có bảng message/part. */
export function getSessionContext(
  db: Database,
  id: string,
  limit = 40,
  beforeSeq?: number,
): SessionContext {
  if (!hasTables(db, ['message', 'part'])) {
    return {
      available: false,
      reason: 'Database này không có bảng chat (message/part) — chỉ DB sống của ZCode có.',
      moreOlder: false,
      oldestSeq: null,
      messages: [],
    };
  }

  const maxLoad = Math.min(200, Math.max(10, limit));
  const params: SQLQueryBindings[] = [id];
  let olderWhere = '';
  if (beforeSeq !== undefined && beforeSeq !== null) {
    olderWhere = ' AND sequence < ?';
    params.push(beforeSeq);
  }
  params.push(maxLoad);

  // lấy TỚI maxLoad message MỚI XUỐNG CUỐI (order desc), rồi lật lại chronologically
  const rawMessages = (
    db
      .prepare(
        `SELECT sequence AS seq, id, data FROM message
         WHERE session_id = ?${olderWhere}
         ORDER BY sequence DESC LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[]
  ).reverse();

  if (rawMessages.length === 0) {
    return { available: true, moreOlder: false, oldestSeq: null, messages: [] };
  }
  const ids = rawMessages.map((m) => m.id as string);
  const named = ids.map(() => '?').join(',');
  const partRows = (
    db
      .prepare(
        `SELECT message_id AS mid, sequence, data FROM part
         WHERE session_id = ? AND message_id IN (${named})
         ORDER BY sequence`,
      )
      .all(id, ...ids) as Record<string, unknown>[]
  ).map((p) => ({ mid: p.mid as string, data: p.data as string }));

  const partsBy = new Map<string, Record<string, unknown>[]>();
  for (const p of partRows) {
    try {
      const parsed = JSON.parse(p.data) as Record<string, unknown>;
      const list = partsBy.get(p.mid) ?? [];
      list.push(parsed);
      partsBy.set(p.mid, list);
    } catch {
      // part JSON dở dang — bỏ qua phần tử này
    }
  }

  const messages: ContextMessage[] = [];
  for (const m of rawMessages) {
    let data: Record<string, unknown> | null = null;
    try {
      data = JSON.parse(m.data as string) as Record<string, unknown>;
    } catch {
      data = null;
    }
    const role = data?.role === 'user' ? 'user' : 'assistant';
    const sem = (data?.semantics ?? {}) as Record<string, unknown>;

    // assistant trống là timeline event hệ thống (đổi model, compact…) — không phải nội dung chat
    if (role === 'assistant' && sem.kind === 'timeline_event') continue;

    const time = (data?.time ?? {}) as Record<string, unknown>;
    const parts: ContextPart[] = [];
    for (const pd of partsBy.get(m.id as string) ?? []) {
      const d = pd as Record<string, unknown>;
      const type = d.type;
      if (type === 'text' && typeof d.text === 'string' && d.text.trim()) {
        parts.push({ kind: 'text', text: d.text });
      } else if (type === 'reasoning' && typeof d.text === 'string' && d.text.trim()) {
        parts.push({ kind: 'reasoning', text: d.text });
      } else if (type === 'tool') {
        const st = (d.state ?? {}) as Record<string, unknown>;
        let preview: string | undefined;
        if (typeof st.output === 'string' && st.output.trim()) {
          preview = st.output.length > CLIP ? st.output.slice(0, CLIP) + '…' : st.output;
        }
        parts.push({
          kind: 'tool',
          toolName: ((d.tool as string) ?? (st.title as string) ?? 'tool').replace(/^(zcode-)/, ''),
          status: String(st.status ?? ''),
          output: preview,
        });
      } else if (type === 'file') {
        parts.push({ kind: 'system', text: '📎 tool result kèm ảnh / file' });
      } else if (type === 'compaction') {
        parts.push({ kind: 'system', text: '↻ compact context' });
      }
    }
    // step-finish mang context-size của request
    let contextTokens: number | undefined;
    for (const pd of partsBy.get(m.id as string) ?? []) {
      const d = pd as Record<string, unknown>;
      if (d.type === 'step-finish') {
        const tk = (d.tokens ?? {}) as Record<string, unknown>;
        if (typeof tk.total === 'number' && tk.total > 0) contextTokens = tk.total;
      }
    }

    messages.push({
      id: m.id as string,
      role,
      time: n(time.created) || null,
      model: s(data?.modelId ?? null),
      contextTokens,
      seq: n(m.seq),
      parts,
    });
  }

  const oldest = rawMessages[0]?.seq;

  return {
    available: true,
    // chỉ được "moreOlder" nếu tầng message còn nhiều hơn maxLoad phía trước
    moreOlder: rawMessages.length >= maxLoad,
    oldestSeq: typeof oldest === 'number' ? oldest : null,
    messages,
  };
}

/** Context window của phiên: input_tokens request hoàn tất MỚI NHẤT / limit theo model catalog ZCode. */
export function getSessionContextWindow(
  db: Database,
  id: string,
): ContextWindowInfo | null {
  try {
    const last = db
      .prepare(
        `SELECT input_tokens AS used, model_id AS modelId
         FROM model_usage
         WHERE session_id = ? AND input_tokens IS NOT NULL
           AND completed_at IS NOT NULL
         ORDER BY completed_at DESC LIMIT 1`,
      )
      .get(id) as Record<string, unknown> | undefined;
    if (!last) return null;
    const used = n(last.used);
    if (used <= 0) return null;
    const modelId = s(last.modelId);
    const limit = contextWindowFor(modelId);
    return {
      used,
      limit,
      pct: Math.round((used / limit) * 100),
      modelId,
    };
  } catch {
    return null;
  }
}

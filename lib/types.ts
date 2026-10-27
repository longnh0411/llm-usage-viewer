export interface Usage {
  reqCount: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  toolCalls: number;
}

export interface SessionRow {
  id: string;
  title: string;
  /** <sub> khi là phiên subagent (task) */
  parentId?: string | null;
  directory: string | null;
  created: number;
  updated: number;
  taskType: string;
  reqCount: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  toolCalls: number;
  /** Tên model đã dùng trong phiên (distinct) */
  models: string[];
  agentCount: number;
  agentReqCount: number;
  agentFreshIn: number;
  agentOut: number;
  agentCacheRead: number;
  /** Các task/subagent trong phiên (card cha hiển thị inline) */
  children?: SessionRow[];
}

export interface TurnRow {
  turnId: string;
  startedAt: number | null;
  completedAt: number | null;
  reqCount: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  toolCalls: number;
}

export interface ModelRow {
  modelId: string;
  providerId: string | null;
  reqCount: number;
  freshIn: number;
  cacheRead: number;
  output: number;
  reasoning: number;
  cacheWrite: number;
}

export interface ToolRow {  name: string;
  calls: number;
  errors: number;
  durMs: number;
  outBytes: number;
  /// token phân bổ xấp xỉ (chia đều các tool trong cùng turn)
  freshIn: number;
  cacheRead: number;
  output: number;
  reasoning: number;
}

export interface AgentRow {
  id: string;
  title: string;
  agentName: string | null;
  created: number;
  updated: number;
  reqCount: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cacheRead: number;
  cacheWrite: number;
  toolCalls: number;
}

export interface NoToolTokens {
  freshIn: number;
  cacheRead: number;
  output: number;
  reasoning: number;
}

export interface SessionDetail {
  id: string;
  title: string;
  directory: string | null;
  taskType: string;
  created: number;
  updated: number;
  archived: boolean;
  totals: Usage;
  /** Token gộp theo từng model đã dùng trong phiên */
  models: ModelRow[];
  turns: TurnRow[];
  /** Danh sách tool đã gộp + token phân bổ xấp xỉ theo turn */
  tools: ToolRow[];
  noTool: NoToolTokens;
  agents: AgentRow[];
  agentsTotals: Usage;
}

/* ---------- feed realtime (chỉ nguồn live) ---------- */

/** 1 ô 1 giây cho chart token/s 60 giây gần nhất */
export interface LiveBucket {
  /** giây epoch (second, floor của ms) */
  sec: number;
  /** input mới (input − cache_read) hoàn tất trong giây đó */
  fresh: number;
  /** output + reasoning hoàn tất trong giây đó */
  gen: number;
  req: number;
}

export interface LiveLatest {
  modelId: string | null;
  completedAt: number;
  durationMs: number | null;
  ttftMs: number | null;
  /** (output + reasoning) * 1000 / max(duration_ms, 1) — tốc độ sinh thật của request */
  genTokS: number | null;
  outTokens: number;
}

export interface LiveFeed {
  live: boolean;
  reason?: string;
  /** có request đang chạy (started_at mới hơn completed_at cuối) */
  running: boolean;
  totals: Usage;
  /** windowSec ô 1 giây, cũ → mới, ô trống = 0 */
  buckets: LiveBucket[];
  latest: LiveLatest | null;
}

/* ---------- context (transcript) của phiên — chỉ nguồn live ---------- */

export type ContextPart =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'tool'; toolName: string; status: string; output?: string }
  | { kind: 'system'; text: string };

export interface ContextMessage {
  id: string;
  role: 'user' | 'assistant';
  time: number | null;
  model?: string | null;
  /** context size của step (từ part 'step-finish'.tokens.total) */
  contextTokens?: number;
  seq: number;
  parts: ContextPart[];
}

export interface SessionContext {
  available: boolean;
  reason?: string;
  /** còn message cũ hơn phía trước */
  moreOlder: boolean;
  /** sequence của message cũ nhất đã trả — dùng làm cursor load-more */
  oldestSeq: number | null;
  messages: ContextMessage[];
  /** mức dùng context window của phiên (input request mới nhất / limit theo model) */
  window?: ContextWindowInfo | null;
}

/** context dùng hiện tại của phiên so với context window (ước lượng limit theo model) */
export interface ContextWindowInfo {
  /** input_tokens của request hoàn tất MỚI NHẤT = context đang gửi đi */
  used: number;
  limit: number;
  /** 0-100+ vốn làm tròn; >100 nghĩa là input vượt limit map */
  pct: number;
  modelId: string | null;
}

export interface SourceInfoDto {
  id: string;
  kind: 'live' | 'snapshot' | 'claude';
  label: string;
  sizeBytes: number;
  mtimeMs: number;
  isSelf: boolean;
}

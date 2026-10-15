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

export interface SourceInfoDto {
  id: string;
  kind: 'live' | 'snapshot' | 'claude';
  label: string;
  sizeBytes: number;
  mtimeMs: number;
  isSelf: boolean;
}

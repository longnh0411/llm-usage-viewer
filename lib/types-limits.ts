/** Kiểu dùng chung cho Limit usage (client-safe — không import module server). */

export type LimitPeriod = '5h' | 'day' | 'week' | 'month';

export interface UsageLimit {
  id: string;
  /** Tên hiển thị, vd: Ollama, Claude Code, Hyper Champ */
  provider: string;
  /** Chuỗi con khớp provider_id / model_id (không phân biệt hoa thường) */
  pattern: string;
  period: LimitPeriod;
  /** Ngân sách token trong kỳ */
  limitTokens: number;
}

export interface UsageLimitStatus extends UsageLimit {
  usedTokens: number;
  /** % đã dùng, làm tròn 1 chữ số */
  pct: number;
}

/** Trạng thái cho UI mới: đã dùng + còn lại trong kỳ. */
export interface UsageLimitBudget extends UsageLimitStatus {
  /** max(0, limit − used) */
  remainingTokens: number;
}

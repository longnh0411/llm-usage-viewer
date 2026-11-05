/** Kiểu dùng chung cho hạn mức model free của OpenCode (client-safe — không import module server). */

export interface OpencodeFreeModelQuota {
  /** modelID trong OpenCode (vd deepseek-v4.1-flash-free) */
  id: string;
  /** Tên hiển thị từ models.json (fallback = id) */
  name: string;
  /** Số request assistant trong ngày UTC hiện tại */
  requests: number;
  inputTokens: number;
  outputTokens: number;
  /** Hạn mức/ngày ước tính (mặc định 200, env OPENCODE_FREE_DAILY_LIMIT) */
  dailyLimit: number;
  /** % đã dùng 0–100 (có thể >100 nếu vượt cap ước tính) */
  pctUsed: number;
}

export interface OpencodeFreeQuotaSnapshot {
  configured: boolean;
  /** Ngày UTC đang đếm, dạng YYYY-MM-DD */
  date?: string;
  /** ms epoch của 00:00 UTC kế tiếp (mốc reset) */
  resetsAtMs?: number;
  dailyLimit?: number;
  /** Các model free có request trong ngày (giảm dần theo requests) */
  models?: OpencodeFreeModelQuota[];
  /** Tổng request của tất cả model free trong ngày */
  totalRequests?: number;
  /** Số model free đang có trong catalog */
  freeModelCount?: number;
  fetchedAt?: number;
  error?: string;
}

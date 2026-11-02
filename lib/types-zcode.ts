/** Kiểu dùng chung cho hạn mức ZCode (Z.ai coding plan) — client-safe. */

/** 1 cửa sổ hạn mức trong `data.limits[]` của /api/monitor/usage/quota/limit. */
export interface ZcodeQuotaLimit {
  /** nhãn tiếng Việt: unit 3/number 5 = "5 giờ", unit 6 = "tuần" */
  title: string;
  used: number;
  limit: number;
  remaining: number;
  pct: number;
  resetsAtMs?: number;
}

export interface ZcodeQuotaSnapshot {
  configured: boolean;
  /** JSON thô trả về từ /api/monitor/usage/quota/limit */
  raw?: unknown;
  /** % đã dùng tệ nhất các cửa sổ (cho donut, 0–100) */
  pctUsed?: number;
  /** các cửa sổ hạn mức (5 giờ / tuần) */
  limits?: ZcodeQuotaLimit[];
  /** gói plan, ví dụ "lite" */
  level?: string;
  modelId?: string | null;
  fetchedAt?: number;
  error?: string;
}

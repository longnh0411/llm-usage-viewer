/** Kiểu dùng chung cho hạn mức Charm Hyper (client-safe — không import module server). */

export interface CharmQuotaSnapshot {
  configured: boolean;
  /** Hypercredit còn lại (từ /v1/credits) */
  balance?: number;
  /** Hạn mức tuần (env CHARM_WEEKLY_CREDITS, mặc định theo gói Classic = 250) */
  weeklyAllowance?: number;
  /** % đã dùng của hạn mức tuần (0–100, có thể âm nếu balance > allowance → clamp 0) */
  pctUsed?: number;
  /** ms epoch của lần refill tuần kế (Chủ nhật 00:00 UTC) */
  resetsAtMs?: number;
  /** Giá trị USD của balance (1 Hypercredit = $0.05) */
  usdRemaining?: number;
  fetchedAt?: number;
  error?: string;
}

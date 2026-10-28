/** Kiểu dùng chung cho hạn mức Command Code (client-safe — không import module server). */

export interface CommandCodeWindow {
  /** Credit đã dùng trong cửa sổ */
  used: number;
  /** Hạn mức (cap) của cửa sổ — cùng đơn vị credit */
  cap: number;
  /** % đã dùng 0–100 */
  pctUsed: number;
  /** ms epoch của lần reset; thiếu khi không có cửa sổ active (API trả 0/null) */
  resetsAtMs?: number;
  exceeded?: boolean | null;
}

export interface CommandCodeQuotaSnapshot {
  configured: boolean;
  /** Credit còn lại: tháng + mua thêm + tặng */
  credits?: {
    monthlyRemaining: number;
    purchasedRemaining: number;
    freeRemaining: number;
    totalRemaining: number;
    belowThreshold?: boolean;
  };
  /** Cửa sổ 5 giờ (rolling) */
  fiveHour?: CommandCodeWindow;
  /** Cửa sổ tuần (rolling 7 ngày) */
  weekly?: CommandCodeWindow;
  /** Hạn mức tháng (kỳ billing): used/allowance credit + mốc reset */
  monthly?: {
    used: number;
    allowance: number;
    pctUsed: number;
    /** ms epoch của currentPeriodEnd */
    resetsAtMs?: number;
    planId?: string;
  };
  /** false = không áp cửa sổ (gói unlimited) */
  limited?: boolean;
  fetchedAt?: number;
  error?: string;
}

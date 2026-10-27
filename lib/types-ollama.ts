/** Kiểu dùng chung cho hạn mức Ollama Cloud (client-safe — không import module server). */

export interface OllamaModelUse {
  name: string;
  requestCount: number;
}

export interface OllamaWindowUse {
  /** % token/quota đã dùng (0–100) */
  usedPct: number;
  /** Mốc reset ISO (UTC) nếu API trả về — thiếu thì client tự tính (5h/tuần mốc UTC) */
  resetsAt?: string;
  models: OllamaModelUse[];
}

export type OllamaQuotaSnapshot = {
  configured: boolean;
  /** Gói credits mới (USD) hay gói legacy (5h + tuần) */
  kind?: 'credits' | 'legacy';
  /** Gói credits mới: USD còn lại / cho phép trong kỳ */
  credits?: {
    remainingUsd: number;
    allowanceUsd: number;
    pctRemaining?: number;
    periodFrom?: string;
    periodUntil?: string;
  };
  /** Credit mua thêm (mọi gói, nếu trả về) */
  purchasedUsd?: number;
  /** Cửa sổ 5 giờ + tuần (từ /api/usage, mốc resets ưu tiên từ /api/balance) */
  session?: OllamaWindowUse;
  weekly?: OllamaWindowUse;
  /** Tổng request 7 ngày (từ /api/usage?range=7d của endpoint chính thức) */
  requests7d?: number;
  fetchedAt?: number;
  /** Lỗi riêng từng phần (vd balance OK nhưng usage lỗi) */
  errors?: string[];
  /** Lỗi toàn phần (không có data nào) */
  error?: string;
};

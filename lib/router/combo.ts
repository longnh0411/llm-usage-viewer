/**
 * Combo — chiến lược fallback.
 *
 * Rút gọn từ 9Router (open-sse/services/combo.js): giữ phần fallback +
 * quy tắc phân loại lỗi, bỏ fusion / round-robin / auto-switch capability
 * (theo lựa chọn: chỉ cần fallback).
 */
import { checkFallbackError } from './services/accountFallback.js';
import { getComboByName } from './combos-db';

/**
 * Nếu model client gửi lên là tên combo → trả về danh sách model của combo.
 * Model dạng `provider/model` không bao giờ là combo (đã có dấu `/`).
 */
export function resolveComboModels(modelStr: string): string[] | null {
  if (!modelStr || modelStr.includes('/')) return null;
  const combo = getComboByName(modelStr);
  if (!combo || combo.models.length === 0) return null;
  return combo.models;
}

export interface ComboAttempt {
  /** model đã thử */
  model: string;
  /** số thứ tự (1-based) */
  index: number;
  /** response của provider (dùng để đọc lỗi) */
  response: Response;
}

/**
 * Thử lần lượt từng model cho tới khi có kết quả.
 *
 * - Response 2xx → trả về luôn.
 * - Lỗi "cứng" (không nên thử lại model khác, ví dụ 400 bad request) → trả về luôn.
 * - Lỗi "mềm" (429, 401, 402, 403, 404, timeout, 5xx) → thử model tiếp theo.
 *
 * Khác 9Router: quy tắc fallback lấy nguyên từ `checkFallbackError` — mọi lỗi
 * đều kích hoạt fallback trừ khi upstream trả 2xx. `handleSingleModel` trả về
 * Response nên không có response nào "không fallback được" trừ khi client
 * hủy.
 */
export async function runComboFallback(
  models: string[],
  handleSingleModel: (model: string) => Promise<Response>,
): Promise<Response> {
  let lastError = '';
  let lastStatus = 503;

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    let response: Response;

    try {
      response = await handleSingleModel(model);
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
      lastStatus = 500;
      continue;
    }

    if (response.ok) return response;

    // Đọc message lỗi để quyết định có thử model tiếp không.
    let errorText = response.statusText || '';
    try {
      const clone = response.clone();
      const body = (await clone.json()) as { error?: { message?: string } | string; message?: string };
      const raw = typeof body.error === 'string' ? body.error : (body.error?.message ?? body.message);
      if (raw) errorText = raw;
    } catch {
      // body không phải JSON — giữ statusText
    }
    if (typeof errorText !== 'string') errorText = JSON.stringify(errorText);

    const { shouldFallback } = checkFallbackError(response.status, errorText);
    if (!shouldFallback) return response;

    lastError = errorText || `HTTP ${response.status}`;
    lastStatus = response.status;
  }

  // Hết danh sách model — 503 (provider tạm không dùng được) thay vì 406.
  return Response.json(
    { error: { message: lastError || 'Tất cả model trong combo đều không khả dụng' } },
    { status: lastStatus === 429 || lastStatus >= 500 ? lastStatus : 503 },
  );
}

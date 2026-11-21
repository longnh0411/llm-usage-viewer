// Token refresh — rút gọn từ 9Router (services/tokenRefresh.js).
// Cả ollama và glm đều dùng API key tĩnh nên không có luồng refresh OAuth.
// File này giữ đúng các hàm mà chatCore/executor gọi, trả về giá trị "no-op".
import { REFRESH_LEAD_MS } from "../config/appConstants.js";

export const TOKEN_EXPIRY_BUFFER_MS = 5 * 60 * 1000;

export function isUnrecoverableRefreshError(result) {
  return (
    result &&
    typeof result === "object" &&
    (result.error === "unrecoverable_refresh_error" ||
      result.error === "refresh_token_reused" ||
      result.error === "invalid_request" ||
      result.error === "invalid_grant")
  );
}

export function getRefreshLeadMs(provider) {
  if (REFRESH_LEAD_MS[provider]) return REFRESH_LEAD_MS[provider];
  return TOKEN_EXPIRY_BUFFER_MS;
}

/** Không có provider nào dùng OAuth → không có token để lấy. */
export async function getAccessToken(provider, credentials, log) {
  log?.warn?.("TOKEN_REFRESH", `No refresh flow for provider: ${provider}`);
  return null;
}

/** Không có provider nào dùng OAuth → không refresh được. */
export async function refreshTokenByProvider(provider, credentials, log) {
  log?.warn?.("TOKEN_REFRESH", `No refresh flow for provider: ${provider}`);
  return null;
}

/** Chuẩn hoá credentials ra shape mà executor dùng (apiKey / accessToken). */
export function formatProviderCredentials(provider, credentials, log) {
  if (!credentials) return null;
  return {
    apiKey: credentials.apiKey,
    accessToken: credentials.accessToken,
    projectId: credentials.projectId,
  };
}

export async function refreshWithRetry(refreshFn, maxRetries = 3, log = null) {
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      const delay = attempt * 1000;
      log?.debug?.("TOKEN_REFRESH", `Retry ${attempt}/${maxRetries} after ${delay}ms`);
      await new Promise((r) => setTimeout(r, delay));
    }
    try {
      const result = await refreshFn();
      if (result) return result;
    } catch (error) {
      log?.warn?.("TOKEN_REFRESH", `Attempt ${attempt + 1}/${maxRetries} failed: ${error.message}`);
    }
  }
  log?.error?.("TOKEN_REFRESH", `All ${maxRetries} retry attempts failed`);
  return null;
}

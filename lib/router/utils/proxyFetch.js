// proxyAwareFetch — rút gọn từ 9Router (utils/proxyFetch.js).
// Bản gốc hỗ trợ proxy pool, MITM DNS bypass, TLS fingerprinting (got-scraping).
// Bản rút gọn chỉ giữ: proxy qua biến môi trường (HTTPS_PROXY/HTTP_PROXY/ALL_PROXY),
// vì máy chạy sau proxy công ty thì cần để request tới provider đi qua proxy.
import { ProxyAgent } from "undici";

const originalFetch = globalThis.fetch;
const dispatchers = new Map();

function normalizeProxyUrl(raw) {
  if (!raw || typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // undici ProxyAgent cần scheme http:// hoặc https://
  if (!/^https?:\/\//i.test(trimmed)) return `http://${trimmed}`;
  return trimmed;
}

function envProxyUrl() {
  return normalizeProxyUrl(
    process.env.HTTPS_PROXY ||
    process.env.https_proxy ||
    process.env.HTTP_PROXY ||
    process.env.http_proxy ||
    process.env.ALL_PROXY ||
    process.env.all_proxy
  );
}

async function getDispatcher(proxyUrl) {
  if (!dispatchers.has(proxyUrl)) {
    dispatchers.set(proxyUrl, new ProxyAgent(proxyUrl));
  }
  return dispatchers.get(proxyUrl);
}

/**
 * Fetch tới URL, tôn trọng proxy môi trường nếu có.
 * Nếu proxy lỗi → fallback về kết nối trực tiếp (không fail cứng).
 */
export async function proxyAwareFetch(url, options = {}, proxyOptions = null) {
  const targetUrl = typeof url === "string" ? url : url.toString();

  // Proxy do connection chỉ định (chưa dùng trong bản rút gọn) ưu tiên env proxy.
  const proxyUrl = envProxyUrl();
  if (!proxyUrl) return originalFetch(url, options);

  try {
    const dispatcher = await getDispatcher(proxyUrl);
    return await originalFetch(url, { ...options, dispatcher });
  } catch (proxyError) {
    console.warn(`[ProxyFetch] Proxy failed, falling back to direct: ${proxyError.message}`);
    return originalFetch(url, options);
  }
}

export default proxyAwareFetch;

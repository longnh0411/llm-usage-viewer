/**
 * Danh mục model của router — provider nào có model nào, và model đó gọi
 * endpoint nào lên upstream.
 *
 * Dữ liệu lấy từ registry của 9Router (ollama + glm), rút gọn về phần
 * chat proxy. Model gọi từ client có dạng `<provider>/<model>` — ví dụ
 * `glm/glm-5.3-flash`, `ollama/glm-5`.
 */

export type RouterProviderId = 'ollama' | 'glm';

/** Format upstream mà provider đó nói chuyện. */
export type UpstreamFormat = 'openai' | 'claude' | 'ollama';

export interface RouterModel {
  /** id model phía provider, ví dụ `glm-5.3-flash` */
  id: string;
  /** tên hiển thị */
  name: string;
}

export interface RouterProvider {
  id: RouterProviderId;
  /** tên hiển thị trong UI */
  label: string;
  /** endpoint chat upstream */
  baseUrl: string;
  /** query string gắn thêm vào URL (GLM cần `?beta=true`) */
  urlSuffix: string;
  /** format upstream — quyết định cần dịch format hay không */
  format: UpstreamFormat;
  /** header auth: bearer (Authorization) hay raw (x-api-key) */
  auth: { combined: boolean; header: string; scheme: 'bearer' | 'raw' };
  /** header cố định gửi kèm (vd anthropic-version) */
  headers: Record<string, string>;
  models: RouterModel[];
}

/**
 * Ollama Cloud: endpoint native `/api/chat` (format ollama), auth bearer.
 * Model lấy theo traffic thật trong 9Router (model có hậu tố `:cloud` là biến thể
 * cloud của Ollama). Registry 9Router đã cũ — `glm-5` bị upstream retire 2026-07-15.
 */
const OLLAMA: RouterProvider = {
  id: 'ollama',
  label: 'Ollama Cloud',
  baseUrl: 'https://ollama.com/api/chat',
  urlSuffix: '',
  format: 'ollama',
  auth: { combined: true, header: 'Authorization', scheme: 'bearer' },
  headers: {},
  models: [
    { id: 'glm-5.3-flash:cloud', name: 'GLM 5.3 Flash (cloud)' },
    { id: 'deepseek-v4.1-flash:1017-cloud', name: 'DeepSeek V4.1 Flash (cloud)' },
    { id: 'deepseek-v4-flash:0731-cloud', name: 'DeepSeek V4 Flash (cloud)' },
    { id: 'minimax-m3.1-flash:cloud', name: 'MiniMax M3.1 Flash (cloud)' },
    { id: 'glm-5.2:cloud', name: 'GLM 5.2 (cloud)' },
    { id: 'kimi-k2.7-code:cloud', name: 'Kimi K2.7 Code (cloud)' },
    { id: 'minimax-m3', name: 'MiniMax M3' },
    { id: 'minimax-m2.5', name: 'MiniMax M2.5' },
    { id: 'glm-5.1:cloud', name: 'GLM 5.1 (cloud)' },
  ],
};

/**
 * GLM (Z.ai): hai endpoint — `/api/coding/paas/v4/chat/completions` (openai)
 * và `/api/anthropic/v1/messages` (claude). Chọn theo format client gửi lên
 * để khỏi phải dịch format vô ích.
 */
const GLM: RouterProvider = {
  id: 'glm',
  label: 'GLM Coding',
  baseUrl: 'https://api.z.ai/api/anthropic/v1/messages',
  urlSuffix: '?beta=true',
  format: 'claude',
  auth: { combined: true, header: 'x-api-key', scheme: 'raw' },
  headers: {
    'anthropic-version': '2023-06-01',
    'anthropic-beta': 'context-1m-2025-08-07,prompt-caching-2024-07-31',
  },
  models: [
    { id: 'glm-5.3-flash', name: 'GLM 5.3 Flash (Vision)' },
    { id: 'glm-5.3', name: 'GLM 5.3' },
    { id: 'glm-5.2', name: 'GLM 5.2' },
    { id: 'glm-5.1', name: 'GLM 5.1' },
    { id: 'glm-5', name: 'GLM 5' },
    { id: 'glm-4.7', name: 'GLM 4.7' },
  ],
};

export const ROUTER_PROVIDERS: Record<RouterProviderId, RouterProvider> = {
  ollama: OLLAMA,
  glm: GLM,
};

export const ROUTER_PROVIDER_IDS = Object.keys(ROUTER_PROVIDERS) as RouterProviderId[];

/**
 * Endpoint GLM theo format client dùng.
 * Client gọi `/v1/messages` (claude) → dùng endpoint anthropic.
 * Client gọi `/v1/chat/completions` (openai) → dùng endpoint openai.
 */
export function glmEndpointFor(sourceFormat: 'openai' | 'claude'): { baseUrl: string; urlSuffix: string; format: UpstreamFormat; auth: RouterProvider['auth']; headers: Record<string, string> } {
  if (sourceFormat === 'claude') {
    return {
      baseUrl: 'https://api.z.ai/api/anthropic/v1/messages',
      urlSuffix: '?beta=true',
      format: 'claude',
      // GLM coding plan dùng token OAuth → header Bearer (đã kiểm tra: cả
      // Authorization: Bearer lẫn x-api-key đều được upstream chấp nhận).
      auth: { combined: true, header: 'Authorization', scheme: 'bearer' },
      headers: {
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'context-1m-2025-08-07,prompt-caching-2024-07-31',
      },
    };
  }
  return {
    baseUrl: 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    urlSuffix: '',
    format: 'openai',
    auth: { combined: true, header: 'Authorization', scheme: 'bearer' },
    headers: {},
  };
}

export interface ResolvedModel {
  provider: RouterProviderId;
  /** id model phía provider */
  modelId: string;
  /** model id gửi lên upstream (có thể khác modelId nếu registry khai báo upstreamModelId) */
  upstreamModelId: string;
  providerConfig: RouterProvider;
}

/**
 * Tách model string của client thành provider + model id.
 * Chấp nhận cả dạng `glm/glm-5.3-flash` (đầy đủ) và `glm-5.3-flash` (suy ra
 * provider từ model list của từng provider).
 */
export function resolveModel(modelInput: string): ResolvedModel | null {
  const raw = modelInput.trim();
  if (!raw) return null;

  // Dạng provider/model
  const slash = raw.indexOf('/');
  if (slash > 0) {
    const providerId = raw.slice(0, slash).toLowerCase() as RouterProviderId;
    const modelId = raw.slice(slash + 1);
    const providerConfig = ROUTER_PROVIDERS[providerId];
    if (!providerConfig) return null;
    if (!modelId) return null;
    return { provider: providerId, modelId, upstreamModelId: modelId, providerConfig };
  }

  // Dạng chỉ có model id — dò từng provider
  for (const id of ROUTER_PROVIDER_IDS) {
    const providerConfig = ROUTER_PROVIDERS[id];
    const hit = providerConfig.models.find((m) => m.id === raw);
    if (hit) {
      return { provider: id, modelId: hit.id, upstreamModelId: hit.id, providerConfig };
    }
  }
  return null;
}

/** Danh sách model cho UI (gộp cả 2 provider). */
export function listRouterModels(): { provider: RouterProviderId; providerLabel: string; id: string; name: string }[] {
  const out: { provider: RouterProviderId; providerLabel: string; id: string; name: string }[] = [];
  for (const id of ROUTER_PROVIDER_IDS) {
    const p = ROUTER_PROVIDERS[id];
    for (const m of p.models) {
      out.push({ provider: id, providerLabel: p.label, id: `${id}/${m.id}`, name: m.name });
    }
  }
  return out;
}

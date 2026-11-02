/**
 * Hạn mức ZCode (Z.ai coding plan) — clone y chang call của ZCode Desktop:
 *   GET https://api.z.ai/api/monitor/usage/quota/limit
 *   header: authorization: <api-key của coding plan>  (từ credential store ZCode / dán tay)
 * Key lấy theo thứ tự: data/provider-keys.json (provider 'zcode') > env ZCODE_API_KEY.
 * Shape thực tế thấy trong log ZCode Desktop (zcode-plan/billing/balance):
 *   { code:0, data:{ server_time, next_refresh_at, level, total_usage:{ used, limit, remaining } } }
 */
import type { ZcodeQuotaLimit, ZcodeQuotaSnapshot } from './types-zcode';
import { getProviderKey } from './provider-keys';

const HOST = (process.env.ZCODE_QUOTA_HOST ?? 'https://api.z.ai').replace(/\/+$/, '');
const PATH = (process.env.ZCODE_QUOTA_PATH ?? '/api/monitor/usage/quota/limit').replace(/\/+$/, '');
const CACHE_TTL_MS = 60_000;

interface Cache {
  snapshot: ZcodeQuotaSnapshot | null;
  nextFetchAt: number;
  keyUsed: string | undefined;
}

let cache: Cache = { snapshot: null, nextFetchAt: 0, keyUsed: undefined };
let inflight: Promise<ZcodeQuotaSnapshot> | null = null;

/** Quét đệ quy tìm cặp {used, limit} (hoặc usedPct/percent) đầu tiên trong JSON. */
function findUsage(o: unknown, depth = 0): { used?: number; limit?: number; pct?: number } | null {
  if (depth > 6 || o === null || typeof o !== 'object') return null;
  const rec = o as Record<string, unknown>;
  if (typeof rec.used === 'number' && typeof rec.limit === 'number' && rec.limit > 0) {
    return { used: rec.used, limit: rec.limit, pct: (rec.used / rec.limit) * 100 };
  }
  for (const key of ['usedPct', 'percent', 'pct', 'usage_percent', 'usagePct']) {
    const v = rec[key];
    if (typeof v === 'number') return { pct: v > 1 ? v : v * 100 };
  }
  for (const v of Object.values(rec)) {
    const found = findUsage(v, depth + 1);
    if (found) return found;
  }
  return null;
}

/** Quét đệ quy metadata: remaining (cùng cụm used/limit), level, next_refresh_at (giây hoặc ms). */
function scanMeta(
  o: unknown,
  depth = 0,
  acc: { level?: string; remaining?: number; nextRefreshAtMs?: number } = {},
): { level?: string; remaining?: number; nextRefreshAtMs?: number } {
  if (depth > 6 || o === null || typeof o !== 'object') return acc;
  const rec = o as Record<string, unknown>;
  if (acc.level === undefined && typeof rec.level === 'string') acc.level = rec.level;
  if (
    acc.remaining === undefined &&
    typeof rec.remaining === 'number' &&
    typeof rec.used === 'number' &&
    typeof rec.limit === 'number'
  ) {
    acc.remaining = rec.remaining;
  }
  if (acc.nextRefreshAtMs === undefined) {
    const t = rec.next_refresh_at ?? rec.nextRefreshAt ?? rec.resets_at;
    if (typeof t === 'number' && t > 1e9) acc.nextRefreshAtMs = t < 1e12 ? t * 1000 : t;
  }
  for (const v of Object.values(rec)) scanMeta(v, depth + 1, acc);
  return acc;
}

/** Parse `data.limits[]`: mỗi window {usage=hanh mức, currentValue=đã dùng, remaining, percentage, nextResetTime}.
 *  unit 3/number 5 = cửa sổ 5 giờ; unit 6 = tuần. */
function parseLimits(o: unknown): ZcodeQuotaLimit[] {
  const out: ZcodeQuotaLimit[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 6 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const item of v) walk(item, depth + 1);
      return;
    }
    const rec = v as Record<string, unknown>;
    const pct = rec.percentage;
    const limit = rec.usage;
    const used = rec.currentValue ?? rec.used;
    if (typeof pct === 'number' && typeof limit === 'number' && limit > 0 && typeof used === 'number') {
      const unit = typeof rec.unit === 'number' ? rec.unit : undefined;
      const num = typeof rec.number === 'number' ? rec.number : undefined;
      const reset = rec.nextResetTime;
      out.push({
        title: unit === 3 ? `Dùng trong ${num ?? 5} giờ` : unit === 6 ? 'Dùng trong tuần' : `Hạn mức ${unit ?? '?'}/${num ?? '?'}`,
        used,
        limit,
        remaining: typeof rec.remaining === 'number' ? rec.remaining : Math.max(0, limit - used),
        pct: Math.round(pct * 10) / 10,
        resetsAtMs: typeof reset === 'number' && reset > 1e9 ? (reset < 1e12 ? reset * 1000 : reset) : undefined,
      });
      return;
    }
    for (const child of Object.values(rec)) walk(child, depth + 1);
  };
  walk(o, 0);
  return out;
}

export function getZcodeQuotaSnapshot(): Promise<ZcodeQuotaSnapshot> {
  if (inflight) return inflight;

  const key = getProviderKey('zcode');
  if (!key) {
    cache.snapshot = { configured: false };
    cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
    return Promise.resolve(cache.snapshot);
  }
  if (cache.snapshot && cache.keyUsed === key && Date.now() < cache.nextFetchAt) {
    return Promise.resolve(cache.snapshot);
  }

  inflight = (async (): Promise<ZcodeQuotaSnapshot> => {
    try {
      const res = await fetch(`${HOST}${PATH}`, {
        headers: { authorization: key, Accept: 'application/json', 'User-Agent': 'llm-usage-viewer' },
        signal: AbortSignal.timeout(12_000),
      });
      const body = await res.text();
      if (!res.ok) throw new Error(`HTTP ${res.status}: ${body.slice(0, 160)}`);
      let parsed: unknown;
      try {
        parsed = JSON.parse(body);
      } catch {
        throw new Error(`Response không phải JSON: ${body.slice(0, 120)}`);
      }
      const usage = findUsage(parsed);
      const limits = parseLimits(parsed);
      const meta = scanMeta(parsed);
      const worstPct = limits.length
        ? Math.max(...limits.map((l) => l.pct))
        : usage?.pct !== undefined
          ? usage.pct
          : undefined;
      const snapshot: ZcodeQuotaSnapshot = {
        configured: true,
        raw: parsed,
        pctUsed: worstPct !== undefined ? Math.round(worstPct * 10) / 10 : undefined,
        limits: limits.length ? limits : undefined,
        level: meta.level,
        fetchedAt: Date.now(),
      };
      cache.snapshot = snapshot;
      cache.keyUsed = key;
      cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
      return snapshot;
    } catch (e) {
      cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
      return { configured: true, error: e instanceof Error ? e.message : String(e) };
    }
  })();

  return inflight.finally(() => {
    inflight = null;
  });
}

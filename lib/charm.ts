/**
 * Charm Hyper (hyper.charm.land) hạn mức:
 *   GET {host}/v1/credits  → { balance }  (Hypercredit còn lại; auth Bearer sk-hyper-…)
 *   Không có API usage/quota — % dùng tính từ balance so với hạn mức tuần
 *   (env CHARM_WEEKLY_CREDITS; gói: 180/250/400/690/1200 — mặc định 250).
 *   1 Hypercredit = $0.05 inference. Subscription credits refill Chủ nhật 00:00 UTC.
 * Giới hạn rate không ghi rõ → cache 60s + single-flight (cùng pattern lib/ollama).
 */
import type { CharmQuotaSnapshot } from './types-charm';
import { getProviderKey } from './provider-keys';

const HOST = (process.env.CHARM_HOST ?? 'https://hyper.charm.land').replace(/\/+$/, '');
const CACHE_TTL_MS = 60_000;
/** 1 Hypercredit = $0.05 (docs Plans & Billing) */
const USD_PER_CREDIT = 0.05;
/** Hạn mức tuần mặc định nếu không cấu hình (Shred Classic) */
const DEFAULT_WEEKLY_ALLOWANCE = 250;

interface Cache {
  snapshot: CharmQuotaSnapshot | null;
  nextFetchAt: number;
  /** key đã dùng để lấy snapshot — đổi key thì bỏ cache */
  keyUsed: string | undefined;
}

let cache: Cache = { snapshot: null, nextFetchAt: 0, keyUsed: undefined };
let inflight: Promise<CharmQuotaSnapshot> | null = null;

/** Mốc Chủ nhật 00:00 UTC kế tiếp (lịch refill tuần). */
export function nextSundayUtcMs(now: number): number {
  const d = new Date(now);
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  const daysUntilSunday = (7 - d.getUTCDay()) % 7;
  const next = midnight + daysUntilSunday * 86_400_000;
  return next > now ? next : next + 7 * 86_400_000;
}

async function charmGet(path: string, key: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${HOST}${path}`, {
    headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      if (body.error?.message) detail = body.error.message;
    } catch {
      /* body không phải JSON */
    }
    throw new Error(detail);
  }
  return (await res.json()) as Record<string, unknown>;
}

export function getCharmQuotaSnapshot(): Promise<CharmQuotaSnapshot> {
  if (inflight) return inflight;
  const key = getProviderKey('charm');
  if (cache.snapshot && cache.keyUsed === key && Date.now() < cache.nextFetchAt) return Promise.resolve(cache.snapshot);

  if (!key) {
    cache.snapshot = { configured: false };
    cache.keyUsed = key;
    cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
    return Promise.resolve(cache.snapshot);
  }

  inflight = (async (): Promise<CharmQuotaSnapshot> => {
    try {
      const b = await charmGet('/v1/credits', key);
      const balance = Number(b.balance);
      if (!Number.isFinite(balance)) throw new Error('Response không có balance');

      const envAllowance = Number(process.env.CHARM_WEEKLY_CREDITS);
      const weeklyAllowance = Number.isFinite(envAllowance) && envAllowance > 0 ? envAllowance : DEFAULT_WEEKLY_ALLOWANCE;
      const pctUsed = Math.max(0, Math.min(100, Math.round(((weeklyAllowance - balance) / weeklyAllowance) * 1000) / 10));

      const snapshot: CharmQuotaSnapshot = {
        configured: true,
        balance,
        weeklyAllowance,
        pctUsed,
        resetsAtMs: nextSundayUtcMs(Date.now()),
        usdRemaining: Math.round(balance * USD_PER_CREDIT * 100) / 100,
        fetchedAt: Date.now(),
      };
      cache.snapshot = snapshot;
      cache.keyUsed = key;
      cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
      return snapshot;
    } catch (e) {
      cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
      return { configured: true, error: `credits: ${e instanceof Error ? e.message : String(e)}` };
    }
  })();

  return inflight.finally(() => {
    inflight = null;
  });
}

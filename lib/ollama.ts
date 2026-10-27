/**
 * Ollama Cloud hạn mức + usage:
 *   GET {host}/api/balance        → hạn mức (credits USD của gói mới, hoặc % còn lại legacy + resets_at)
 *   GET {host}/api/usage          (không tham số) → limits.session/weekly: % đã dùng + số request theo model
 *                                   (shape giống extension ollama-cloud-usage)
 *   GET {host}/api/usage?range=7d → tổng request 7 ngày (endpoint chính thức mới)
 * Auth: `Authorization: Bearer <key>` (docs chính thức); nếu 401 thì thử lại với key thô
 * (không Bearer — cách extension đang dùng). Key: ollama.com/settings/keys.
 * Giới hạn 10 req/phút → cache trong bộ nhớ 60s + single-flight; tôn trọng Retry-After khi 429.
 */
import type {
  OllamaModelUse,
  OllamaQuotaSnapshot,
  OllamaWindowUse,
} from './types-ollama';

const HOST = (process.env.OLLAMA_HOST ?? 'https://ollama.com').replace(/\/+$/, '');
const CACHE_TTL_MS = 60_000;

interface Cache {
  snapshot: OllamaQuotaSnapshot | null;
  /** Thời điểm được phép fetch tiếp — sau chu kỳ là +TTL; khi 429 lùi theo Retry-After */
  nextFetchAt: number;
}

let cache: Cache = { snapshot: null, nextFetchAt: 0 };
let inflight: Promise<OllamaQuotaSnapshot> | null = null;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

async function ollamaGet(path: string, key: string): Promise<unknown> {
  const call = async (auth: string): Promise<Response> =>
    fetch(`${HOST}${path}`, {
      headers: { Accept: 'application/json', Authorization: auth },
      signal: AbortSignal.timeout(10_000),
    });
  let res = await call(`Bearer ${key}`);
  if (res.status === 401) res = await call(key); // key thô — cách auth của extension
  if (!res.ok) {
    const retryAfter = Number(res.headers.get('Retry-After')) || 0;
    let detail = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) detail = body.error;
    } catch {
      /* body không phải JSON */
    }
    if (res.status === 429) cache.nextFetchAt = Date.now() + Math.max(1, retryAfter) * 1000;
    throw new Error(
      res.status === 429 ? `Vượt giới hạn API (429)${retryAfter ? ` — thử lại sau ${retryAfter}s` : ''}` : detail,
    );
  }
  return res.json();
}

/** 1 chu kỳ = 3 request (< 10/phút): balance + usage (bare) + usage 7d. */
export function getOllamaQuotaSnapshot(): Promise<OllamaQuotaSnapshot> {
  if (inflight) return inflight;
  if (cache.snapshot && Date.now() < cache.nextFetchAt) return Promise.resolve(cache.snapshot);

  const key = process.env.OLLAMA_API_KEY?.trim();
  if (!key) {
    cache.snapshot = { configured: false };
    cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
    return Promise.resolve(cache.snapshot);
  }

  inflight = (async (): Promise<OllamaQuotaSnapshot> => {
    const errors: string[] = [];

    // ---- balance: kind + resets_at (legacy) / credits (gói mới) ----
    let kind: 'credits' | 'legacy' | undefined;
    let credits: OllamaQuotaSnapshot['credits'];
    let purchasedUsd: number | undefined;
    let sessionResetAt: string | undefined;
    let weeklyResetAt: string | undefined;
    let legacySessionPctUsed: number | undefined;
    let legacyWeeklyPctUsed: number | undefined;
    try {
      const b = (await ollamaGet('/api/balance', key)) as {
        included?: {
          balance_usd?: unknown;
          allowance_usd?: unknown;
          period?: { from?: unknown; until?: unknown };
          session?: { remaining_percent?: unknown; resets_at?: unknown };
          weekly?: { remaining_percent?: unknown; resets_at?: unknown };
        };
        purchased?: { balance_usd?: unknown };
      };
      const included = b.included ?? {};
      purchasedUsd = num(b.purchased?.balance_usd);
      const sessionRem = num(included.session?.remaining_percent);
      const weeklyRem = num(included.weekly?.remaining_percent);
      if (sessionRem !== undefined || weeklyRem !== undefined) {
        kind = 'legacy';
        legacySessionPctUsed = 100 - (sessionRem ?? 0);
        legacyWeeklyPctUsed = 100 - (weeklyRem ?? 0);
        if (typeof included.session?.resets_at === 'string') sessionResetAt = included.session.resets_at;
        if (typeof included.weekly?.resets_at === 'string') weeklyResetAt = included.weekly.resets_at;
      } else {
        const remaining = num(included.balance_usd) ?? 0;
        const allowance = num(included.allowance_usd) ?? 0;
        kind = 'credits';
        credits = {
          remainingUsd: remaining,
          allowanceUsd: allowance,
          pctRemaining: allowance > 0 ? Math.min(100, Math.max(0, Math.round((remaining / allowance) * 100))) : undefined,
          periodFrom: typeof included.period?.from === 'string' ? included.period.from : undefined,
          periodUntil: typeof included.period?.until === 'string' ? included.period.until : undefined,
        };
      }
    } catch (e) {
      errors.push(`balance: ${e instanceof Error ? e.message : String(e)}`);
    }

    // ---- usage bare: session/weekly % dùng + models theo cửa sổ ----
    let session: OllamaWindowUse | undefined;
    let weekly: OllamaWindowUse | undefined;
    try {
      const u = (await ollamaGet('/api/usage', key)) as {
        limits?: {
          session?: { usage?: unknown; models?: Array<{ name?: unknown; request_count?: unknown }> };
          weekly?: { usage?: unknown; models?: Array<{ name?: unknown; request_count?: unknown }> };
        };
      };
      const mapModels = (list?: Array<{ name?: unknown; request_count?: unknown }>): OllamaModelUse[] =>
        (list ?? [])
          .map((m) => ({ name: typeof m.name === 'string' ? m.name : '—', requestCount: num(m.request_count) ?? 0 }))
          .sort((a, z) => z.requestCount - a.requestCount);
      const usedOf = (win?: { usage?: unknown }): number | undefined => {
        const v = num(win?.usage);
        return v === undefined ? undefined : Math.round(Math.min(1, Math.max(0, v)) * 100);
      };
      if (u.limits?.session || u.limits?.weekly) {
        const sessionUsed = usedOf(u.limits.session) ?? legacySessionPctUsed;
        const weeklyUsed = usedOf(u.limits.weekly) ?? legacyWeeklyPctUsed;
        if (sessionUsed !== undefined)
          session = { usedPct: sessionUsed, resetsAt: sessionResetAt, models: mapModels(u.limits.session?.models) };
        if (weeklyUsed !== undefined)
          weekly = { usedPct: weeklyUsed, resetsAt: weeklyResetAt, models: mapModels(u.limits.weekly?.models) };
      }
    } catch (e) {
      errors.push(`usage: ${e instanceof Error ? e.message : String(e)}`);
    }

    // ---- usage 7d: tổng request ----
    let requests7d: number | undefined;
    try {
      const seven = (await ollamaGet('/api/usage?range=7d', key)) as { totals?: Record<string, unknown> };
      requests7d = num(seven.totals?.request_count);
    } catch (e) {
      errors.push(`usage 7d: ${e instanceof Error ? e.message : String(e)}`);
    }

    const usable = kind !== undefined || session !== undefined || weekly !== undefined || requests7d !== undefined;
    const snapshot: OllamaQuotaSnapshot = usable
      ? {
          configured: true,
          kind: kind ?? (session || weekly ? 'legacy' : undefined),
          credits,
          purchasedUsd,
          session,
          weekly,
          requests7d,
          fetchedAt: Date.now(),
          errors: errors.length > 0 ? errors : undefined,
        }
      : { configured: true, error: errors.join(' · ') || 'Không lấy được hạn mức' };
    cache.snapshot = snapshot;
    cache.nextFetchAt = Math.max(cache.nextFetchAt, Date.now() + CACHE_TTL_MS);
    return snapshot;
  })();

  return inflight.finally(() => {
    inflight = null;
  });
}

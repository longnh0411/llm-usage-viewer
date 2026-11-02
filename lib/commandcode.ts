/**
 * Command Code (commandcode.ai) hạn mức — các endpoint nội bộ của CLI:
 *   GET {host}/alpha/billing/credits        → credits (số còn lại) + windowLimits 5h/tuần
 *                                             ({ used, cap, exceeded, resetAt } — resetAt ms epoch)
 *   GET {host}/alpha/billing/subscriptions  → planId + currentPeriodStart/End (kỳ tháng)
 *   GET {host}/alpha/usage/summary?since=…  → totalMonthlyCredits (credit tháng đã dùng trong kỳ)
 * Auth: Bearer <key user_…> — env COMMAND_CODE_API_KEY (lấy tại commandcode.ai/settings/keys).
 * Hạn mức tháng: allowance = totalMonthlyCredits + credits.monthlyCredits (chính xác từ API);
 * nếu usage/summary lỗi → fallback env COMMAND_CODE_MONTHLY_CREDITS hoặc bảng plan.
 * Lưu ý: /alpha/* là route backend (không edge-cache, TTFB có thể 15s+) và KHÔNG có
 * trong docs chính thức — timeout 30s, cache 60s + single-flight.
 */
import type { CommandCodeQuotaSnapshot, CommandCodeWindow } from './types-commandcode';
import { getProviderKey } from './provider-keys';

const HOST = (process.env.COMMAND_CODE_HOST ?? 'https://api.commandcode.ai').replace(/\/+$/, '');
const CACHE_TTL_MS = 60_000;
const TIMEOUT_MS = 30_000;

/** Tổng credit tháng theo gói (fallback khi env + usage/summary đều không có) — có thể lệch theo phiên bản CLI. */
const PLAN_MONTHLY_CREDITS: Record<string, number> = {
  'individual-go': 10,
  'individual-goat': 70,
  'individual-pro': 30,
  'individual-pro-v1': 80,
  'individual-provider': 15,
  'individual-max': 150,
  'individual-ultra': 300,
  'teams-pro': 40,
};

interface Cache {
  snapshot: CommandCodeQuotaSnapshot | null;
  nextFetchAt: number;
}

let cache: Cache = { snapshot: null, nextFetchAt: 0 };
let inflight: Promise<CommandCodeQuotaSnapshot> | null = null;

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const clampPct = (used: number, cap: number): number =>
  cap > 0 ? Math.min(100, Math.max(0, Math.round((used / cap) * 1000) / 10)) : 0;

async function ccGet(path: string, key: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${HOST}${path}`, {
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${key}`,
      'User-Agent': 'cli',
      'x-cli-environment': 'production',
    },
    signal: AbortSignal.timeout(TIMEOUT_MS),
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

function parseWindow(raw: unknown): CommandCodeWindow | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const w = raw as { used?: unknown; cap?: unknown; exceeded?: unknown; resetAt?: unknown };
  const used = num(w.used);
  const cap = num(w.cap);
  if (used === undefined || cap === undefined) return undefined;
  const resetAt = num(w.resetAt);
  return {
    used,
    cap,
    pctUsed: clampPct(used, cap),
    resetsAtMs: resetAt !== undefined && resetAt > 0 ? resetAt : undefined,
    exceeded: typeof w.exceeded === 'boolean' ? w.exceeded : null,
  };
}

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function getCommandCodeQuotaSnapshot(): Promise<CommandCodeQuotaSnapshot> {
  if (inflight) return inflight;
  if (cache.snapshot && Date.now() < cache.nextFetchAt) return Promise.resolve(cache.snapshot);

  const key = getProviderKey('commandcode');
  if (!key) {
    cache.snapshot = { configured: false };
    cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
    return Promise.resolve(cache.snapshot);
  }

  inflight = (async (): Promise<CommandCodeQuotaSnapshot> => {
    const errors: string[] = [];

    // ---- Bước 1: credits ∥ subscriptions ----
    const [creditsRes, subsRes] = await Promise.allSettled([
      ccGet('/alpha/billing/credits', key),
      ccGet('/alpha/billing/subscriptions', key),
    ]);

    let monthlyRemaining = 0;
    let purchasedRemaining = 0;
    let freeRemaining = 0;
    let belowThreshold: boolean | undefined;
    let windowLimits: { limited?: unknown; fiveHour?: unknown; weekly?: unknown } = {};
    if (creditsRes.status === 'fulfilled') {
      const body = creditsRes.value;
      const c = (body.credits ?? {}) as Record<string, unknown>;
      monthlyRemaining = num(c.monthlyCredits) ?? 0;
      purchasedRemaining = num(c.purchasedCredits) ?? 0;
      freeRemaining = num(c.freeCredits) ?? 0;
      belowThreshold = typeof c.belowThreshold === 'boolean' ? c.belowThreshold : undefined;
      windowLimits = (body.windowLimits ?? {}) as typeof windowLimits;
    } else {
      errors.push(`credits: ${errText(creditsRes.reason)}`);
    }

    let planId: string | undefined;
    let periodStart: string | undefined;
    let periodEnd: string | undefined;
    if (subsRes.status === 'fulfilled') {
      const data = (subsRes.value.data ?? subsRes.value) as {
        planId?: unknown;
        currentPeriodStart?: unknown;
        currentPeriodEnd?: unknown;
      };
      if (typeof data.planId === 'string') planId = data.planId;
      if (typeof data.currentPeriodStart === 'string') periodStart = data.currentPeriodStart;
      if (typeof data.currentPeriodEnd === 'string') periodEnd = data.currentPeriodEnd;
    } else {
      errors.push(`subscriptions: ${errText(subsRes.reason)}`);
    }

    // ---- Bước 2: hạn mức tháng (usage/summary theo kỳ, có fallback) ----
    let monthlyUsed: number | undefined;
    let monthlyAllowance: number | undefined;
    if (creditsRes.status === 'fulfilled') {
      try {
        const qs = periodStart ? `?since=${encodeURIComponent(periodStart)}` : '';
        const sum = await ccGet(`/alpha/usage/summary${qs}`, key);
        const flat = (sum.data ?? sum) as Record<string, unknown>;
        const usedInPeriod = num(flat.totalMonthlyCredits);
        if (usedInPeriod !== undefined) {
          monthlyUsed = usedInPeriod;
          // allowance chính xác = đã dùng trong kỳ + phần tháng còn lại
          monthlyAllowance = usedInPeriod + monthlyRemaining;
        }
      } catch (e) {
        errors.push(`usage/summary: ${errText(e)}`);
      }
    }
    if (monthlyAllowance === undefined) {
      const envAllowance = Number(process.env.COMMAND_CODE_MONTHLY_CREDITS);
      monthlyAllowance =
        Number.isFinite(envAllowance) && envAllowance > 0
          ? envAllowance
          : planId
            ? PLAN_MONTHLY_CREDITS[planId]
            : undefined;
    }
    if (monthlyUsed === undefined && monthlyAllowance !== undefined && creditsRes.status === 'fulfilled') {
      // credits OK nhưng usage/summary lỗi: suy ra used từ allowance − còn lại
      monthlyUsed = Math.max(0, monthlyAllowance - monthlyRemaining);
    }

    const monthly =
      monthlyAllowance !== undefined && monthlyAllowance > 0 && monthlyUsed !== undefined
        ? {
            used: monthlyUsed,
            allowance: monthlyAllowance,
            pctUsed: clampPct(monthlyUsed, monthlyAllowance),
            resetsAtMs: periodEnd ? Date.parse(periodEnd) : undefined,
            planId,
          }
        : undefined;

    const fiveHour = parseWindow(windowLimits.fiveHour);
    const weekly = parseWindow(windowLimits.weekly);
    const usable =
      creditsRes.status === 'fulfilled' ||
      fiveHour !== undefined ||
      weekly !== undefined ||
      monthly !== undefined;

    const snapshot: CommandCodeQuotaSnapshot = usable
      ? {
          configured: true,
          credits:
            creditsRes.status === 'fulfilled'
              ? {
                  monthlyRemaining,
                  purchasedRemaining,
                  freeRemaining,
                  totalRemaining: monthlyRemaining + purchasedRemaining + freeRemaining,
                  belowThreshold,
                }
              : undefined,
          fiveHour,
          weekly,
          monthly,
          limited: typeof windowLimits.limited === 'boolean' ? windowLimits.limited : undefined,
          fetchedAt: Date.now(),
        }
      : { configured: true, error: errors.join(' · ') || 'Không lấy được hạn mức' };

    cache.snapshot = snapshot;
    cache.nextFetchAt = Date.now() + CACHE_TTL_MS;
    return snapshot;
  })();

  return inflight.finally(() => {
    inflight = null;
  });
}

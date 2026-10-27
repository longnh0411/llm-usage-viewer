import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import type { LimitPeriod, UsageLimit } from './types-limits';

/**
 * Limit usage: ngân sách token theo provider.
 * Cấu hình lưu `data/usage-limits.json` (thư mục data/ đã gitignore) —
 * đo token từ DB sống của máy hiện tại theo kỳ ngày/tuần/tháng.
 */

const LIMITS_FILE = path.join(process.cwd(), 'data', 'usage-limits.json');
const PERIODS: LimitPeriod[] = ['5h', 'day', 'week', 'month'];

export function isValidPeriod(p: unknown): p is LimitPeriod {
  return typeof p === 'string' && (PERIODS as string[]).includes(p);
}

function sanitize(raw: unknown): UsageLimit | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const provider = typeof r.provider === 'string' ? r.provider.trim() : '';
  const pattern = typeof r.pattern === 'string' ? r.pattern.trim().toLowerCase() : '';
  const limitTokens = Number(r.limitTokens);
  if (!provider || !pattern || !Number.isFinite(limitTokens) || limitTokens <= 0) return null;
  return {
    id: typeof r.id === 'string' && r.id ? r.id : slugify(provider),
    provider,
    pattern,
    period: isValidPeriod(r.period) ? r.period : 'day',
    limitTokens,
  };
}

export function loadLimits(): UsageLimit[] {
  try {
    const raw = JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw.map(sanitize).filter((l): l is UsageLimit => l !== null);
  } catch {
    return [];
  }
}

export function saveLimits(limits: UsageLimit[]): void {
  fs.mkdirSync(path.dirname(LIMITS_FILE), { recursive: true });
  fs.writeFileSync(LIMITS_FILE, JSON.stringify(limits, null, 2) + '\n', 'utf8');
}

export function slugify(provider: string): string {
  const slug = provider.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'provider';
}

/** midnight local của hôm nay (ms epoch) — cùng công thức với lib/queries.ts */
function midnightLocal(tz: string): number {
  const todayKey = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  const utcMidnight = Date.parse(`${todayKey}T00:00:00Z`);
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    }).formatToParts(new Date(utcMidnight));
    const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value ?? 0);
    return Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - utcMidnight;
  } catch {
    return utcMidnight - 7 * 3_600_000;
  }
}

/** Mốc bắt đầu kỳ đo: 5h = cuộn 5 giờ gần nhất; day = 00:00 hôm nay; week = 7 ngày (trừ 6); month = 30 ngày (trừ 29). */
export function periodStartTs(period: LimitPeriod, tz: string): number {
  if (period === '5h') return Date.now() - 5 * 3_600_000;
  const midnight = midnightLocal(tz);
  const daysBack = period === 'day' ? 0 : period === 'week' ? 6 : 29;
  return midnight - daysBack * 86_400_000;
}

/** Tổng token (input+output+reasoning+cache đọc) của các request khớp pattern, từ mốc kỳ. */
export function usageForLimit(db: Database.Database, limit: UsageLimit, tz: string): number {
  const like = `%${limit.pattern}%`;
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(input_tokens + output_tokens + reasoning_tokens + cache_read_input_tokens), 0) AS t
       FROM model_usage
       WHERE started_at >= ? AND started_at IS NOT NULL
         AND (LOWER(COALESCE(provider_id, '')) LIKE ? OR LOWER(COALESCE(model_id, '')) LIKE ?)`,
    )
    .get(periodStartTs(limit.period, tz), like, like) as { t: number | null };
  return row?.t ?? 0;
}

/** Danh sách provider có trong DB (gợi ý cho form) — sắp theo số request. */
export function distinctProviders(db: Database.Database): { provider: string; req: number }[] {
  return db
    .prepare(
      `SELECT provider_id AS provider, COUNT(*) AS req
       FROM model_usage WHERE provider_id IS NOT NULL AND provider_id != ''
       GROUP BY provider_id ORDER BY req DESC LIMIT 40`,
    )
    .all() as { provider: string; req: number }[];
}

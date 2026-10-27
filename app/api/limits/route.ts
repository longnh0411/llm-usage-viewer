import type { NextRequest } from 'next/server';
import { findSource, openSource } from '@/lib/sources';
import {
  isValidPeriod,
  loadLimits,
  saveLimits,
  slugify,
  usageByProvider,
  usageForLimit,
} from '@/lib/limits';
import type { UsageLimit } from '@/lib/types-limits';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_TZ = 'Asia/Ho_Chi_Minh';

interface StatusResp {
  /** Ngân sách tự cấu hình (data/usage-limits.json — file tay, UI chỉ đọc) */
  budgets: Array<UsageLimit & { usedTokens: number; pct: number; remainingTokens: number }>;
  /** Tổng đã dùng theo provider trong 5h + tuần */
  providers: Array<{ provider: string; req: number; tokens5h: number; tokensWeek: number }>;
  error?: string;
}

/** Trạng thái limit + usage đo từ DB sống; nếu máy không có DB sống thì usage = 0. */
function status(): StatusResp {
  const limits = loadLimits();
  let db = null;
  try {
    if (findSource('live')) db = openSource('live');
  } catch {
    db = null;
  }
  const budgets = limits.map((l) => {
    const usedTokens = db ? usageForLimit(db, l, DEFAULT_TZ) : 0;
    const pct = l.limitTokens > 0 ? Math.round((usedTokens / l.limitTokens) * 1000) / 10 : 0;
    return { ...l, usedTokens, pct, remainingTokens: Math.max(0, l.limitTokens - usedTokens) };
  });
  return { budgets, providers: db ? usageByProvider(db, DEFAULT_TZ) : [] };
}

export async function GET(): Promise<Response> {
  try {
    return Response.json(status());
  } catch (e) {
    return Response.json({ limits: [], providers: [], error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

/** Thêm/cập nhật một giới hạn (upsert theo id; thiếu id thì sinh từ provider). */
export async function POST(req: NextRequest): Promise<Response> {
  try {
    const b = (await req.json()) as Record<string, unknown>;
    const provider = typeof b.provider === 'string' ? b.provider.trim() : '';
    const pattern = typeof b.pattern === 'string' ? b.pattern.trim().toLowerCase() : '';
    const period = isValidPeriod(b.period) ? b.period : 'day';
    const limitTokens = Math.round(Number(b.limitTokens));
    if (!provider || !pattern || !Number.isFinite(limitTokens) || limitTokens <= 0) {
      return Response.json({ error: 'Cần provider, pattern và limitTokens > 0' }, { status: 400 });
    }
    const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim() : slugify(provider);
    const next: UsageLimit[] = [
      ...loadLimits().filter((l) => l.id !== id),
      { id, provider, pattern, period, limitTokens },
    ].sort((a, b) => a.provider.localeCompare(b.provider));
    saveLimits(next);
    return Response.json(status());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 });
  }
}

export async function DELETE(req: NextRequest): Promise<Response> {
  try {
    const id = req.nextUrl.searchParams.get('id');
    if (!id) return Response.json({ error: 'Thiếu id' }, { status: 400 });
    saveLimits(loadLimits().filter((l) => l.id !== id));
    return Response.json(status());
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

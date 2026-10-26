import type { NextRequest } from 'next/server';
import { usageTimeline } from '@/lib/queries';
import type { TimelineOpts, TimelineWindow } from '@/lib/queries';
import { findSource, openSource } from '@/lib/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const WINDOWS: TimelineWindow[] = ['today', '7d', '30d', '90d', 'all'];

function parseWindow(w: string | null, days: string | null): TimelineOpts {
  // '24h' giữ lại cho link cũ — ý nghĩa giờ đây là "Hôm nay"
  if (w === 'today' || w === '24h') return { mode: 'hour', count: 24, todayOnly: true };
  const tag = (WINDOWS.includes(w as TimelineWindow) ? w : null) as TimelineWindow | null;
  if (tag === '7d') return { mode: 'day', count: 7 };
  if (tag === '30d') return { mode: 'day', count: 30 };
  if (tag === '90d') return { mode: 'day', count: 90 };
  if (tag === 'all') return { mode: 'day', count: -1 };
  const n = Number(days ?? '30');
  return { mode: 'day', count: Number.isFinite(n) && n > 0 ? Math.round(n) : 30 };
}

export async function GET(req: NextRequest): Promise<Response> {
  const sp = req.nextUrl.searchParams;
  const source = sp.get('source') ?? 'live';
  const opts = parseWindow(sp.get('window'), sp.get('days'));

  if (!findSource(source)) {
    return Response.json({ error: `Nguồn không tồn tại: ${source}`, days: [] }, { status: 404 });
  }

  try {
    const db = openSource(source);
    const rows = usageTimeline(db, { ...opts, tz: process.env.APP_TZ });
    return Response.json({ days: rows, tz: process.env.APP_TZ || 'Asia/Ho_Chi_Minh', window: opts.mode === 'hour' ? 'today' : opts.count < 0 ? 'all' : `${opts.count}d` });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : String(e), days: [] }, { status: 500 });
  }
}

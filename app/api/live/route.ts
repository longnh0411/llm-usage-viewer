import type { NextRequest } from 'next/server';
import { getLiveFeed } from '@/lib/queries';
import { findSource, openSource } from '@/lib/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Feed realtime token/s của 1 phiên — poll mỗi giây từ slide-over drawer. */
export async function GET(req: NextRequest): Promise<Response> {
  const sp = req.nextUrl.searchParams;
  const source = sp.get('source') ?? 'live';
  const id = sp.get('id');

  const known = findSource(source);
  if (!known) {
    return Response.json({ error: `Nguồn không tồn tại: ${source}` }, { status: 404 });
  }

  // chỉ nguồn live ghi được theo giây — snapshot 10 phút/lần, claude cache theo jsonl
  if (known.kind !== 'live') {
    return Response.json({
      live: false,
      reason:
        known.kind === 'snapshot'
          ? ' Snapshot máy khác — dữ liệu cập nhật 10 phút/lần, không có feed theo giây.'
          : 'Nguồn Claude đã cache khi jsonl đổi — không có feed theo giây.',
      running: false,
      totals: null,
      buckets: [],
      latest: null,
    });
  }

  try {
    const db = openSource(source);
    const feed = getLiveFeed(db, id ?? '');
    return Response.json(feed);
  } catch (e) {
    return Response.json(
      {
        live: false,
        error: e instanceof Error ? e.message : String(e),
        running: false,
        totals: null,
        buckets: [],
        latest: null,
      },
      { status: 500 },
    );
  }
}

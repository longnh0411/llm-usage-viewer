import type { NextRequest } from 'next/server';
import { getSessionContext, getSessionContextWindow } from '@/lib/queries';
import { findSource, openSource } from '@/lib/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const UNAVAILABLE = (reason: string) => ({
  available: false,
  reason,
  moreOlder: false,
  oldestSeq: null,
  messages: [],
});

/** Transcript (context) của 1 phiên — chỉ nguồn live có bảng message/part. */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const sp = req.nextUrl.searchParams;
  const source = sp.get('source') ?? 'live';
  const limit = Number(sp.get('limit') ?? 40);
  const before = sp.get('before') !== null ? Number(sp.get('before')) : undefined;

  const known = findSource(source);
  if (!known) {
    return Response.json({ error: `Nguồn không tồn tại: ${source}` }, { status: 404 });
  }

  // context window đo được cho mọi nguồn có model_usage (live/snapshot/claude) — mở DB trước
  let windowInfo: Awaited<ReturnType<typeof getSessionContextWindow>> = null;
  try {
    const db = openSource(source);
    windowInfo = getSessionContextWindow(db, id);
  } catch {
    windowInfo = null;
  }

  if (known.kind !== 'live') {
    return Response.json({
      ...UNAVAILABLE(
        known.kind === 'snapshot'
          ? 'Snapshot không chụp nội dung chat — context chỉ xem được với nguồn live của máy sở hữu DB.'
          : 'Cache gọn 3 bảng của Claude không gồm nội dung chat.',
      ),
      window: windowInfo,
    });
  }

  try {
    const db = openSource(source);
    const context = getSessionContext(db, id, Number.isFinite(limit) ? limit : 40, before);
    return Response.json({ ...context, window: context.available ? windowInfo : null });
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Session không tồn tại')) {
      return Response.json({ error: e.message }, { status: 404 });
    }
    return Response.json({ ...UNAVAILABLE('Lỗi đọc context'), error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

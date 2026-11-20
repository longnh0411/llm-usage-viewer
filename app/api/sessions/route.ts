import type { NextRequest } from 'next/server';
import { listSessions } from '@/lib/queries';
import { findSource, openSource } from '@/lib/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest): Promise<Response> {
  const sp = req.nextUrl.searchParams;
  const source = sp.get('source') ?? 'live';

  const known = findSource(source);
  if (!known) {
    return Response.json({ error: `Nguồn không tồn tại: ${source}`, sessions: [] }, { status: 404 });
  }

  try {
    const db = openSource(source);
    // chỉ chạy khi bật env (dev: test skeleton loading)
    const slow = Number(process.env.DEBUG_SLOW_API_MS ?? 0);
    if (slow > 0) await new Promise((r) => setTimeout(r, slow));
    const fromStr = sp.get('from');
    const { sessions, hiddenEmpty } = listSessions(db, {
      q: sp.get('q') ?? undefined,
      from: fromStr ? Date.parse(fromStr) : undefined,
      includeSub: sp.get('sub') === '1',
    });
    return Response.json({ sessions, hiddenEmpty });
  } catch (e) {
    return Response.json(
      { error: e instanceof Error ? e.message : String(e), sessions: [] },
      { status: 500 },
    );
  }
}

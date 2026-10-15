import type { NextRequest } from 'next/server';
import { getSessionDetail } from '@/lib/queries';
import { findSource, openSource } from '@/lib/sources';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const source = req.nextUrl.searchParams.get('source') ?? 'live';

  const known = findSource(source);
  if (!known) {
    return Response.json({ error: `Nguồn không tồn tại: ${source}` }, { status: 404 });
  }

  try {
    const db = openSource(source);
    const detail = getSessionDetail(db, id);
    return Response.json({ detail, sourceLabel: known.label });
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('Session không tồn tại')) {
      return Response.json({ error: e.message }, { status: 404 });
    }
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

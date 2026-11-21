import { cookies } from 'next/headers';
import { AUTH_COOKIE_NAME } from '@/lib/router/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(): Promise<Response> {
  const store = await cookies();
  store.delete(AUTH_COOKIE_NAME);
  return Response.json({ success: true }, { headers: { 'Cache-Control': 'no-store' } });
}

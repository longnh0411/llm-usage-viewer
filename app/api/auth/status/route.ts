import { cookies } from 'next/headers';
import { AUTH_COOKIE_NAME, hasCustomPassword, verifyAuthToken } from '@/lib/router/auth/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  const store = await cookies();
  const token = store.get(AUTH_COOKIE_NAME)?.value;
  const authenticated = await verifyAuthToken(token);
  return Response.json(
    { authenticated, hasCustomPassword: hasCustomPassword() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

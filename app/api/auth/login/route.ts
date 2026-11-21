import { cookies } from 'next/headers';
import {
  AUTH_COOKIE_MAX_AGE,
  AUTH_COOKIE_NAME,
  createAuthToken,
  shouldUseSecureCookie,
  verifyPassword,
} from '@/lib/router/auth/session';
import { checkLock, getClientIp, recordFail, recordSuccess } from '@/lib/router/auth/login-limiter';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(request: Request): Promise<Response> {
  const ip = getClientIp(request);

  const lock = checkLock(ip);
  if (lock.locked) {
    return Response.json(
      { error: `Quá nhiều lần thử sai. Thử lại sau ${lock.retryAfter}s.` },
      { status: 429, headers: { ...NO_STORE, 'Retry-After': String(lock.retryAfter) } },
    );
  }

  let password = '';
  try {
    const body = (await request.json()) as { password?: string };
    password = typeof body.password === 'string' ? body.password : '';
  } catch {
    return Response.json({ error: 'Body không hợp lệ' }, { status: 400, headers: NO_STORE });
  }

  if (!(await verifyPassword(password))) {
    const { remainingBeforeLock } = recordFail(ip);
    return Response.json(
      { error: `Mật khẩu sai. Còn ${remainingBeforeLock} lần trước khi khóa.`, remainingBeforeLock },
      { status: 401, headers: NO_STORE },
    );
  }

  recordSuccess(ip);

  const token = await createAuthToken();
  const store = await cookies();
  store.set(AUTH_COOKIE_NAME, token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: 'lax',
    path: '/',
    maxAge: AUTH_COOKIE_MAX_AGE,
  });

  return Response.json({ success: true }, { headers: NO_STORE });
}

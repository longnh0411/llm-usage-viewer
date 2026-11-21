/**
 * Bảo vệ dashboard bằng JWT cookie — port từ 9Router (src/dashboardGuard.js).
 *
 * Nguyên tắc:
 * - `/api/v1/*` (router proxy) và `/api/auth/*` luôn mở — CLI gọi vào đây
 *   bằng API key riêng, không dùng cookie dashboard.
 * - `/api/*` còn lại (đọc session, ghi provider key…) cần đăng nhập.
 * - Trang dashboard (`/`) cần đăng nhập, không thì chuyển tới `/login`.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { AUTH_COOKIE_NAME, verifyAuthToken } from '@/lib/router/auth/session';

const PUBLIC_PREFIXES = ['/api/v1', '/api/v1beta', '/api/auth', '/login', '/_next', '/favicon.ico', '/icons', '/manifest.webmanifest', '/icon.png'];

function isPublic(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export async function proxy(request: NextRequest): Promise<NextResponse> {
  const { pathname } = request.nextUrl;

  if (isPublic(pathname)) return NextResponse.next();

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value;
  const authenticated = await verifyAuthToken(token);

  if (authenticated) return NextResponse.next();

  // API trả 401 JSON, trang web chuyển hướng tới form login.
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const loginUrl = new URL('/login', request.url);
  loginUrl.searchParams.set('next', pathname);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};

/**
 * Guard đăng nhập cho SPA — thay `proxy.ts` của bản Next.js (chặn ở server).
 * Bản Vite tĩnh không có server-side guard nên:
 * - mọi response 401 từ API (trừ /api/auth) → chuyển hướng /login
 * - boot: chưa đăng nhập mà đang ở trang khác /login → chuyển hướng /login
 */

/** Endpoint luôn mở: /api/auth/* (login/logout/status), /api/v1/* (CLI gọi bằng API key). */
const PUBLIC_API = ['/api/auth', '/api/v1'];

function isPublic(pathname: string): boolean {
  return PUBLIC_API.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

export function toLogin(): void {
  if (window.location.pathname === '/login') return;
  const next = window.location.pathname + window.location.search;
  window.location.replace(`/login?next=${encodeURIComponent(next)}`);
}

/** Bọc fetch: 401 (trừ endpoint public) → sang trang login. */
const rawFetch = window.fetch.bind(window);

window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const res = await rawFetch(input as RequestInfo, init);
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (res.status === 401 && !isPublic(new URL(url, window.location.origin).pathname)) {
    toLogin();
  }
  return res;
};

export async function isAuthenticated(): Promise<boolean> {
  try {
    const r = await rawFetch('/api/auth/status');
    const d = (await r.json()) as { authenticated?: boolean };
    return !!d.authenticated;
  } catch {
    return false;
  }
}

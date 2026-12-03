import { useSyncExternalStore } from 'react';

/**
 * Shim điều hướng thay cho `next/navigation` + `next/link` trong SPA tĩnh:
 * - `usePathname()`   : pathname hiện tại, cập nhật qua popstate / push/replace của shim
 * - `navigate(path)`  : load lại trang đầy đủ (tương đương <a href>)
 * - `useRouter()`     : push/replace → history API + báo React render lại; back() → history.back()
 * - `useSearchParams()` : query string hiện tại (đọc khi mount — đủ cho trang login)
 */

let current = typeof window === 'undefined' ? '/' : window.location.pathname;
const listeners = new Set<() => void>();

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function notify() {
  current = window.location.pathname;
  for (const l of listeners) l();
}

window.addEventListener('popstate', notify);

export function usePathname(): string {
  return useSyncExternalStore(subscribe, () => current);
}

export function navigate(path: string) {
  window.location.assign(path);
}

export function useRouter() {
  return {
    push(path: string) {
      history.pushState(null, '', path);
      notify();
    },
    replace(path: string) {
      history.replaceState(null, '', path);
      notify();
    },
    back() {
      history.back();
    },
    refresh() {
      /* dữ liệu fetch client-side theo mount — không cần reload */
    },
  };
}

export function useSearchParams(): URLSearchParams {
  return new URLSearchParams(window.location.search);
}

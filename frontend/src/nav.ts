import { useSyncExternalStore } from 'react';

/**
 * Shim điều hướng thay cho `next/navigation` + `next/link` trong SPA tĩnh:
 * `usePathname()` trả pathname hiện tại, cập nhật qua popstate / push/replace.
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

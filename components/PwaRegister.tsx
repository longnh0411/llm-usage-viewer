'use client';

import { useEffect } from 'react';

/**
 * Đăng ký service worker + auto-update:
 * bản mới cài xong (skipWaiting) → controllerchange → reload đúng 1 lần.
 * CHỈ chạy ở production — dev (chunk không hash bất biến) bị cache-first giữ JS cũ,
 * nên ở dev phải unregister + dọn hết cache để không "ghost bundle".
 */
export function PwaRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const cleanup = async () => {
      const regs = await navigator.serviceWorker.getRegistrations();
      for (const r of regs) await r.unregister();
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    };

    if (process.env.NODE_ENV !== 'production') {
      void cleanup().catch(() => {});
      return;
    }

    let reloading = false;

    const onControllerChange = () => {
      if (reloading) return;
      reloading = true;
      // bản SW mới đã điều khiển trang → nạp lại để dùng chunk mới
      window.location.reload();
    };

    navigator.serviceWorker.addEventListener('controllerchange', onControllerChange);

    navigator.serviceWorker.register('/sw.js').catch(() => {
      // offline là tính năng phụ — không phá app nếu đăng ký lỗi
    });

    return () => {
      navigator.serviceWorker.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  return null;
}

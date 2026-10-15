'use client';

import { useEffect } from 'react';

/**
 * Đăng ký service worker + auto-update:
 * bản mới cài xong (skipWaiting) → controllerchange → reload đúng 1 lần.
 */
export function PwaRegister() {
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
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

/**
 * Next.js startup hook: tạo snapshot đầu tiên + định kỳ 10 phút về bridge folder,
 * để máy khác (via Syncthing) luôn có bản sqlite hợp lệ của máy này.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  try {
    const { snapshotAtBoot } = await import('./lib/snapshot');
    void snapshotAtBoot();
    const { takeSnapshot } = await import('./lib/snapshot');
    const timer = setInterval(() => {
      void takeSnapshot().catch(() => {});
    }, 10 * 60 * 1000);
    timer.unref?.();
  } catch {
    // snapshot là tính năng phụ — không phá app nếu lỗi
  }
}

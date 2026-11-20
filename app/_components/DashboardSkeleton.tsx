'use client';

import { SkeletonBlock } from '@/app/_components/SkeletonBlock';

/** Skeleton lúc app vừa mở (chưa có danh sách nguồn) — thay cho cảnh báo "không tìm thấy DB". */
export function DashboardSkeleton() {
  return (
    <div className="space-y-6" data-purpose="dashboard-skeleton">
      <div className="glass rounded-2xl p-2.5 h-[58px]">
        <SkeletonBlock className="h-full w-full" />
      </div>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="glass rounded-2xl p-4 h-[112px]">
            <SkeletonBlock className="h-full w-full" />
          </div>
        ))}
      </div>
      <div className="glass rounded-2xl p-5 h-[330px]">
        <SkeletonBlock className="h-full w-full" />
      </div>
    </div>
  );
}

/** Skeleton danh sách session đang tải. */
export function SessionListSkeleton({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-2.5" data-purpose="session-list-skeleton">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="glass rounded-2xl p-4 h-[86px]">
          <SkeletonBlock className="h-full w-full" />
        </div>
      ))}
    </div>
  );
}

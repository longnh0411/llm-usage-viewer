'use client';

/** Khối skeleton pulse dùng chung (motion-safe: giảm chuyển động thì tĩnh). */
export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-block motion-safe:animate-pulse rounded-md bg-zinc-200/80 dark:bg-zinc-800/80 ${className}`}
    />
  );
}

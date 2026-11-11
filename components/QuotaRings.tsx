'use client';

/**
 * Vòng donut hạn mức quanh logo provider. Khi provider có cả cửa sổ 5 giờ và tuần
 * thì vẽ 2 vòng đồng tâm: vòng ngoài = 5 giờ, vòng trong = tuần.
 */
const OUTER_R = 20;
const OUTER_C = 2 * Math.PI * OUTER_R;
const INNER_R = 14;
const INNER_C = 2 * Math.PI * INNER_R;

const clamp = (pct: number): number => Math.min(100, Math.max(0, pct));
const ringColor = (pct: number): string => (pct >= 80 ? '#ef4444' : pct >= 60 ? '#f59e0b' : '#10b981');

export function QuotaRings({ outerPct, innerPct }: { outerPct: number; innerPct?: number | null }) {
  const outer = clamp(outerPct);
  const inner = innerPct == null ? null : clamp(innerPct);

  return (
    <svg viewBox="0 0 48 48" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" aria-hidden>
      <circle cx="24" cy="24" r={OUTER_R} fill="none" strokeWidth="5" stroke="#ffffff" />
      {outer > 0 ? (
        <circle
          cx="24"
          cy="24"
          r={OUTER_R}
          fill="none"
          stroke={ringColor(outer)}
          strokeWidth="5"
          strokeLinecap="round"
          strokeDasharray={`${(outer / 100) * OUTER_C} ${OUTER_C}`}
        />
      ) : null}

      {inner !== null ? (
        <>
          <circle cx="24" cy="24" r={INNER_R} fill="none" strokeWidth="3.5" stroke="#ffffff" />
          {inner > 0 ? (
            <circle
              cx="24"
              cy="24"
              r={INNER_R}
              fill="none"
              stroke={ringColor(inner)}
              strokeWidth="3.5"
              strokeLinecap="round"
              strokeDasharray={`${(inner / 100) * INNER_C} ${INNER_C}`}
            />
          ) : null}
        </>
      ) : null}
    </svg>
  );
}

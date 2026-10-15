'use client';

import type { Usage } from '@/lib/types';
import { fmtExact, fmtInt, fmtTokens } from '@/lib/format';

export function StatCard({
  label,
  value,
  hint,
  accent = 'default',
}: {
  label: string;
  value: string;
  hint?: string;
  accent?: 'default' | 'emerald' | 'amber' | 'sky' | 'violet';
}) {
  const accents: Record<string, string> = {
    default: 'text-zinc-900 dark:text-zinc-100',
    emerald: 'text-emerald-600 dark:text-emerald-400',
    amber: 'text-amber-600 dark:text-amber-400',
    sky: 'text-sky-600 dark:text-sky-400',
    violet: 'text-violet-600 dark:text-violet-400',
  };
  return (
    <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
        {label}
      </div>
      <div className={`mt-1 font-mono text-xl font-semibold tabular-nums ${accents[accent]}`} title={hint}>
        {value}
      </div>
      {hint ? (
        <div className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400" title={hint}>
          {hint}
        </div>
      ) : null}
    </div>
  );
}

/** 4 thẻ token chính + thanh tỉ lệ fresh vs cache trong tổng input. */
export function UsageCards({ totals, note }: { totals: Usage; note?: string }) {
  const fresh = Math.max(0, totals.inputTokens - totals.cacheRead);
  const freshPct = totals.inputTokens > 0 ? (fresh / totals.inputTokens) * 100 : 0;
  const cachePct = totals.inputTokens > 0 ? 100 - freshPct : 0;

  return (
    <div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <StatCard
          label="In mới (fresh)"
          value={fmtTokens(fresh)}
          hint={fmtExact(fresh) + ' — input không được serve từ cache'}
          accent="emerald"
        />
        <StatCard
          label="Cache đọc"
          value={fmtTokens(totals.cacheRead)}
          hint={fmtExact(totals.cacheRead) + ' — phần context serve từ prompt cache'}
          accent="amber"
        />
        <StatCard
          label="Output"
          value={fmtTokens(totals.outputTokens)}
          hint={fmtExact(totals.outputTokens)}
          accent="sky"
        />
        <StatCard
          label="Reasoning"
          value={fmtTokens(totals.reasoningTokens)}
          hint={fmtExact(totals.reasoningTokens)}
          accent="violet"
        />
        <StatCard
          label="Request / Tool calls"
          value={`${fmtInt(totals.reqCount)} / ${fmtInt(totals.toolCalls)}`}
          hint={`Tổng input thô: ${fmtExact(totals.inputTokens)} · cache ghi: ${fmtTokens(totals.cacheWrite)}`}
        />
      </div>
      {totals.inputTokens > 0 ? (
        <div className="mt-3">
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
            <div className="bg-emerald-500" style={{ width: `${freshPct}%` }} />
            <div className="bg-amber-400" style={{ width: `${cachePct}%` }} />
          </div>
          <div className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
            Trong tổng input: {freshPct.toFixed(0)}% đọc mới (xanh) · {cachePct.toFixed(0)}% từ cache (vàng)
          </div>
        </div>
      ) : null}
      {note ? <div className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">{note}</div> : null}
    </div>
  );
}

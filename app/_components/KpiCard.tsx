'use client';

import type { ReactNode } from 'react';
import { useCountUp } from '@/app/_components/useCountUp';
import { fmtSplit } from '@/lib/format';

const KPI_ACCENTS: Record<string, { line: string; chipBg: string; value: string }> = {
  emerald: {
    line: 'from-emerald-500/40 via-emerald-400 to-transparent',
    chipBg: 'bg-emerald-500/10',
    value: 'text-accent-emerald',
  },
  amber: {
    line: 'from-amber-500/40 via-amber-400 to-transparent',
    chipBg: 'bg-amber-500/10',
    value: 'text-accent-amber',
  },
  cyan: {
    line: 'from-cyan-500/40 via-cyan-400 to-transparent',
    chipBg: 'bg-cyan-500/10',
    value: 'text-accent-cyan',
  },
  violet: {
    line: 'from-violet-500/40 via-violet-400 to-transparent',
    chipBg: 'bg-violet-500/10',
    value: 'text-accent-violetbright',
  },
  plain: {
    line: 'from-obsidian-700 via-obsidian-700 to-transparent',
    chipBg: 'bg-obsidian-800',
    value: 'text-obsidian-text',
  },
};

export function KpiCard({
  label,
  accent,
  icon,
  cap,
  value,
  ready,
}: {
  label: string;
  accent: string;
  icon: ReactNode;
  cap: string;
  value: number;
  ready: boolean;
}) {
  const a = KPI_ACCENTS[accent] ?? KPI_ACCENTS.plain;
  const shown = useCountUp(value);
  const parsed = ready ? fmtSplit(shown) : { num: '—', unit: '' };
  return (
    <div className="glass-strong glass-hover rounded-2xl p-4 relative overflow-hidden group transition-all shadow-2xl">
      <div className={`absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r ${a.line}`} />
      <div className="flex items-center justify-between text-obsidian-muted mb-2">
        <span className="text-xs font-medium tracking-wide uppercase">{label}</span>
        <span className={`p-1 rounded ${a.chipBg}`}>{icon}</span>
      </div>
      <div className={`text-2xl font-bold font-mono tracking-tight ${a.value}`}>
        {parsed.num}
        {parsed.unit ? <span className="text-base font-normal"> {parsed.unit}</span> : null}
      </div>
      <p className="text-[11px] text-obsidian-muted mt-1 truncate" title={cap}>
        {cap}
      </p>
    </div>
  );
}

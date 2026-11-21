'use client';

import { KeyRound } from 'lucide-react';
import { buildMeters, barColor, clamp, pctLabel, useQuotaSnapshot } from '@/app/_components/quota-meters';
import type { Meter, MeterRow } from '@/app/_components/quota-meters';

function MeterLine({ row }: { row: MeterRow }) {
  const pct = clamp(row.pct);
  return (
    <div className="flex items-center gap-2">
      <span className="w-10 shrink-0 font-mono text-[10px] text-obsidian-muted">{row.label}</span>
      <div className="h-2 flex-1 overflow-hidden rounded-full bg-obsidian-800">
        <div
          className="h-full rounded-full transition-[width] duration-500"
          style={{ width: `${pct}%`, backgroundColor: barColor(pct) }}
        />
      </div>
      <span className="w-9 shrink-0 text-right font-mono text-[10px] font-semibold text-obsidian-text">{pctLabel(row.pct)}</span>
    </div>
  );
}

function QuotaCard({ meter }: { meter: Meter }) {
  const avatarBg = meter.id === 'ollama' ? 'bg-obsidian-950' : 'bg-black';
  return (
    <article className="glass-strong glass-hover rounded-2xl p-4 shadow-2xl">
      <div className="flex items-center gap-3">
        <span className={`grid h-16 w-16 shrink-0 place-items-center rounded-full ${avatarBg} ring-1 ring-obsidian-border`}>
          {meter.logo}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className="truncate text-sm font-semibold text-obsidian-text">{meter.name}</span>
            {meter.foot ? (
              <span className="max-w-24 shrink-0 truncate font-mono text-[10px] text-obsidian-muted">{meter.foot}</span>
            ) : null}
          </div>
          <div className="mt-2 space-y-1.5">
            {meter.rows.map((row) => (
              <MeterLine key={row.label} row={row} />
            ))}
          </div>
        </div>
      </div>
    </article>
  );
}

/** 4 card hạn mức provider nằm trong content, mỗi card có avatar tròn + dòng 5h / W. */
export function QuotaCards({ onOpenSettings }: { onOpenSettings?: () => void }) {
  const snap = useQuotaSnapshot();
  const meters = buildMeters(snap);

  return (
    <section aria-label="Hạn mức provider" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-lg">📊</span>
          <h2 className="text-base font-bold tracking-tight text-obsidian-text">Hạn mức provider</h2>
        </div>
        <button
          onClick={onOpenSettings}
          title="Cấu hình API key"
          className="glass-thin inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 py-1.5 text-xs text-obsidian-text transition-colors hover:bg-white/10"
        >
          <KeyRound className="h-3.5 w-3.5 text-amber-400" />
          <span>Cấu hình API key</span>
        </button>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {meters.map((meter) => (
          <QuotaCard key={meter.id} meter={meter} />
        ))}
      </div>
    </section>
  );
}

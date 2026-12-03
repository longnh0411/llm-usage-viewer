'use client';

import { useState } from 'react';
import { Gauge } from 'lucide-react';
import {
  barColor,
  buildMeters,
  clamp,
  pctLabel,
  useQuotaSnapshot,
} from '@/app/_components/quota-meters';

/**
 * Thanh hạn mức provider trên thanh menu (header).
 *
 * Mỗi provider = 1 pill nhỏ: logo + % đã dùng (mức cao nhất trong các
 * dòng 5h/Tuần) + thanh progress mảnh. Bấm vào → mở popup chi tiết.
 */
export function QuotaStrip() {
  const [open, setOpen] = useState(false);
  const snap = useQuotaSnapshot();
  const meters = buildMeters(snap);

  return (
    <div className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        title="Hạn mức provider"
        aria-label="Hạn mức provider"
        className="glass-thin flex cursor-pointer items-center gap-3 rounded-full px-3.5 py-2 transition-colors hover:bg-white/10"
      >
        <Gauge className="h-4 w-4 shrink-0 text-obsidian-muted" />
        <span className="hidden items-center gap-4 sm:flex">
          {meters.map((m) => {
            const pct = clamp(m.rows.reduce((max, r) => Math.max(max, r.pct), 0));
            return (
              <span key={m.id} className="flex items-center gap-2" title={`${m.name} — ${pctLabel(pct)}`}>
                <span className="h-6 w-6 shrink-0 overflow-hidden rounded-full">{m.mediumLogo}</span>
                <span className="h-1.5 w-12 overflow-hidden rounded-full bg-obsidian-800">
                  <span
                    className="block h-full rounded-full transition-[width] duration-500"
                    style={{ width: `${pct}%`, backgroundColor: barColor(pct) }}
                  />
                </span>
                <span className="w-11 text-right font-mono text-xs font-semibold text-obsidian-text">{pctLabel(pct)}</span>
              </span>
            );
          })}
        </span>
        <span className="font-mono text-xs text-obsidian-muted sm:hidden">Hạn mức</span>
      </button>

      {open ? (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} aria-hidden />
          <div className="absolute right-0 top-full z-50 mt-2 w-72 overflow-hidden rounded-xl border border-obsidian-border bg-obsidian-900/95 p-2 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)] backdrop-blur-2xl">
            <p className="px-1 pb-1.5 text-[11px] font-semibold text-obsidian-muted">Hạn mức provider</p>
            <div className="space-y-1.5">
              {meters.map((m) => (
                <div key={m.id} className="rounded-lg bg-obsidian-800/40 px-2 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-xs font-medium text-obsidian-text">{m.name}</span>
                    {m.foot ? (
                      <span className="shrink-0 truncate font-mono text-[10px] text-obsidian-muted">{m.foot}</span>
                    ) : null}
                  </div>
                  {m.rows.map((r) => (
                    <div key={r.label} className="mt-1 flex items-center gap-1.5">
                      <span className="w-9 shrink-0 font-mono text-[10px] text-obsidian-muted">{r.label}</span>
                      <span className="h-1 flex-1 overflow-hidden rounded-full bg-obsidian-700">
                        <span
                          className="block h-full rounded-full transition-[width] duration-500"
                          style={{ width: `${clamp(r.pct)}%`, backgroundColor: barColor(r.pct) }}
                        />
                      </span>
                      <span className="w-8 shrink-0 text-right font-mono text-[10px] font-semibold text-obsidian-text">
                        {pctLabel(r.pct)}
                      </span>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

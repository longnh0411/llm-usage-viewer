'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { KeyRound } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import type { OllamaQuotaSnapshot } from '@/lib/types-ollama';
import type { CommandCodeQuotaSnapshot } from '@/lib/types-commandcode';
import type { ZcodeQuotaSnapshot } from '@/lib/types-zcode';
import type { OpencodeFreeQuotaSnapshot } from '@/lib/types-opencode-quota';

const POLL_MS = 60_000;

interface MeterRow {
  label: string;
  pct: number;
}

interface Meter {
  id: string;
  name: string;
  logo: ReactNode;
  rows: MeterRow[];
  foot?: string;
}

interface Snapshot {
  ollama: OllamaQuotaSnapshot | null;
  commandcode: CommandCodeQuotaSnapshot | null;
  zcode: ZcodeQuotaSnapshot | null;
  opencode: OpencodeFreeQuotaSnapshot | null;
}

const clamp = (pct: number): number => Math.min(100, Math.max(0, pct));
const barColor = (pct: number): string => (pct >= 80 ? '#ef4444' : pct >= 60 ? '#f59e0b' : '#10b981');
const usd = (v: number): string => `$${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 0 })}`;
const pctLabel = (pct: number): string => {
  const c = clamp(pct);
  return `${c.toFixed(c > 0 && c < 10 ? 1 : 0)}%`;
};

function imgLogo(src: string): ReactNode {
  return <img src={src} alt="" className="h-10 w-10 rounded-full object-contain" />;
}

function ollamaLogo(): ReactNode {
  return (
    <span
      className="h-10 w-10 bg-obsidian-text"
      style={{
        WebkitMaskImage: 'url(/brands/ollama.svg)',
        maskImage: 'url(/brands/ollama.svg)',
        WebkitMaskSize: 'contain',
        maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat',
        maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center',
        maskPosition: 'center',
      }}
    />
  );
}

function ollamaMeter(d: OllamaQuotaSnapshot | null): Meter {
  const rows: MeterRow[] = [];
  let foot: string | undefined;

  if (!d) {
    foot = 'Đang tải…';
  } else if (!d.configured) {
    foot = 'Chưa có key';
  } else if (d.error) {
    foot = 'Lỗi';
  }

  if (d?.session) rows.push({ label: '5h', pct: d.session.usedPct });
  if (d?.weekly) rows.push({ label: 'Tuần', pct: d.weekly.usedPct });
  if (d?.credits && !d.session) {
    rows.push({ label: 'Credit', pct: 100 - (d.credits.pctRemaining ?? 0) });
    foot = `${usd(d.credits.remainingUsd)} / ${usd(d.credits.allowanceUsd)}`;
  }

  return { id: 'ollama', name: 'Ollama', logo: ollamaLogo(), rows, foot };
}

function commandCodeMeter(d: CommandCodeQuotaSnapshot | null): Meter {
  const rows: MeterRow[] = [];
  let foot: string | undefined;

  if (!d) {
    foot = 'Đang tải…';
  } else if (!d.configured) {
    foot = 'Chưa có key';
  } else if (d.error) {
    foot = 'Lỗi';
  } else if (d.limited === false) {
    foot = 'Unlimited';
  }

  if (d?.fiveHour) rows.push({ label: '5h', pct: d.fiveHour.pctUsed });
  if (d?.weekly) rows.push({ label: 'Tuần', pct: d.weekly.pctUsed });
  if (!rows.length && d?.monthly) rows.push({ label: 'Tháng', pct: d.monthly.pctUsed });

  if (d?.credits && d.credits.totalRemaining > 0) {
    foot = `Credit ${fmtInt(d.credits.totalRemaining)}`;
  }

  return { id: 'commandcode', name: 'Command Code', logo: imgLogo('/brands/commandcode.png'), rows, foot };
}

function shortZcodeTitle(title: string): string {
  const l = title.toLowerCase();
  if (l.includes('giờ')) return '5h';
  if (l.includes('tuần')) return 'Tuần';
  if (l.includes('tháng')) return 'Tháng';
  if (l.includes('ngày')) return 'Ngày';
  return title;
}

function zcodeMeter(d: ZcodeQuotaSnapshot | null): Meter {
  const rows: MeterRow[] = [];
  let foot: string | undefined;

  if (!d) {
    foot = 'Đang tải…';
  } else if (!d.configured) {
    foot = 'Chưa có key';
  } else if (d.error) {
    foot = 'Lỗi';
  } else if (d.level) {
    foot = d.level.toUpperCase();
  }

  for (const l of d?.limits ?? []) rows.push({ label: shortZcodeTitle(l.title), pct: l.pct });
  if (!rows.length && d?.pctUsed != null) rows.push({ label: 'Hạn mức', pct: d.pctUsed });

  return { id: 'zcode', name: 'ZCode', logo: imgLogo('/brands/zcode.png'), rows, foot };
}

function opencodeMeter(d: OpencodeFreeQuotaSnapshot | null): Meter {
  let foot: string | undefined;

  if (!d) {
    foot = 'Đang tải…';
  } else if (d.error) {
    foot = 'Lỗi';
  } else {
    foot = `${fmtInt(d.totalRequests ?? 0)} req`;
  }

  const peak = (d?.models ?? []).reduce((max, m) => Math.max(max, m.pctUsed), 0);
  return { id: 'opencode', name: 'OpenCode', logo: imgLogo('/brands/opencode.svg'), rows: [{ label: 'Ngày', pct: peak }], foot };
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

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
  const [snap, setSnap] = useState<Snapshot | null>(null);

  const load = useCallback(async (): Promise<void> => {
    const [ollama, commandcode, zcode, opencode] = await Promise.all([
      getJson<OllamaQuotaSnapshot>('/api/quota'),
      getJson<CommandCodeQuotaSnapshot>('/api/commandcode-quota'),
      getJson<ZcodeQuotaSnapshot>('/api/zcode-quota'),
      getJson<OpencodeFreeQuotaSnapshot>('/api/opencode-quota'),
    ]);
    setSnap({ ollama, commandcode, zcode, opencode });
  }, []);

  useEffect(() => {
    void load();
    const iv = setInterval(() => {
      if (!document.hidden) void load();
    }, POLL_MS);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  const meters: Meter[] = [
    ollamaMeter(snap?.ollama ?? null),
    commandCodeMeter(snap?.commandcode ?? null),
    zcodeMeter(snap?.zcode ?? null),
    opencodeMeter(snap?.opencode ?? null),
  ];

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

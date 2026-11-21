'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { fmtInt } from '@/lib/format';
import type { OllamaQuotaSnapshot } from '@/lib/types-ollama';
import type { CommandCodeQuotaSnapshot } from '@/lib/types-commandcode';
import type { ZcodeQuotaSnapshot } from '@/lib/types-zcode';
import type { OpencodeFreeQuotaSnapshot } from '@/lib/types-opencode-quota';

/**
 * Logic dùng chung cho phần hạn mức provider.
 *
 * Tách ra để header (thanh menu trên) và QuotaCards (khối trong content) dùng
 * chung một nguồn sự thật — tránh fetch trùng 4 endpoint quota 2 lần.
 */

export const QUOTA_POLL_MS = 60_000;

export interface MeterRow {
  label: string;
  pct: number;
}

export interface Meter {
  id: string;
  name: string;
  logo: ReactNode;
  /** logo ở kích thước nhỏ (16px) — dùng cho pill nhỏ. */
  smallLogo: ReactNode;
  /** logo ở kích thước vừa (24px) — dùng cho pill trên header. */
  mediumLogo: ReactNode;
  rows: MeterRow[];
  foot?: string;
}

export interface QuotaSnapshot {
  ollama: OllamaQuotaSnapshot | null;
  commandcode: CommandCodeQuotaSnapshot | null;
  zcode: ZcodeQuotaSnapshot | null;
  opencode: OpencodeFreeQuotaSnapshot | null;
}

export const clamp = (pct: number): number => Math.min(100, Math.max(0, pct));

export const barColor = (pct: number): string =>
  pct >= 80 ? '#ef4444' : pct >= 60 ? '#f59e0b' : '#10b981';

export const pctLabel = (pct: number): string => {
  const c = clamp(pct);
  return `${c.toFixed(c > 0 && c < 10 ? 1 : 0)}%`;
};

const usd = (v: number): string => `$${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 0 })}`;

function imgLogo(src: string, size = 'h-10 w-10'): ReactNode {
  return <img src={src} alt="" className={`${size} rounded-full object-contain`} />;
}

function ollamaLogo(size = 'h-10 w-10', invert = false): ReactNode {
  // Bản lớn dùng CSS mask + nền trắng (nền tối thì logo đen biến mất).
  // Bản nhỏ dùng <img> + filter invert để nổi trên nền tối.
  if (invert) {
    return <img src="/brands/ollama.svg" alt="" className={`${size} invert object-contain`} />;
  }
  return (
    <span
      className={`${size} bg-obsidian-text`}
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

export function ollamaMeter(d: OllamaQuotaSnapshot | null): Meter {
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

  return {
    id: 'ollama',
    name: 'Ollama',
    logo: ollamaLogo(),
    smallLogo: ollamaLogo('h-4 w-4', true),
    mediumLogo: ollamaLogo('h-6 w-6', true),
    rows,
    foot,
  };
}

export function commandCodeMeter(d: CommandCodeQuotaSnapshot | null): Meter {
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

  return {
    id: 'commandcode',
    name: 'Command Code',
    logo: imgLogo('/brands/commandcode.png'),
    smallLogo: imgLogo('/brands/commandcode.png', 'h-4 w-4'),
    mediumLogo: imgLogo('/brands/commandcode.png', 'h-6 w-6'),
    rows,
    foot,
  };
}

function shortZcodeTitle(title: string): string {
  const l = title.toLowerCase();
  if (l.includes('giờ')) return '5h';
  if (l.includes('tuần')) return 'Tuần';
  if (l.includes('tháng')) return 'Tháng';
  if (l.includes('ngày')) return 'Ngày';
  return title;
}

export function zcodeMeter(d: ZcodeQuotaSnapshot | null): Meter {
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

  return {
    id: 'zcode',
    name: 'ZCode',
    logo: imgLogo('/brands/zcode.png'),
    smallLogo: imgLogo('/brands/zcode.png', 'h-4 w-4'),
    mediumLogo: imgLogo('/brands/zcode.png', 'h-6 w-6'),
    rows,
    foot,
  };
}

export function opencodeMeter(d: OpencodeFreeQuotaSnapshot | null): Meter {
  let foot: string | undefined;

  if (!d) {
    foot = 'Đang tải…';
  } else if (d.error) {
    foot = 'Lỗi';
  } else {
    foot = `${fmtInt(d.totalRequests ?? 0)} req`;
  }

  const peak = (d?.models ?? []).reduce((max, m) => Math.max(max, m.pctUsed), 0);
  return {
    id: 'opencode',
    name: 'OpenCode',
    logo: imgLogo('/brands/opencode.svg'),
    smallLogo: imgLogo('/brands/opencode.svg', 'h-4 w-4'),
    mediumLogo: imgLogo('/brands/opencode.svg', 'h-6 w-6'),
    rows: [{ label: 'Ngày', pct: peak }],
    foot,
  };
}

/** Dựng 4 meter từ snapshot. */
export function buildMeters(snap: QuotaSnapshot | null): Meter[] {
  return [
    ollamaMeter(snap?.ollama ?? null),
    commandCodeMeter(snap?.commandcode ?? null),
    zcodeMeter(snap?.zcode ?? null),
    opencodeMeter(snap?.opencode ?? null),
  ];
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

/**
 * Hook dùng chung: tải 4 endpoint quota, poll mỗi 60s, chỉ poll khi tab focus.
 *
 * `enabled=false` → không fetch (dùng khi component không cần).
 */
export function useQuotaSnapshot(enabled = true): QuotaSnapshot | null {
  const [snap, setSnap] = useState<QuotaSnapshot | null>(null);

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
    if (!enabled) return;
    void load();
    const iv = setInterval(() => {
      if (!document.hidden) void load();
    }, QUOTA_POLL_MS);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load, enabled]);

  return snap;
}

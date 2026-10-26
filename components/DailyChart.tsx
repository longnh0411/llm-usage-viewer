'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3 } from 'lucide-react';
import type { DailyRow } from '@/lib/types-daily';
import { fmtInt, fmtTokens, fmtExact } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';

export interface DailyTotals {
  fresh: number;
  cache: number;
  out: number;
  reas: number;
  req: number;
  agent: number;
  calls: number;
  range: { from: string; to: string };
}

interface Props {
  source: string;
  win: string;
  nonce?: number;
  onTotals?: (t: DailyTotals) => void;
}

interface DailyResp {
  days: DailyRow[];
  tz?: string;
  error?: string;
}

export const WINDOW_LABELS: Record<string, string> = {
  today: 'Hôm nay',
  '24h': 'Hôm nay',
  '7d': '1 tuần',
  '30d': '1 tháng',
  '90d': '3 tháng',
  all: 'Tất cả',
};

/** key 'YYYY-MM-DD[ HH:00]' → 'dd-mm-yyyy[ HH:00]' (định dạng Việt) */
export const keyVi = (key: string): string => {
  const [d, t] = key.split(' ');
  const vi = `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  return t ? `${vi} ${t}` : vi;
};

/** formatter trục y: 58 M / 120 M — không đuôi ".0" rườm */
const axisFmt = (v: number): string => {
  if (v <= 0) return '0';
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    const s = m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m.toFixed(2);
    const t = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
    return t + ' M';
  }
  return fmtTokens(v);
};

const isHourly = (rows: DailyRow[]): boolean =>
  rows.length > 0 && rows[0].date.includes(' ');

interface PlotRow {
  key: string;
  label: string;
  total: number;
  reqCount: number;
  agentFreshIn: number;
}

export function DailyChart({ source, win, nonce, onTotals }: Props) {
  const [rows, setRows] = useState<DailyRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!source) return;
    let alive = true;
    setLoading(true);
    setError(null);
    fetch(`/api/daily?source=${encodeURIComponent(source)}&window=${win}`)
      .then((r) => r.json())
      .then((d: DailyResp) => {
        if (!alive) return;
        if (d.days) setRows(d.days);
        if (d.error) setError(d.error);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [source, win, nonce]);

  // trim đầu/cuối cột trống — data "nằm giữa" tận dụng khung
  const plot = useMemo<PlotRow[]>(() => {
    const sum = (r: DailyRow): number => r.freshIn + r.cacheRead + r.output + r.reasoning;
    let s = 0;
    let e = rows.length - 1;
    while (s < e && sum(rows[s]) === 0) s++;
    while (e > s && sum(rows[e]) === 0) e--;
    return rows.slice(s, e + 1).map((r) => ({
      key: r.date,
      label: isHourly(rows) ? r.date.slice(11, 13) + 'h' : keyVi(r.date).slice(0, 5),
      total: sum(r),
      reqCount: r.reqCount,
      agentFreshIn: r.agentFreshIn,
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  const summary = useMemo(
    () => ({
      fresh: rows.reduce((a, r) => a + r.freshIn, 0),
      cache: rows.reduce((a, r) => a + r.cacheRead, 0),
      out: rows.reduce((a, r) => a + r.output, 0),
      reas: rows.reduce((a, r) => a + r.reasoning, 0),
      req: rows.reduce((a, r) => a + r.reqCount, 0),
      agent: rows.reduce((a, r) => a + r.agentFreshIn, 0),
      calls: rows.reduce((a, r) => a + (r.toolCalls ?? 0), 0),
      range: { from: plot[0]?.key ?? '', to: plot[plot.length - 1]?.key ?? '' },
    }),
    [rows, plot],
  );
  useEffect(() => {
    onTotals?.(summary);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    summary.fresh,
    summary.cache,
    summary.out,
    summary.reas,
    summary.req,
    summary.agent,
    summary.calls,
    summary.range.from,
    summary.range.to,
  ]);

  const maxStack = Math.max(
    1,
    ...rows.map((r) => r.freshIn + r.cacheRead + r.output + r.reasoning),
  );
  // scale mịn: 1 / 1.2 / 1.5 / 2 / 2.5 / 3 / 4 / 5 / 6 / 8
  const mant = 10 ** Math.floor(Math.log10(maxStack));
  const niceMax = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8]
    .map((m) => m * mant)
    .find((v) => v >= maxStack) ?? maxStack;
  const hourly = isHourly(rows);
  const xInterval = Math.max(0, Math.ceil(plot.length / 11) - 1);
  const maxIdx = plot.reduce((mx, r, i) => (r.total > plot[mx].total ? i : mx), 0);

  return (
    <section
      className="bg-obsidian-900/80 rounded-xl border border-obsidian-border p-5"
      data-purpose="token-daily-chart"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-obsidian-border/80">
        <div className="flex items-center gap-2.5">
          <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
            <BarChart3 className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-obsidian-text tracking-wide">Token theo ngày</h2>
            <p className="text-xs text-obsidian-muted">
              Phân phối lượng token đã tiêu thụ theo chu kỳ {WINDOW_LABELS[win]?.toLowerCase() ?? ''}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-4 text-[11px] font-mono text-obsidian-muted">
          <div className="flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-sm bg-accent-violet" />
            <span>Total Processed (Input + Cache + Output)</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-cyan-400" />
            <span>Peak</span>
          </div>
        </div>
      </div>

      {error ? (
        <div className="mt-5 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-sm text-red-300">
          {error}
        </div>
      ) : loading && rows.length === 0 ? (
        <SkeletonBlock className="mt-5 h-64 w-full" />
      ) : (
        <div className="mt-5" style={{ width: '100%', height: 264 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={plot} margin={{ top: 10, right: 8, bottom: 0, left: 4 }} barCategoryGap="38%">
              <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="rgba(98, 114, 143, 0.3)" />
              <XAxis
                dataKey="label"
                interval={xInterval}
                tick={{ fontSize: 11, fill: '#62728f', fontFamily: 'var(--font-geist-mono)' }}
                tickLine={false}
                axisLine={{ stroke: 'rgba(98, 114, 143, 0.35)' }}
                minTickGap={0}
              />
              <YAxis
                ticks={[0, niceMax * 0.25, niceMax * 0.5, niceMax * 0.75, niceMax]}
                tickFormatter={(v: number) => axisFmt(v)}
                tick={{ fontSize: 11, fill: '#62728f', fontFamily: 'var(--font-geist-mono)' }}
                width={56}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(139, 92, 246, 0.09)' }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as PlotRow;
                  const isPeak = p.key === plot[maxIdx]?.key;
                  return (
                    <div
                      className={`pointer-events-none whitespace-nowrap px-2 py-1 rounded text-[11px] font-mono shadow-lg border ${
                        isPeak
                          ? 'bg-violet-950 border-violet-600 text-accent-violetbright'
                          : 'bg-obsidian-950 border-obsidian-border text-white'
                      }`}
                    >
                      {keyVi(p.key)}: {fmtTokens(p.total)}
                      {isPeak ? ' (Peak)' : ''}
                    </div>
                  );
                }}
              />
              <Bar dataKey="total" maxBarSize={14} radius={[3, 3, 0, 0]}>
                {plot.map((p, i) => (
                  <Cell
                    key={p.key}
                    fill={
                      i === maxIdx
                        ? '#a78bfa'
                        : `rgba(139, 92, 246, ${Math.min(0.92, 0.35 + 0.55 * (p.total / maxStack)).toFixed(2)})`
                    }
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </section>
  );
}

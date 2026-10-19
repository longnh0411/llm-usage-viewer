'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { DailyRow } from '@/lib/types-daily';
import { fmtInt, fmtTokens, fmtExact } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';

/** key 'YYYY-MM-DD[ HH:00]' → 'dd-mm-yyyy[ HH:00]' (định dạng Việt) */
const keyVi = (key: string): string => {
  const [d, t] = key.split(' ');
  const vi = `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  return t ? `${vi} ${t}` : vi;
};

export interface DailyTotals {
  fresh: number;
  cache: number;
  out: number;
  reas: number;
  req: number;
  agent: number;
  calls: number;
}

/** formatter trục y: 58 M / 120 M — không đuôi ".0" rườm */
const axisFmt = (v: number): string => {
  if (v <= 0) return '0';
  if (v >= 1_000_000) {
    const m = v / 1_000_000;
    const s = m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m.toFixed(2);
    // chỉ lột số 0 thập phân (120.0 → 120) — KHÔNG đụng phần nguyên (200 phải là 200 M!)
    const t = s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
    return t + ' M';
  }
  return fmtTokens(v);
};

interface Props {
  source: string;
  onTotals?: (t: DailyTotals) => void;
}

interface DailyResp {
  days: DailyRow[];
  tz?: string;
  error?: string;
}

const WINDOWS: { id: string; label: string; api: string }[] = [
  { id: '24h', label: '24 giờ', api: '24h' },
  { id: '7d', label: '1 tuần', api: '7d' },
  { id: '30d', label: '1 tháng', api: '30d' },
  { id: '90d', label: '3 tháng', api: '90d' },
  { id: 'all', label: 'Tất cả', api: 'all' },
];

const isHourly = (rows: DailyRow[]): boolean =>
  rows.length > 0 && rows[0].date.includes(' ');

interface PlotRow {
  key: string;
  /** Nhãn trục x gọn: giờ '14h' hoặc 'dd/MM' */
  label: string;
  total: number;
  reqCount: number;
  agentFreshIn: number;
}

export function DailyChart({ source, onTotals }: Props) {
  const [rows, setRows] = useState<DailyRow[]>([]);
  const [win, setWin] = useState('30d');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!source) return;
    let alive = true;
    setLoading(true);
    setError(null);
    const conf = WINDOWS.find((w) => w.id === win) ?? WINDOWS[2];
    fetch(`/api/daily?source=${encodeURIComponent(source)}&window=${conf.api}`)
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
  }, [source, win]);

  // trim đầu/cuối: cột trống ở mép bị bỏ để data "nằm giữa" tận dụng khung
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

  const totals = rows.reduce(
    (a, r) => ({
      fresh: a.fresh + r.freshIn,
      cache: a.cache + r.cacheRead,
      out: a.out + r.output,
      reas: a.reas + r.reasoning,
      req: a.req + r.reqCount,
      agent: a.agent + r.agentFreshIn,
      calls: a.calls + (r.toolCalls ?? 0),
    }),
    { fresh: 0, cache: 0, out: 0, reas: 0, req: 0, agent: 0, calls: 0 },
  );
  useEffect(() => {
    onTotals?.(totals);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [totals.fresh, totals.cache, totals.out, totals.reas, totals.req, totals.agent, totals.calls]);

  const hourly = isHourly(rows);
  const conf = WINDOWS.find((w) => w.id === win) ?? WINDOWS[2];
  // luôn fit 100% khung (không scroll ngang — trục y luôn hiển thị);
  // nhiều điểm thì bar tự mảnh lại
  const xInterval = Math.max(0, Math.ceil(plot.length / 11) - 1);

  const maxStack = Math.max(
    1,
    ...rows.map((r) => r.freshIn + r.cacheRead + r.output + r.reasoning),
  );
  // scale mịn: bước nhảy 1 / 1.2 / 1.5 / 2 / 2.5 / 3 / 4 / 5 / 6 / 8 — không nhảy 2.5x (250 → 500)
  const mant = 10 ** Math.floor(Math.log10(maxStack));
  const niceMax = [1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8]
    .map((m) => m * mant)
    .find((v) => v >= maxStack) ?? maxStack;

  return (
    <section className="mb-6 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold">📊 Token theo ngày</h2>
        <div className="flex items-center gap-3 text-xs text-zinc-500 dark:text-zinc-400">
          <div className="flex items-center gap-1">
            {WINDOWS.map((w) => (
              <button
                key={w.id}
                onClick={() => setWin(w.id)}
                title={w.label}
                className={`rounded-md px-2 py-0.5 transition-colors ${
                  win === w.id
                    ? 'bg-emerald-600 text-white'
                    : 'border border-zinc-300 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600 dark:bg-red-500/10 dark:text-red-300">
          {error}
        </div>
      ) : loading && rows.length === 0 ? (
        <SkeletonBlock className="h-60 w-full" />
      ) : (
        <>
          <div className="rounded-lg bg-zinc-50 pb-1 dark:bg-zinc-800/40">
            <div style={{ width: '100%', height: 250 }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={plot} margin={{ top: 12, right: 8, bottom: 4, left: 4 }} barCategoryGap="38%">
                  <CartesianGrid vertical={false} strokeDasharray="4 4" stroke="#71717a33" />
                  <XAxis
                    dataKey="label"
                    interval={xInterval}
                    tick={{ fontSize: 10, fill: '#a1a1aa' }}
                    tickLine={false}
                    axisLine={{ stroke: '#52525b55' }}
                    minTickGap={0}
                  />
                  <YAxis
                    ticks={[0, niceMax / 2, niceMax]}
                    tickFormatter={(v: number) => axisFmt(v)}
                    tick={{ fontSize: 10, fill: '#a1a1aa' }}
                    width={52}
                    tickLine={false}
                    axisLine={false}
                  />
                  <Tooltip
                    cursor={{ fill: 'rgba(139, 92, 246, 0.09)' }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null;
                      const p = payload[0].payload as PlotRow;
                      return (
                        <div className="pointer-events-none whitespace-nowrap rounded-lg border border-zinc-700 bg-zinc-900/95 px-3 py-2 text-[11px] leading-relaxed text-zinc-100 shadow-xl">
                          <div className="mb-0.5 font-semibold text-white">
                            {keyVi(p.key)}
                          </div>
                          <div>
                            <span className="text-zinc-400">Tổng: </span>
                            <span className="font-mono font-semibold text-violet-300">{fmtInt(p.total)}</span>
                            <span className="text-zinc-400"> token</span>
                          </div>
                          <div className="text-zinc-400">
                            {fmtInt(p.reqCount)} request
                            {p.agentFreshIn > 0 ? ` · agent ${fmtTokens(p.agentFreshIn)}` : ''}
                          </div>
                        </div>
                      );
                    }}
                  />
                  <Bar dataKey="total" fill="#8b5cf6" radius={[5, 5, 0, 0]} maxBarSize={12} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
          {plot.length > 0 && !hourly ? (
            <div className="mt-1 text-right text-[11px] text-zinc-500 dark:text-zinc-400">
              {keyVi(plot[0].key)} → {keyVi(plot[plot.length - 1].key)}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}

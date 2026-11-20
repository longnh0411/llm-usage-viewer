'use client';

import { useEffect, useMemo, useState } from 'react';
import { Activity, Gauge } from 'lucide-react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { LiveBucket, LiveFeed, Usage } from '@/lib/types';
import { fmtInt, fmtMs, fmtTokens } from '@/lib/format';
import { SkeletonBlock } from '@/app/_components/SkeletonBlock';

interface Props {
  sessionId: string | null;
  source: string;
  /** totals tĩnh từ /api/sessions/[id] — dùng cho nguồn non-live (không có feed 1s) */
  fallbackTotals?: Usage | null;
}

interface PlotRow {
  sec: number;
  label: string;
  total: number;
  fresh: number;
  gen: number;
  req: number;
}

interface LiveResp {
  live?: boolean;
  reason?: string;
  running?: boolean;
  totals?: LiveFeed['totals'];
  buckets?: LiveBucket[];
  latest?: LiveFeed['latest'];
  error?: string;
}

const timeOf = (sec: number): string =>
  new Date(sec * 1000).toLocaleTimeString('vi-VN', { hour12: false });

/** Widget realtime: token hoàn tất theo giây (60s) + tốc độ request mới nhất. Poll 1s. */
export function LiveTokens({ sessionId, source, fallbackTotals }: Props) {
  const [feed, setFeed] = useState<LiveResp | null>(null);

  useEffect(() => {
    setFeed(null);
    if (!sessionId) return;
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      fetch(`/api/live?source=${encodeURIComponent(source)}&id=${encodeURIComponent(sessionId)}`)
        .then((r) => r.json())
        .then((d: LiveResp) => {
          if (alive) setFeed(d);
        })
        .catch(() => {
          /* lỗi 1 hiệp — hiệp poll sau tựCreativeOp lại */
        });
    };
    load();
    const timer = setInterval(load, 1000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [sessionId, source]);

  const buckets = feed?.buckets ?? [];
  const plot = useMemo<PlotRow[]>(
    () =>
      buckets.map((b: LiveBucket) => ({
        sec: b.sec,
        label: timeOf(b.sec),
        total: b.fresh + b.gen,
        fresh: b.fresh,
        gen: b.gen,
        req: b.req,
      })),
    [buckets],
  );

  if (!sessionId) return null;

  if (feed === null) {
    return (
      <section className="glass-thin rounded-2xl p-4">
        <SkeletonBlock className="h-28 w-full" />
      </section>
    );
  }

  if (!feed.live) {
    const t = fallbackTotals;
    return (
      <section className="glass-thin rounded-2xl p-4">
        <div className="flex items-center gap-2 mb-3">
          <span className="p-1.5 rounded-lg bg-obsidian-800/70 border border-obsidian-border/60 text-obsidian-muted">
            <Gauge className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-obsidian-text tracking-wide">Tổng token phiên</h3>
            <p className="text-[11px] text-obsidian-muted">
              {feed.reason?.trim() ? feed.reason.trim() : 'Nguồn này không có feed theo giây'}
            </p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <Mini label="In mới" tone="text-accent-emerald" value={fmtTokens(Math.max(0, (t?.inputTokens ?? 0) - (t?.cacheRead ?? 0)))} />
          <Mini label="Cache" tone="text-accent-amber" value={fmtTokens(t?.cacheRead)} />
          <Mini label="Output" tone="text-accent-cyan" value={fmtTokens(t?.outputTokens)} />
          <Mini label="Thinking" tone="text-accent-violetbright" value={fmtTokens(t?.reasoningTokens)} />
          <Mini label="Req" tone="text-obsidian-text" value={fmtInt(t?.reqCount)} />
          <Mini label="Tool calls" tone="text-obsidian-text" value={fmtInt(t?.toolCalls)} />
        </div>
      </section>
    );
  }

  const totals = feed.totals;
  const latest = feed.latest;
  const running = !!feed.running || (latest ? Date.now() - latest.completedAt < 10_000 : false);

  return (
    <section className="glass-thin rounded-2xl p-4" data-purpose="live-tokens">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="flex items-center gap-2">
          <span className="p-1.5 rounded-lg bg-emerald-950/60 border border-emerald-800/40 text-emerald-400">
            <Activity className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-obsidian-text tracking-wide">Token realtime</h3>
            <p className="text-[11px] text-obsidian-muted">Token hoàn tất theo giây — 60 giây gần nhất</p>
          </div>
        </div>
        <div
          className={`flex items-center gap-1.5 px-2 py-1 rounded font-mono text-[11px] border ${
            running
              ? 'bg-emerald-950/70 text-emerald-400 border-emerald-800/40'
              : 'bg-obsidian-900 text-obsidian-muted border-obsidian-border'
          }`}
        >
          {running ? (
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
            </span>
          ) : (
            <span className="h-2 w-2 rounded-full bg-obsidian-muted" />
          )}
          {running ? 'Đang chạy' : 'Tạm nghỉ'}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-2 mb-3">
        <Mini label="In mới" tone="text-accent-emerald" value={fmtTokens(Math.max(0, (totals?.inputTokens ?? 0) - (totals?.cacheRead ?? 0)))} />
        <Mini label="Cache" tone="text-accent-amber" value={fmtTokens(totals?.cacheRead)} />
        <Mini label="Output" tone="text-accent-cyan" value={fmtTokens(totals?.outputTokens)} />
        <Mini label="Thinking" tone="text-accent-violetbright" value={fmtTokens(totals?.reasoningTokens)} />
        <Mini label="Req" tone="text-obsidian-text" value={fmtInt(totals?.reqCount)} />
        <Mini
          label="Gen mới nhất"
          tone={latest?.genTokS ? 'text-emerald-400' : 'text-obsidian-muted'}
          value={latest?.genTokS ? `${fmtInt(latest.genTokS)}/s` : '—'}
        />
      </div>

      {plot.length > 0 ? (
        <div style={{ width: '100%', height: 96 }}>
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={plot} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
              <XAxis
                dataKey="label"
                interval={9}
                tick={{ fontSize: 9, fill: '#62728f', fontFamily: 'var(--font-geist-mono)' }}
                tickLine={false}
                axisLine={{ stroke: 'rgba(98, 114, 143, 0.3)' }}
                minTickGap={0}
              />
              <YAxis
                width={44}
                tick={{ fontSize: 9, fill: '#62728f', fontFamily: 'var(--font-geist-mono)' }}
                tickFormatter={(v: number) => fmtTokens(v)}
                tickLine={false}
                axisLine={false}
              />
              <Tooltip
                cursor={{ fill: 'rgba(139, 92, 246, 0.09)' }}
                content={({ active, payload }) => {
                  if (!active || !payload?.length) return null;
                  const p = payload[0].payload as PlotRow;
                  return (
                    <div className="pointer-events-none whitespace-nowrap px-2 py-1 rounded text-[11px] font-mono shadow-lg border bg-obsidian-900 border-obsidian-border text-obsidian-text">
                      {timeOf(p.sec)} · +{fmtTokens(p.fresh)} in · +{fmtTokens(p.gen)} gen
                      {p.req > 0 ? ` · ${p.req} req` : ''}
                    </div>
                  );
                }}
              />
              <Bar dataKey="total" maxBarSize={12} radius={[2, 2, 0, 0]} fill="rgba(139, 92, 246, 0.55)" />
            </BarChart>
          </ResponsiveContainer>
        </div>
      ) : null}

      {latest ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-obsidian-muted">
          <span className="text-obsidian-text">{latest.modelId ?? '—'}</span>
          {latest.genTokS ? (
            <span>
              <span className="text-emerald-400 font-semibold">{fmtInt(latest.genTokS)} tok/s</span> mới nhất
            </span>
          ) : null}
          {latest.ttftMs ? <span>TTFT {fmtMs(latest.ttftMs)}</span> : null}
          {latest.durationMs ? <span>request {fmtMs(latest.durationMs)}</span> : null}
          <span title="token được ghi khi request hoàn tất">+{fmtTokens(latest.outTokens)} gen lượt này</span>
          <span className="text-obsidian-700">{timeOf(Math.floor(latest.completedAt / 1000))}</span>
        </div>
      ) : null}
    </section>
  );
}

function Mini({ label, tone, value }: { label: string; tone: string; value: string }) {
  return (
    <div className="rounded-lg bg-obsidian-900/80 border border-obsidian-border/70 px-2.5 py-1.5">
      <span className="text-[10px] text-obsidian-muted uppercase block tracking-wide">{label}</span>
      <span className={`font-mono font-semibold text-sm ${tone}`} title={value}>
        {value}
      </span>
    </div>
  );
}

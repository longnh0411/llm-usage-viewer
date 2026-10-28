'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import { WindowBlock, fmtDurEn, ringColor } from '@/components/OllamaQuota';
import type { CharmQuotaSnapshot } from '@/lib/types-charm';

/**
 * Nút Charm Hyper (cột phải, dưới Ollama): vòng donut = % dùng của hạn mức tuần,
 * click → popup xổ xuống dưới mở sang trái (right-0) — cùng pattern OllamaQuota.
 * Dữ liệu /api/charm-quota (server cache 60s); client poll 60s.
 */
const POLL_MS = 60_000;
const RING_R = 34;
const RING_C = 2 * Math.PI * RING_R;

export function CharmQuota() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<CharmQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/charm-quota');
      if (r.ok) setData((await r.json()) as CharmQuotaSnapshot);
    } catch {
      /* giữ dữ liệu cũ */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async (): Promise<void> => {
      if (document.hidden) return;
      await load();
      if (alive) setLoading(false);
    };
    void tick();
    const iv = setInterval(() => void tick(), POLL_MS);
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  /* nhớ trạng thái + click ra ngoài để đóng */
  useEffect(() => {
    if (window.localStorage.getItem('charm-quota-open') === '1') setOpen(true);
  }, []);
  useEffect(() => {
    window.localStorage.setItem('charm-quota-open', open ? '1' : '0');
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [open]);

  const ring = data?.pctUsed ?? 0;

  return (
    <div ref={wrapRef} className="relative flex justify-end">
      {/* RING NGOÀI + nút kính chỉ chứa logo */}
      <div className="relative h-20 w-20">
        <svg viewBox="0 0 80 80" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" aria-hidden>
          <circle cx="40" cy="40" r={RING_R} fill="none" strokeWidth="6" stroke="var(--c-page-bg)" />
          {ring > 0 ? (
            <circle
              cx="40"
              cy="40"
              r={RING_R}
              fill="none"
              stroke={ringColor(ring)}
              strokeWidth="6"
              strokeLinecap="round"
              strokeDasharray={`${(ring / 100) * RING_C} ${RING_C}`}
            />
          ) : null}
        </svg>
        <button
          onClick={() => setOpen((v) => !v)}
          title={
            data?.pctUsed === undefined
              ? 'Charm — Hypercredits'
              : `Charm — ${data.pctUsed}% used tuần (${data.balance ?? '—'} credits còn lại)`
          }
          aria-label="Hạn mức Charm"
          className={`absolute inset-0 m-auto grid h-12 w-12 place-items-center rounded-full glass transition-all hover:bg-white/5 ${
            open ? 'ring-1 ring-accent-violet/50' : ''
          }`}
        >
          <img src="/brands/charm.png" alt="Charm" className="h-9 w-9 rounded-lg object-contain" />
        </button>
      </div>

      {/* POPUP (xổ xuống dưới, mở sang trái) */}
      {open ? (
        <div className="absolute right-0 top-full mt-2 z-50 w-[min(92vw,460px)] max-h-[72vh] overflow-y-auto glass-strong rounded-2xl border border-obsidian-border p-5 shadow-2xl">
          <div className="flex items-center justify-between -m-1 mb-2">
            <div className="flex items-center gap-2">
              <img src="/brands/charm.png" alt="" className="h-5 w-5 rounded" />
              <span className="text-sm font-bold text-obsidian-text">Charm — Hypercredits</span>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => {
                  setLoading(true);
                  void load().finally(() => setLoading(false));
                }}
                title="Làm mới ngay"
                className="p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                onClick={() => setOpen(false)}
                title="Đóng"
                className="p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!data && loading ? (
            <SkeletonBlock className="mt-4 h-40 w-full" />
          ) : data && !data.configured ? (
            <div className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-3 text-xs text-obsidian-muted">
              Chưa cấu hình API key. Thêm vào <code className="font-mono text-obsidian-text">.env</code>:
              <pre className="mt-1.5 font-mono text-[10px] bg-obsidian-950 rounded px-2 py-1.5 text-obsidian-text overflow-x-auto">CHARM_API_KEY=sk-hyper-…</pre>
              <pre className="mt-1 font-mono text-[10px] bg-obsidian-950 rounded px-2 py-1.5 text-obsidian-text overflow-x-auto">CHARM_WEEKLY_CREDITS=250</pre>
            </div>
          ) : data?.error ? (
            <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-xs text-red-300">{data.error}</div>
          ) : data ? (
            <div className="mt-3">
              <h3 className="text-[22px] leading-tight font-semibold text-obsidian-text">Cloud usage</h3>
              <p className="text-xs text-obsidian-muted mt-0.5 mb-4">
                Một Hypercredit = $0.05 inference — subscription credit refill Chủ nhật 00:00 UTC.
              </p>

              <WindowBlock
                title="Weekly usage"
                usedPct={data.pctUsed ?? 0}
                resets={data.resetsAtMs ? data.resetsAtMs - now : undefined}
              />

              {/* balance */}
              <div className="mt-4 pt-4 border-t border-obsidian-border/60">
                <p className="text-[10px] uppercase tracking-wider text-obsidian-muted">Credit còn lại</p>
                <p className="text-[15px] text-obsidian-text mt-0.5 font-mono">
                  {fmtInt(data.balance)} <span className="text-xs text-obsidian-muted">Hypercredits</span>
                  {data.usdRemaining !== undefined ? (
                    <span className="text-xs text-accent-emerald"> ≈ ${data.usdRemaining.toFixed(2)}</span>
                  ) : null}
                </p>
                <p className="text-[10px] font-mono text-obsidian-muted mt-1">
                  hạn mức tuần: {fmtInt(data.weeklyAllowance)} credits (env CHARM_WEEKLY_CREDITS)
                </p>
              </div>

              <p className="mt-2 text-[10px] text-obsidian-muted/80 font-mono flex items-center justify-between">
                <span>Server cache 60s {data.fetchedAt ? `· cập nhật ${new Date(data.fetchedAt).toLocaleTimeString('vi-VN')}` : ''}</span>
                <a href="https://hyper.charm.land/docs/plans-billing.html" target="_blank" rel="noreferrer" className="text-accent-cyan hover:underline inline-flex items-center gap-0.5">
                  docs <ExternalLink className="w-3 h-3" />
                </a>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import { fmtDurEn, ringColor } from '@/components/OllamaQuota';
import type { OpencodeFreeQuotaSnapshot } from '@/lib/types-opencode-quota';

/**
 * Cột hạn mức model FREE của OpenCode ở dock phải.
 *
 * Lưu ý: OpenCode không có API trả quota free còn lại (IP-bucketed, secret server).
 * Panel đếm message assistant trong DB local theo ngày UTC và so với cap ước tính
 * (env OPENCODE_FREE_DAILY_LIMIT, mặc định 200/ngày/model).
 */
const POLL_MS = 60_000;
const RING_R = 19;
const RING_C = 2 * Math.PI * RING_R;

export function OpenCodeQuota() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<OpencodeFreeQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/opencode-quota');
      if (r.ok) setData((await r.json()) as OpencodeFreeQuotaSnapshot);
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

  useEffect(() => {
    if (window.localStorage.getItem('opencode-quota-open') === '1') setOpen(true);
  }, []);
  useEffect(() => {
    window.localStorage.setItem('opencode-quota-open', open ? '1' : '0');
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

  const peak = (data?.models ?? []).reduce((max, m) => Math.max(max, m.pctUsed), 0);
  const ring = Math.min(100, Math.max(0, peak));

  return (
    <div ref={wrapRef} className="relative">
      <button
        onClick={() => setOpen((v) => !v)}
        title={peak > 0 ? `OpenCode free — cao nhất ${peak.toFixed(0)}% hạn mức/ngày` : 'OpenCode — Model free'}
        aria-label="Hạn mức model free OpenCode"
        className={`cursor-pointer relative h-12 w-12 grid place-items-center rounded-full glass transition-all hover:bg-white/5 ${
          open ? 'ring-1 ring-accent-violet/50' : ''
        }`}
      >
        <span className="relative h-12 w-12 grid place-items-center">
          <svg viewBox="0 0 48 48" className="pointer-events-none absolute inset-0 h-full w-full -rotate-90" aria-hidden>
            <circle cx="24" cy="24" r={RING_R} fill="none" strokeWidth="5" stroke="#ffffff" />
            {ring > 0 ? (
              <circle
                cx="24"
                cy="24"
                r={RING_R}
                fill="none"
                stroke={ringColor(ring)}
                strokeWidth="5"
                strokeLinecap="round"
                strokeDasharray={`${(ring / 100) * RING_C} ${RING_C}`}
              />
            ) : null}
          </svg>
          <img src="/brands/opencode.svg" alt="" className="relative h-7 w-7 object-contain" />
        </span>
      </button>

      {open ? (
        <div className="absolute right-0 top-0 mr-[72px] z-50 w-[min(92vw,460px)] max-h-[72vh] overflow-y-auto rounded-2xl border border-obsidian-border bg-obsidian-900/95 backdrop-blur-2xl p-5 shadow-[0_24px_70px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/5">
          <div className="flex items-center justify-between -m-1 mb-2">
            <div className="flex items-center gap-2">
              <img src="/brands/opencode.svg" alt="" className="h-5 w-5 object-contain" />
              <span className="text-sm font-bold text-obsidian-text">OpenCode — Model free</span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-amber-950/60 border border-amber-800/40 text-amber-300 uppercase">
                ước tính
              </span>
            </div>
            <div className="flex items-center gap-0.5">
              <button
                onClick={() => {
                  setLoading(true);
                  void load().finally(() => setLoading(false));
                }}
                title="Làm mới ngay"
                className="cursor-pointer p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 transition-colors"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              </button>
              <button
                onClick={() => setOpen(false)}
                title="Đóng"
                className="cursor-pointer p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {!data && loading ? (
            <SkeletonBlock className="mt-4 h-40 w-full" />
          ) : data?.error && !data.configured ? (
            <div className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-3 text-xs text-obsidian-muted leading-relaxed">
              Chưa đọc được DB OpenCode. Đặt <span className="font-mono text-obsidian-text">OPENCODE_DB_PATH</span> nếu DB
              nằm ở chỗ khác.
            </div>
          ) : data?.error ? (
            <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-xs text-red-300 font-mono break-all">
              {data.error}
            </div>
          ) : data ? (
            <div className="mt-3">
              <div className="mb-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 px-3 py-2 text-[11px] leading-relaxed text-obsidian-muted">
                OpenCode không công bố quota free qua API (tính theo IP, reset ngày UTC). Số dưới đây đếm request thật
                trong DB local, so với cap ước tính <span className="text-obsidian-text">{fmtInt(data.dailyLimit)}</span>
                /ngày/model.
              </div>

              <div className="flex items-baseline justify-between">
                <span className="text-sm font-semibold text-obsidian-text">
                  Hôm nay ({data.date} UTC)
                </span>
                <span className="text-sm text-obsidian-text">{fmtInt(data.totalRequests)} request</span>
              </div>
              <p className="mt-1 text-xs text-obsidian-muted">
                Đặt lại sau {fmtDurEn((data.resetsAtMs ?? now + 86_400_000) - now)}.
                {data.freeModelCount ? ` · ${data.freeModelCount} model free trong catalog` : ''}
              </p>

              {(data.models ?? []).length === 0 ? (
                <p className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-3 text-xs text-obsidian-muted">
                  Chưa dùng model free nào hôm nay.
                </p>
              ) : (
                <ul className="mt-4 space-y-3.5">
                  {(data.models ?? []).map((m) => {
                    const pct = Math.min(100, Math.max(0, m.pctUsed));
                    return (
                      <li key={m.id}>
                        <div className="flex items-baseline justify-between gap-3">
                          <span className="min-w-0 flex-1 truncate text-[13px] text-obsidian-text" title={m.id}>
                            {m.name}
                          </span>
                          <span className="whitespace-nowrap font-mono text-xs text-obsidian-muted">
                            {fmtInt(m.requests)} / {fmtInt(m.dailyLimit)}
                          </span>
                        </div>
                        <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-obsidian-800">
                          <div
                            className="h-full rounded-full"
                            style={{ width: `${pct}%`, backgroundColor: ringColor(m.pctUsed) }}
                          />
                        </div>
                        <p className="mt-1 font-mono text-[10px] text-obsidian-muted/80">
                          {fmtInt(m.inputTokens)} input · {fmtInt(m.outputTokens)} output token
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}

              <p className="mt-4 text-[10px] text-obsidian-muted/80 font-mono flex items-center justify-between">
                <span>Cache server 30s · cập nhật {new Date(data.fetchedAt ?? now).toLocaleTimeString('vi-VN')}</span>
                <a
                  href="https://opencode.ai/docs/zen/"
                  target="_blank"
                  rel="noreferrer"
                  className="cursor-pointer text-accent-cyan hover:underline inline-flex items-center gap-0.5"
                >
                  chi tiết <ExternalLink className="w-3 h-3" />
                </a>
              </p>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

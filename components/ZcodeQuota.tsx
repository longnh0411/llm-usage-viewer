'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw, X } from 'lucide-react';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import { WindowBlock, fmtDurEn, ringColor } from '@/components/OllamaQuota';
import type { ZcodeQuotaSnapshot } from '@/lib/types-zcode';

/**
 * Nút hạn mức ZCode (Z.ai coding plan) ở dock phải — clone call của ZCode Desktop
 * (GET /api/monitor/usage/quota/limit, header authorization). Donut 48px như Ollama/Charm.
 */
const POLL_MS = 60_000;
const RING_R = 19;
const RING_C = 2 * Math.PI * RING_R;

export function ZcodeQuota() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ZcodeQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now()); // tick cho countdown
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/zcode-quota');
      if (r.ok) setData((await r.json()) as ZcodeQuotaSnapshot);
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

  /* mở/đóng: nhớ trạng thái; click ra ngoài để đóng */
  useEffect(() => {
    if (window.localStorage.getItem('zcode-quota-open') === '1') setOpen(true);
  }, []);
  useEffect(() => {
    window.localStorage.setItem('zcode-quota-open', open ? '1' : '0');
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  // tick 1s khi popup mở — cho countdown chạy
  useEffect(() => {
    if (!open) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [open]);

  const pct = data?.pctUsed !== undefined ? Math.min(100, Math.max(0, data.pctUsed)) : null;
  const ring = pct ?? 0;

  return (
    <div ref={wrapRef} className="relative">
      {/* ===================== NÚT TRÒN: ring %hạn mức nằm TRONG avatar quanh logo ===================== */}
      <button
        onClick={() => setOpen((v) => !v)}
        title={pct === null ? 'ZCode — Hạn mức' : `ZCode — Hạn mức ${pct.toFixed(1)}% đã dùng`}
        aria-label="Hạn mức ZCode"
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
          <img src="/brands/zcode.png" alt="" className="h-7 w-7 rounded-lg object-cover" />
        </span>
      </button>

      {/* ===================== POPUP (xổ xuống dưới, mở sang trái) ===================== */}
      {open ? (
        <div className="absolute right-0 top-0 mr-[72px] z-50 w-[min(92vw,460px)] max-h-[72vh] overflow-y-auto rounded-2xl border border-obsidian-border bg-obsidian-900/95 backdrop-blur-2xl p-5 shadow-[0_24px_70px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/5">
          <div className="flex items-center justify-between -m-1 mb-2">
            <div className="flex items-center gap-2">
              <img src="/brands/zcode.png" alt="" className="h-5 w-5 rounded" />
              <span className="text-sm font-bold text-obsidian-text">ZCode — Hạn mức</span>
              {data?.level ? (
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-violet-950/60 border border-violet-800/40 text-accent-violetbright uppercase">
                  {data.level}
                </span>
              ) : null}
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
          ) : data && !data.configured ? (
            <div className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-3 text-xs text-obsidian-muted leading-relaxed">
              Chưa cấu hình key ZCode (Z.ai). Bấm nút{' '}
              <span className="inline-flex items-center gap-0.5 text-obsidian-text">🔑 khóa</span> ở dock trái để dán key —
              hệ thống sẽ gọi đúng endpoint ZCode Desktop dùng.
            </div>
          ) : data?.error ? (
            <div className="mt-4 space-y-2">
              <div className="rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-xs text-red-300 font-mono break-all">
                {data.error}
              </div>
              <p className="text-[11px] text-obsidian-muted leading-relaxed">
                Token trong credential store của ZCode Desktop bị máy Z.ai từ chối (token của desktop tự làm mới trong bộ
                nhớ, không dùng được từ app ngoài). Hãy dán API key còn hạn vào nút 🔑 ở dock trái.
              </p>
            </div>
          ) : data && pct !== null ? (
            <div className="mt-3">
              {(data.limits ?? []).map((l) => (
                <WindowBlock
                  key={l.title}
                  title={l.title}
                  usedPct={l.pct}
                  right={`${fmtNum(l.used)} / ${fmtNum(l.limit)}${l.remaining !== undefined ? ` · còn ${fmtNum(l.remaining)}` : ''}`}
                  resets={l.resetsAtMs ? l.resetsAtMs - now : undefined}
                />
              ))}

              {data.fetchedAt ? (
                <p className="mt-2 text-[10px] text-obsidian-muted/80 font-mono flex items-center justify-between">
                  <span>Cache server 60s · cập nhật {new Date(data.fetchedAt).toLocaleTimeString('vi-VN')}</span>
                  <a
                    href="https://z.ai"
                    target="_blank"
                    rel="noreferrer"
                    className="cursor-pointer text-accent-cyan hover:underline"
                  >
                    z.ai
                  </a>
                </p>
              ) : null}
            </div>
          ) : (
            <div className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-3 text-xs text-obsidian-muted">
              API trả lời nhưng không đọc được số liệu hạn mức (shape lạ). Xem phản hồi thô trong log server.
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

const fmtNum = (v: number | undefined): string =>
  v === undefined ? '—' : v.toLocaleString('vi-VN', { maximumFractionDigits: 0 });
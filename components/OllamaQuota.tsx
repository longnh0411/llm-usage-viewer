'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ExternalLink, RefreshCw, X } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import type { OllamaModelUse, OllamaQuotaSnapshot } from '@/lib/types-ollama';

/**
 * Nút hạn mức Ollama đặt CẠNH các control header (không còn FAB absolute):
 * - vòng donut quanh logo = % đã dùng của cửa sổ 5h (xanh <60%, vàng <80%, đỏ ≥80%)
 * - click → popup xổ xuống dưới, mở sang trái (right-0 top-full)
 * Dữ liệu /api/quota (server cache 60s); client poll 60s, ẩn tab thì không gọi.
 */
const POLL_MS = 60_000;

/* Reset mốc UTC như extension ollama-cloud-usage: cửa sổ 5h neo 00/05/10/15/20 UTC,
   tuần neo thứ Hai 00:00 UTC (Unix epoch là thứ Năm → dịch 4 ngày). */
const SESSION_WINDOW_MS = 5 * 3_600_000;
const WEEK_MS = 7 * 86_400_000;
const WEEK_ANCHOR_MS = 4 * 86_400_000;
const nextSessionResetMs = (now: number): number => now + (SESSION_WINDOW_MS - (now % SESSION_WINDOW_MS));
const nextWeeklyResetMs = (now: number): number => now + (WEEK_MS - ((now - WEEK_ANCHOR_MS) % WEEK_MS));

/** Palette đoạn bar/legend — giống trang ollama.com */
const MODEL_COLORS = ['#3b82f6', '#6366f1', '#8b5cf6', '#f43f5e', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#84cc16', '#f97316'];
const colorOf = (i: number): string => MODEL_COLORS[i % MODEL_COLORS.length];

/** % đã dùng cửa sổ 5h (hoặc credits nếu gói mới) — cho vòng donut */
const sessionUsedPct = (q: OllamaQuotaSnapshot | null): number | null => {
  if (!q) return null;
  if (q.session) return Math.min(100, Math.max(0, q.session.usedPct));
  if (q.kind === 'credits' && q.credits?.pctRemaining != null) {
    return Math.min(100, Math.max(0, 100 - q.credits.pctRemaining));
  }
  return null;
};

/** màu vòng donut theo mức dùng: <60 xanh, <80 vàng, ≥80 đỏ */
const ringColor = (pct: number): string => (pct >= 80 ? '#ef4444' : pct >= 60 ? '#f59e0b' : '#10b981');

/** "Resets in 23 minutes." kiểu ollama.com */
const fmtDurEn = (ms: number): string => {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(sec / 86_400);
  const h = Math.floor((sec % 86_400) / 3_600);
  const m = Math.floor((sec % 3_600) / 60);
  const plural = (n: number, unit: string): string => `${n} ${unit}${n === 1 ? '' : 's'}`;
  if (d > 0) return `${plural(d, 'day')}${h > 0 ? ` ${plural(h, 'hour')}` : ''}`;
  if (h > 0) return `${plural(h, 'hour')}${m > 0 ? ` ${plural(m, 'minute')}` : ''}`;
  return plural(Math.max(1, m), 'minute');
};

const usd = (v: number): string => `$${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 0 })}`;

const RING_R = 15;
const RING_C = 2 * Math.PI * RING_R;

export function OllamaQuota() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<OllamaQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now()); // tick cho countdown
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/quota');
      if (r.ok) setData((await r.json()) as OllamaQuotaSnapshot);
    } catch {
      /* giữ dữ liệu cũ */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    const tick = async (): Promise<void> => {
      if (document.hidden) return; // chỉ gọi khi tab đang hiện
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

  /* mở/đóng: nhớ trạng thái; click ra ngoài để đóng (không cần overlay che trang) */
  useEffect(() => {
    if (window.localStorage.getItem('ollama-quota-open') === '1') setOpen(true);
  }, []);
  useEffect(() => {
    window.localStorage.setItem('ollama-quota-open', open ? '1' : '0');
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

  const usedPct = sessionUsedPct(data);
  const ring = usedPct ?? 0;
  const cred = data?.kind === 'credits' ? data.credits : undefined;

  const weeklyPct = data?.weekly?.usedPct;
  return (
    <div ref={wrapRef} className="relative mt-3">
      {/* ===================== CARD (ngang hàng provider, cột trái) ===================== */}
      <button
        onClick={() => setOpen((v) => !v)}
        title={
          usedPct === null
            ? 'Ollama — Hạn mức'
            : `Ollama — Session usage ${usedPct.toFixed(1)}% used (bấm để xem chi tiết)`
        }
        aria-label="Hạn mức Ollama"
        className={`glass w-full flex items-center gap-2.5 rounded-2xl px-2.5 py-2 text-left transition-all hover:bg-white/5 ${
          open ? 'ring-1 ring-accent-violet/50' : ''
        }`}
      >
        {/* vòng donut % session 5h + logo */}
        <span className="relative h-9 w-9 shrink-0 grid place-items-center">
          <svg viewBox="0 0 36 36" className="absolute inset-0 h-full w-full -rotate-90" aria-hidden>
            <circle cx="18" cy="18" r={RING_R} fill="none" strokeWidth="2.5" className="text-obsidian-750/70" stroke="currentColor" />
            {ring > 0 ? (
              <circle
                cx="18"
                cy="18"
                r={RING_R}
                fill="none"
                stroke={ringColor(ring)}
                strokeWidth="2.5"
                strokeLinecap="round"
                strokeDasharray={`${(ring / 100) * RING_C} ${RING_C}`}
              />
            ) : null}
          </svg>
          {/* logo Ollama thật — mask để đổi màu theo theme */}
          <span
            className="h-[18px] w-[18px] bg-obsidian-text"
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
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm font-semibold text-obsidian-text truncate">Ollama</span>
          <span className="block text-[10px] font-mono text-obsidian-muted truncate">
            {usedPct === null
              ? 'hạn mức cloud'
              : `${usedPct.toFixed(1)}% session${weeklyPct != null ? ` · ${weeklyPct.toFixed(1)}% tuần` : ''}`}
          </span>
        </span>
        <ChevronDown className={`w-3.5 h-3.5 shrink-0 text-obsidian-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {/* ===================== POPUP (xổ xuống dưới, mở sang trái) ===================== */}
      {open ? (
        <div className="absolute left-0 top-full mt-2 z-50 w-[min(92vw,460px)] max-h-[72vh] overflow-y-auto glass-strong rounded-2xl border border-obsidian-border p-5 shadow-2xl">
          <div className="flex items-center justify-between -m-1 mb-2">
            <div className="flex items-center gap-2">
              <img src="/brands/ollama.svg" alt="" className="h-5 w-5 rounded bg-black p-0.5" />
              <span className="text-sm font-bold text-obsidian-text">Ollama — Hạn mức</span>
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
              <pre className="mt-1.5 font-mono text-[10px] bg-obsidian-950 rounded px-2 py-1.5 text-obsidian-text overflow-x-auto">OLLAMA_API_KEY=…</pre>
              Lấy key tại{' '}
              <a href="https://ollama.com/settings/keys" target="_blank" rel="noreferrer" className="text-accent-cyan hover:underline inline-flex items-center gap-0.5">
                ollama.com/settings/keys <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          ) : data?.error ? (
            <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-xs text-red-300">{data.error}</div>
          ) : data ? (
            <div className="mt-3">
              <h3 className="text-[22px] leading-tight font-semibold text-obsidian-text">Cloud usage</h3>
              <p className="text-xs text-obsidian-muted mt-0.5 mb-4">
                Cloud models and capabilities such as web search consume usage.
              </p>

              {/* ---- Gói credits mới (USD) ---- */}
              {cred ? (
                <WindowBlock
                  title="Credit trong kỳ"
                  usedPct={100 - (cred.pctRemaining ?? 0)}
                  right={`${usd(cred.remainingUsd)} còn lại / ${usd(cred.allowanceUsd)}`}
                />
              ) : null}

              {/* ---- Cửa sổ 5 giờ + tuần (như trang ollama.com) ---- */}
              {data.session ? (
                <WindowBlock
                  title="Session usage"
                  usedPct={data.session.usedPct}
                  resets={data.session.resetsAt ? new Date(data.session.resetsAt).getTime() - now : nextSessionResetMs(now) - now}
                  models={data.session.models}
                />
              ) : null}

              {data.weekly ? (
                <WindowBlock
                  title="Weekly usage"
                  usedPct={data.weekly.usedPct}
                  resets={data.weekly.resetsAt ? new Date(data.weekly.resetsAt).getTime() - now : nextWeeklyResetMs(now) - now}
                  models={data.weekly.models}
                />
              ) : null}

              {data.weekly?.models?.length ? <ModelsList title="Models used this week" models={data.weekly.models} /> : null}

              {data.purchasedUsd && data.purchasedUsd > 0 ? (
                <div className="mt-2 flex items-center gap-1.5">
                  <span className="text-[11px] px-2 py-0.5 rounded bg-cyan-950/60 border border-cyan-800/40 text-accent-cyan font-mono">
                    Credit mua thêm: {usd(data.purchasedUsd)}
                  </span>
                </div>
              ) : null}

              {/* ---- Tổng 7 ngày ---- */}
              {data.requests7d !== undefined ? (
                <div className="mt-4 pt-4 border-t border-obsidian-border/60">
                  <p className="text-[10px] uppercase tracking-wider text-obsidian-muted">Requests (7d)</p>
                  <p className="text-[13px] text-obsidian-text mt-0.5">{fmtInt(data.requests7d)} requests</p>
                </div>
              ) : null}

              {data.errors?.length ? (
                <p className="mt-3 text-[10px] text-amber-400/90 font-mono">{data.errors.join(' · ')}</p>
              ) : null}
              <p className="mt-2 text-[10px] text-obsidian-muted/80 font-mono flex items-center justify-between">
                <span>Server cache 60s {data.fetchedAt ? `· cập nhật ${new Date(data.fetchedAt).toLocaleTimeString('vi-VN')}` : ''}</span>
                <a href="https://ollama.com/settings/usage" target="_blank" rel="noreferrer" className="text-accent-cyan hover:underline inline-flex items-center gap-0.5">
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

/** Khối 1 cửa sổ kiểu ollama.com: label + "x.x% used" phải, bar chia đoạn theo model, "Resets in …". */
function WindowBlock({
  title,
  usedPct,
  resets,
  right,
  models,
}: {
  title: string;
  usedPct: number;
  /** số ms còn tới reset */
  resets?: number;
  right?: string;
  models?: OllamaModelUse[];
}) {
  const clamped = Math.min(100, Math.max(0, usedPct));
  const total = (models ?? []).reduce((a, m) => a + m.requestCount, 0);
  return (
    <div className="mb-5">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-semibold text-obsidian-text">{title}</span>
        <span className="text-sm text-obsidian-text">{right ?? `${clamped.toFixed(1)}% used`}</span>
      </div>
      <div className="mt-1.5 h-1.5 rounded-full bg-obsidian-800 overflow-hidden">
        {clamped > 0 ? (
          <div className="flex h-full overflow-hidden rounded-full" style={{ width: `${clamped}%` }}>
            {models && models.length > 0 && total > 0 ? (
              models.map((m, i) => (
                <span
                  key={m.name}
                  className="h-full"
                  style={{ width: `${(m.requestCount / total) * 100}%`, backgroundColor: colorOf(i) }}
                />
              ))
            ) : (
              <span className="h-full w-full" style={{ backgroundColor: colorOf(0) }} />
            )}
          </div>
        ) : null}
      </div>
      {resets !== undefined ? <p className="mt-1.5 text-xs text-obsidian-muted">Resets in {fmtDurEn(resets)}.</p> : null}
    </div>
  );
}

/** "Models used this week": ô màu + tên model trái, số request phải (kiểu ollama.com). */
function ModelsList({ title, models }: { title: string; models: OllamaModelUse[] }) {
  return (
    <div className="mb-5">
      <p className="text-xs text-obsidian-muted">{title}</p>
      <ul className="mt-2 space-y-1.5">
        {models.map((m, i) => (
          <li key={m.name} className="flex items-center gap-2 text-[13px]">
            <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ backgroundColor: colorOf(i) }} />
            <span className="min-w-0 flex-1 truncate text-obsidian-text" title={m.name}>
              {m.name}
            </span>
            <span className="font-mono text-xs text-obsidian-muted whitespace-nowrap">{fmtInt(m.requestCount)} requests</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

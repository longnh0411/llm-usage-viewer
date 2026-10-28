'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import type { OllamaModelUse, OllamaQuotaSnapshot, OllamaWindowUse } from '@/lib/types-ollama';

/**
 * Nút nổi bên phải màn hình: click mở popup "Hạn mức Ollama" (float luôn tại chỗ).
 * Layout theo mockup: Session usage / Weekly usage (bar % used + "Resets in …")
 * + danh sách model từng cửa sổ + tổng REQUESTS (7D).
 * Dữ liệu từ /api/quota (server cache 60s); client poll 60s, ẩn tick khi tab ẩn.
 */
const POLL_MS = 60_000;

/* Reset mốc UTC như extension ollama-cloud-usage: cửa sổ 5h neo 00/05/10/15/20 UTC,
   tuần neo thứ Hai 00:00 UTC (Unix epoch là thứ Năm → dịch 4 ngày). */
const SESSION_WINDOW_MS = 5 * 3_600_000;
const WEEK_MS = 7 * 86_400_000;
const WEEK_ANCHOR_MS = 4 * 86_400_000;
const nextSessionResetMs = (now: number): number => now + (SESSION_WINDOW_MS - (now % SESSION_WINDOW_MS));
const nextWeeklyResetMs = (now: number): number => now + (WEEK_MS - ((now - WEEK_ANCHOR_MS) % WEEK_MS));

const badgeColor = (pct: number | null): string =>
  pct === null ? 'bg-obsidian-600' : pct >= 50 ? 'bg-emerald-500' : pct >= 20 ? 'bg-amber-500' : 'bg-red-500';

/** % còn lại (dùng cho badge): 100 − %dùng, lấy cửa sổ nghiêm trọng nhất */
const worstRemainingPct = (q: OllamaQuotaSnapshot | null): number | null => {
  if (!q) return null;
  const w = [q.session, q.weekly].filter(Boolean) as OllamaWindowUse[];
  if (w.length > 0) return Math.min(...w.map((x) => 100 - x.usedPct));
  if (q.kind === 'credits' && q.credits) return q.credits.pctRemaining ?? null;
  return null;
};

const fmtDur = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3_600);
  const m = Math.floor((s % 3_600) / 60);
  const sec = s % 60;
  if (d > 0) return `${d} ngày ${h} giờ`;
  if (h > 0) return `${h} giờ ${m} phút`;
  if (m > 0) return `${m} phút ${sec} giây`;
  return `${sec} giây`;
};

const usd = (v: number): string => `$${v.toLocaleString('en-US', { maximumFractionDigits: v < 10 ? 2 : 0 })}`;

/** Palette đoạn bar/legend — giống trang ollama.com (xanh dương, chàm, tím, đỏ…) */
const MODEL_COLORS = ['#3b82f6', '#6366f1', '#8b5cf6', '#f43f5e', '#06b6d4', '#10b981', '#f59e0b', '#ec4899', '#84cc16', '#f97316'];
const colorOf = (i: number): string => MODEL_COLORS[i % MODEL_COLORS.length];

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

export function OllamaQuota() {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<OllamaQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now()); // tick cho countdown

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
      // chỉ gọi API khi tab đang hiện/focus
      if (document.hidden) return;
      await load();
      if (alive) setLoading(false);
    };
    void tick();
    const iv = setInterval(() => void tick(), POLL_MS);
    // gọi lại ngay khi tab quay lại visible sau khi bị ẩn
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearInterval(iv);
      document.removeEventListener('visibilitychange', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    const s = window.localStorage.getItem('ollama-quota-open');
    if (s === '1') setOpen(true);
  }, []);

  useEffect(() => {
    window.localStorage.setItem('ollama-quota-open', open ? '1' : '0');
  }, [open]);

  // tick 1s khi popup mở — cho countdown chạy
  useEffect(() => {
    if (!open) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [open]);

  const pct = worstRemainingPct(data);
  const cred = data?.kind === 'credits' ? data.credits : undefined;

  return (
    <div>
      {/* nền nhấn để đóng popup */}
      {open ? <div className="fixed inset-0 z-40" aria-hidden onClick={() => setOpen(false)} /> : null}

      <div className="fixed bottom-5 right-5 z-50 flex flex-col items-end gap-2.5">
        {/* ===================== POPUP ===================== */}
        {open ? (
          <div className="glass-strong w-[460px] max-h-[80vh] overflow-y-auto rounded-2xl border border-obsidian-border p-5 shadow-2xl">
            <div className="flex items-center justify-between -m-1 mb-2">
              <div className="flex items-center gap-2">
                <img src="/brands/ollama.svg" alt="" className="h-5 w-5 rounded" />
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

                {/* ---- Cửa sổ 5 giờ + tuần (như mockup) ---- */}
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
                  <div className="mt-4 flex items-center gap-1.5">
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

        {/* ===================== FAB ===================== */}
        <button
          onClick={() => setOpen((v) => !v)}
          title="Hạn mức Ollama"
          className="relative glass-strong border border-obsidian-border rounded-2xl p-2.5 shadow-xl hover:shadow-2xl hover:border-accent-violet/50 transition-all"
        >
          <img src="/brands/ollama.svg" alt="Ollama" className="h-7 w-7 rounded-lg" />
          <span className={`absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full ${badgeColor(pct)} ring-2 ring-obsidian-950 dark:ring-black/80`} />
        </button>
      </div>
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
      {resets !== undefined ? (
        <p className="mt-1.5 text-xs text-obsidian-muted">Resets in {fmtDurEn(resets)}.</p>
      ) : null}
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
            <span className="font-mono text-xs text-obsidian-muted whitespace-nowrap">
              {fmtInt(m.requestCount)} requests
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

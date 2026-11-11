'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, X } from 'lucide-react';
import { fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import { QuotaRings } from '@/components/QuotaRings';
import { useHoverPin } from '@/components/useHoverPin';
import { WindowBlock } from '@/components/OllamaQuota';
import type { CommandCodeQuotaSnapshot } from '@/lib/types-commandcode';

/**
 * Nút Command Code (cột phải, dưới Charm): vòng donut = % dùng của cửa sổ 5 giờ,
 * click → popup mở sang trái (right-0) — cùng pattern Ollama/Charm.
 * Dữ liệu /api/commandcode-quota (server cache 60s); client poll 60s, ẩn tab thì không gọi.
 */
const POLL_MS = 60_000;
export function CommandCodeQuota() {
  const { wrapRef, show, close, toggle, bind } = useHoverPin('commandcode-quota-open');
  const [data, setData] = useState<CommandCodeQuotaSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/commandcode-quota');
      if (r.ok) setData((await r.json()) as CommandCodeQuotaSnapshot);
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
    if (!show) return;
    const iv = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(iv);
  }, [show]);

  const fivePct = data?.fiveHour?.pctUsed ?? null;
  const weeklyPct = data?.weekly?.pctUsed ?? null;
  const ringPct = fivePct ?? weeklyPct ?? 0;
  const ring = data?.configured === false ? 0 : ringPct;
  const dual = fivePct !== null && weeklyPct !== null;
  const exceeded = Boolean(data?.fiveHour?.exceeded || data?.weekly?.exceeded);

  return (
    <div ref={wrapRef} {...bind} className="relative">
      {/* NÚT TRÒN: ring %5h nằm TRONG avatar quanh logo */}
      <button
        onClick={toggle}
        aria-label="Hạn mức Command Code"
        className={`cursor-pointer relative h-12 w-12 grid place-items-center rounded-full glass transition-all hover:bg-white/5 ${
          show ? 'ring-1 ring-accent-violet/50' : ''
        }`}
      >
        <span className="relative h-12 w-12 grid place-items-center">
          <QuotaRings outerPct={ring} innerPct={dual ? weeklyPct : null} />
          <img
            src="/brands/commandcode.png"
            alt="Command Code"
            className={`${dual ? 'h-5 w-5' : 'h-8 w-8'} rounded-lg object-cover`}
          />
        </span>
      </button>

      {/* POPUP (mở sang trái) */}
      {show ? (
        <div className="absolute right-0 top-0 mr-[72px] z-50 w-[min(92vw,460px)] max-h-[72vh] overflow-y-auto rounded-2xl border border-obsidian-border bg-obsidian-900/95 backdrop-blur-2xl p-5 shadow-[0_24px_70px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/5">
          <div className="flex items-center justify-between -m-1 mb-2">
            <div className="flex items-center gap-2">
              <img src="/brands/commandcode.png" alt="" className="h-5 w-5 rounded object-cover" />
              <span className="text-sm font-bold text-obsidian-text">Command Code — Hạn mức</span>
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
                onClick={close}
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
              Chưa cấu hình API key. Bấm nút{' '}
              <span className="inline-flex items-center gap-0.5 text-obsidian-text">🔑 khóa</span> ở dock phải và dán key
              Command Code vào. Lấy key tại{' '}
              <a href="https://commandcode.ai/settings/keys" target="_blank" rel="noreferrer" className="cursor-pointer text-accent-cyan hover:underline inline-flex items-center gap-0.5">
                commandcode.ai/settings/keys <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          ) : data?.error ? (
            <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-xs text-red-300">{data.error}</div>
          ) : data ? (
            <div className="mt-3">
              {data.limited === false ? (
                <p className="mb-4 text-[11px] font-mono text-obsidian-muted">
                  Gói hiện tại không áp hạn mức 5h/tuần (unlimited) — chỉ theo dõi credit.
                </p>
              ) : null}

              {data.fiveHour ? (
                <WindowBlock
                  title="Dùng trong phiên (5 giờ)"
                  usedPct={data.fiveHour.pctUsed}
                  resets={data.fiveHour.resetsAtMs !== undefined ? data.fiveHour.resetsAtMs - now : undefined}
                />
              ) : null}

              {data.weekly ? (
                <WindowBlock
                  title="Dùng trong tuần"
                  usedPct={data.weekly.pctUsed}
                  resets={data.weekly.resetsAtMs !== undefined ? data.weekly.resetsAtMs - now : undefined}
                />
              ) : null}

              {data.monthly ? (
                <WindowBlock
                  title="Dùng trong tháng"
                  usedPct={data.monthly.pctUsed}
                  resets={data.monthly.resetsAtMs !== undefined ? data.monthly.resetsAtMs - now : undefined}
                  right={`${data.monthly.pctUsed}% đã dùng · ${fmtInt(data.monthly.used)}/${fmtInt(data.monthly.allowance)}`}
                />
              ) : null}

              {exceeded ? (
                <p className="mb-4 text-[11px] text-amber-400">
                  Đã chạm hạn mức cửa sổ — model trả phí tạm dừng tới khi reset (model miễn phí vẫn chạy).
                </p>
              ) : null}

              {/* credit còn lại */}
              {data.credits ? (
                <div className="mt-4 pt-4 border-t border-obsidian-border/60">
                  <p className="text-[10px] uppercase tracking-wider text-obsidian-muted">Credit còn lại</p>
                  <p className="text-[15px] text-obsidian-text mt-0.5 font-mono">
                    {fmtInt(data.credits.totalRemaining)} <span className="text-xs text-obsidian-muted">credits</span>
                  </p>
                  <p className="text-[10px] font-mono text-obsidian-muted mt-1">
                    tháng {fmtInt(data.credits.monthlyRemaining)}
                    {data.credits.purchasedRemaining > 0 ? ` · mua thêm ${fmtInt(data.credits.purchasedRemaining)}` : ''}
                    {data.credits.freeRemaining > 0 ? ` · tặng ${fmtInt(data.credits.freeRemaining)}` : ''}
                    {data.monthly?.planId ? ` · gói ${data.monthly.planId}` : ''}
                    {' '}(1 credit ≈ $1 model usage)
                  </p>
                  {!data.monthly ? (
                    <p className="text-[10px] font-mono text-obsidian-muted/80 mt-1">
                      Chưa xác định hạn mức tháng — đặt <span className="text-obsidian-text">COMMAND_CODE_MONTHLY_CREDITS</span> trong .env
                    </p>
                  ) : null}
                </div>
              ) : null}

              <p className="mt-2 text-[10px] text-obsidian-muted/80 font-mono flex items-center justify-between">
                <span>Cache server 60s {data.fetchedAt ? `· cập nhật ${new Date(data.fetchedAt).toLocaleTimeString('vi-VN')}` : ''}</span>
                <a href="https://commandcode.ai/usage" target="_blank" rel="noreferrer" className="cursor-pointer text-accent-cyan hover:underline inline-flex items-center gap-0.5">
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

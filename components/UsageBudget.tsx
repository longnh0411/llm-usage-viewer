'use client';

import { useCallback, useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import { fmtTokens, fmtInt } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';

interface Budget {
  provider: string;
  period: string;
  limitTokens: number;
  usedTokens: number;
  pct: number;
  remainingTokens: number;
}

interface ProvidersResp {
  /** Ngân sách tự cấu hình (data/usage-limits.json — file tay, UI chỉ đọc) */
  budgets?: Budget[];
  providers?: { provider: string; req: number; tokens5h: number; tokensWeek: number }[];
  error?: string;
}

/** 3 mốc màu: 0–60% xanh lá, 60–80% vàng, >80% đỏ lè */
function budgetTone(pct: number): { bar: string; text: string } {
  if (pct <= 60) return { bar: 'bg-emerald-500', text: 'text-accent-emerald' };
  if (pct <= 80) return { bar: 'bg-amber-500', text: 'text-accent-amber' };
  return { bar: 'bg-red-500', text: 'text-red-400' };
}

const shortProvider = (p: string): string => p.replace(/^account:/, '');

/** Widget read-only: token đã dùng / credit còn lại theo provider, cửa sổ 5 giờ + tuần.
 *  Không còn phần cấu hình limit (bỏ theo y/c) — ngân sách đặt tay trong data/usage-limits.json. */
export function UsageBudget({ nonce }: { nonce?: number }) {
  const [data, setData] = useState<ProvidersResp | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/limits');
      const d = (await r.json()) as ProvidersResp;
      setData(d);
    } catch (e) {
      setData({ error: e instanceof Error ? e.message : String(e) });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, nonce]);

  if (loading || data === null) {
    return (
      <section className="glass rounded-2xl p-5" data-purpose="usage-budget">
        <SkeletonBlock className="h-20 w-full" />
      </section>
    );
  }

  const providers = data.providers ?? [];
  const budgets = data.budgets ?? [];
  const budgetFor = (provider: string, period: '5h' | 'week'): Budget | undefined =>
    budgets.find((b) => b.provider === provider && b.period === period);

  return (
    <section className="glass rounded-2xl p-5" data-purpose="usage-budget">
      <div className="flex items-center gap-2.5 pb-4 mb-1 border-b border-obsidian-border/80">
        <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
          <Gauge className="w-4 h-4" />
        </span>
        <div>
          <h2 className="text-sm font-bold text-obsidian-text tracking-wide">Token / credit theo provider</h2>
          <p className="text-xs text-obsidian-muted">
            Đã dùng trong session 5 giờ &amp; tuần — đo từ DB sống của máy này (credit = phần còn lại khi có ngân sách)
          </p>
        </div>
      </div>

      {data.error ? (
        <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-sm text-red-300">{data.error}</div>
      ) : null}

      {providers.length === 0 ? (
        <p className="mt-4 py-6 text-center text-sm text-obsidian-muted">
          DB sống chưa có request nào theo provider.
        </p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {/* header cột */}
          <div className="hidden lg:grid grid-cols-[190px_1fr_1fr] gap-3 text-[10px] font-mono uppercase tracking-wider text-obsidian-muted px-3">
            <span>Provider</span>
            <span>Session 5 giờ</span>
            <span>Tuần (7 ngày)</span>
          </div>
          {providers.map((p) => {
            const b5 = budgetFor(p.provider, '5h');
            const bw = budgetFor(p.provider, 'week');
            return (
              <div
                key={p.provider}
                className="grid grid-cols-1 lg:grid-cols-[190px_1fr_1fr] gap-3 glass-thin rounded-xl px-3.5 py-3 items-center"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="h-6 w-6 shrink-0 rounded-md bg-violet-950/60 border border-violet-800/40 flex items-center justify-center font-bold text-accent-violetbright text-[10px] uppercase">
                    {shortProvider(p.provider).slice(0, 2)}
                  </span>
                  <span className="font-mono text-xs text-obsidian-text truncate" title={p.provider}>
                    {shortProvider(p.provider)}
                  </span>
                  <span className="shrink-0 text-[10px] font-mono text-obsidian-muted">{fmtInt(p.req)} req</span>
                </div>

                <WindowCell used={p.tokens5h} budget={b5} />
                <WindowCell used={p.tokensWeek} budget={bw} />
              </div>
            );
          })}
          {budgets.length > 0 ? (
            <p className="text-[10px] font-mono text-obsidian-muted">
              {budgets.length} ngân sách tự cấu hình — sửa bằng tay trong <code>data/usage-limits.json</code> (period: 5h/day/week/month).
            </p>
          ) : (
            <p className="text-[10px] font-mono text-obsidian-muted">
              Muốn hiện “credit còn lại” cho provider nào, thêm ngân sách vào <code>data/usage-limits.json</code> (period: 5h/day/week/month).
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function WindowCell({ used, budget }: { used: number; budget?: Budget }) {
  const tone = budget ? budgetTone(budget.pct) : null;
  return (
    <div className="min-w-0">
      <div className="flex items-baseline gap-2 font-mono text-xs whitespace-nowrap">
        <span className={tone ? tone.text : 'text-obsidian-text'}>{fmtTokens(used)}</span>
        {budget ? (
          <span className="text-[11px] text-obsidian-muted">
            / {fmtTokens(budget.limitTokens)} · <span className={tone?.text}>{budget.pct}%</span>
          </span>
        ) : (
          <span className="text-[11px] text-obsidian-muted/70">5h · tuần token total</span>
        )}
      </div>
      <div className="mt-1 h-2.5 rounded-full bg-obsidian-800 overflow-hidden">
        {tone && budget ? (
          <div
            className={`h-full rounded-full transition-all ${tone.bar}`}
            style={{ width: `${Math.min(100, Math.max(budget.pct > 0 ? 2 : 0, budget.pct))}%` }}
          />
        ) : null}
      </div>
      {budget ? (
        <div className={`mt-1 text-[10px] font-mono ${budget.remainingTokens > 0 ? 'text-accent-emerald' : 'text-red-400'}`}>
          còn {fmtTokens(budget.remainingTokens)}
        </div>
      ) : null}
    </div>
  );
}

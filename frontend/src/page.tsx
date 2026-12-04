'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Database,
  Sparkles,
} from 'lucide-react';
import type { SourceInfoDto } from '@/lib/types';
import { DailyChart } from '@/app/_components/DailyChart';
import { QuotaCards } from '@/app/_components/QuotaCards';
import { ProviderKeys } from '@/app/_components/ProviderKeys';
import { DashboardSkeleton } from '@/app/_components/DashboardSkeleton';
import { DashboardHeader } from '@/app/_components/DashboardHeader';
import { KpiCard } from '@/app/_components/KpiCard';
import { RoutingFlow } from '@/app/_components/RoutingFlow';
import type { DailyTotals } from '@/app/_components/DailyChart';

interface SourcesResp {
  sources: SourceInfoDto[];
  selfLabel: string;
}

const WINDOWS: { id: string; label: string }[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: '7d', label: '1 tuần' },
  { id: '30d', label: '1 tháng' },
  { id: '90d', label: '3 tháng' },
  { id: 'all', label: 'Tất cả' },
];

const SOURCE_STORAGE_KEY = 'zuv-source';

export default function DashboardPage() {
  const [sources, setSources] = useState<SourceInfoDto[]>([]);
  const [source, setSource] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [win, setWin] = useState('today');
  const [totals, setTotals] = useState<DailyTotals | null>(null);
  const [nonce, setNonce] = useState(0);
  const [keysOpen, setKeysOpen] = useState(false);

  /* đổi nguồn + nhớ lựa chọn cho lần reload sau */
  const selectSource = useCallback((id: string) => {
    setSource(id);
    try {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, id);
    } catch {
      /* bỏ qua khi localStorage bị chặn */
    }
  }, []);

  /* sources: khôi phục nguồn đã chọn, nếu không còn thì mặc định DB sống */
  useEffect(() => {
    fetch('/api/sources')
      .then((r) => r.json())
      .then((d: SourcesResp) => {
        setSourcesLoading(false);
        setSources(d.sources ?? []);
        let saved: string | null = null;
        try {
          saved = window.localStorage.getItem(SOURCE_STORAGE_KEY);
        } catch {
          /* bỏ qua khi localStorage bị chặn */
        }
        const list = d.sources ?? [];
        const preferred = list.find((s) => s.id === saved) ?? list[0];
        setSource(preferred?.id ?? '');
      })
      .catch(() => {
        setSourcesLoading(false);
        setError('Không tải được danh sách nguồn dữ liệu');
      });
  }, [nonce]);

  /* phần trăm tiết kiệm cache */
  const totalIn = totals ? totals.fresh + totals.cache + totals.out + totals.reas : 0;
  const cachePct = totals && totalIn > 0 ? Math.round((totals.cache / totalIn) * 100) : 0;

  const refresh = () => setNonce((n) => n + 1);

  return (
    <div className="h-screen flex flex-col overflow-hidden aurora-bg">
      <DashboardHeader
        sources={sources}
        source={source}
        sourcesLoading={sourcesLoading}
        onSelectSource={selectSource}
        onRefresh={refresh}
      />

      <ProviderKeys open={keysOpen} onClose={() => setKeysOpen(false)} />

      <div className="w-full flex-1 min-h-0 overflow-y-auto flex flex-col gap-5 px-4 lg:px-8 pt-4 lg:pt-6 pb-6 lg:flex-row lg:items-start lg:gap-6">
        <div className="flex min-w-0 flex-1 flex-col gap-5">
          {/* ===================== HẠN MỨC PROVIDER ===================== */}
          <div className="glass-strong glass-hover rounded-2xl p-4 shadow-2xl">
            <QuotaCards onOpenSettings={() => setKeysOpen(true)} />
          </div>

          {/* ===================== THỐNG KÊ SỬ DỤNG ===================== */}
          <div className="glass-strong glass-hover min-w-0 space-y-6 rounded-2xl p-4 shadow-2xl">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <span className="text-lg">📈</span>
                <h2 className="text-base font-bold tracking-tight text-obsidian-text">Thống kê sử dụng</h2>
              </div>
              {/* ===================== FILTER BAR ===================== */}
              <div className="glass-thin flex items-center gap-1 overflow-x-auto rounded-full p-1">
                {WINDOWS.map((w) => (
                  <button
                    key={w.id}
                    onClick={() => setWin(w.id)}
                    className={`cursor-pointer px-3 py-1 text-xs font-medium rounded-full transition-colors flex items-center gap-1.5 ${
                      win === w.id
                        ? 'bg-accent-violet text-white shadow-sm'
                        : 'text-obsidian-muted hover:text-obsidian-text'
                    }`}
                  >
                    {win === w.id ? <span className="w-1.5 h-1.5 rounded-full bg-white animate-pulse" /> : null}
                    {w.label}
                  </button>
                ))}
              </div>
            </div>

            {sources.length === 0 ? (
              sourcesLoading ? (
                <DashboardSkeleton />
              ) : (
                <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 p-6 text-sm text-amber-200">
                  <p className="font-medium">Chưa tìm thấy nguồn session nào.</p>
                  <ul className="mt-2 list-disc space-y-1 text-obsidian-muted">
                    <li>
                      Cần lịch sử <code>~/.claude/projects/**.jsonl</code> (Claude Code) hoặc{' '}
                      <code>~/.local/share/opencode/opencode.db</code> (OpenCode).
                    </li>
                    <li>
                      Đặt <code>OPENCODE_DB_PATH</code> trong <code>.env</code> nếu DB OpenCode ở chỗ khác.
                    </li>
                  </ul>
                </div>
              )
            ) : (
              <>
                {error ? (
                  <div className="rounded-xl border border-red-900/60 bg-red-950/40 px-4 py-2 text-sm text-red-300">
                    {error}
                  </div>
                ) : null}

                {/* ===================== KPI ===================== */}
                <section aria-label="Tổng quan Token và Yêu Cầu">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-6">
                    <KpiCard
                      label="Input"
                      accent="emerald"
                      icon={<ArrowDownLeft className="w-3.5 h-3.5 text-accent-emerald" />}
                      cap="Prompt gốc từ sessions"
                      value={totals?.fresh ?? 0}
                      ready={!!totals}
                    />
                    <KpiCard
                      label="Input Cache"
                      accent="amber"
                      icon={<Database className="w-3.5 h-3.5 text-accent-amber" />}
                      cap={cachePct > 0 ? `Tiết kiệm chi phí cache (${cachePct}%)` : 'Phần serve từ prompt cache'}
                      value={totals?.cache ?? 0}
                      ready={!!totals}
                    />
                    <KpiCard
                      label="Output"
                      accent="cyan"
                      icon={<ArrowUpRight className="w-3.5 h-3.5 text-accent-cyan" />}
                      cap="Token hoàn thành sinh ra"
                      value={totals?.out ?? 0}
                      ready={!!totals}
                    />
                    <KpiCard
                      label="Thinking"
                      accent="violet"
                      icon={<Sparkles className="w-3.5 h-3.5 text-accent-violetbright" />}
                      cap="Reasoning tokens nội tại"
                      value={totals?.reas ?? 0}
                      ready={!!totals}
                    />
                  </div>
                </section>

                {/* ===================== CHART ===================== */}
                <DailyChart source={source} win={win} onTotals={setTotals} nonce={nonce} />
              </>
            )}
          </div>
        </div>

        {/* ===================== LUỒNG GỌI API ===================== */}
        <aside className="w-full shrink-0 lg:w-[440px] lg:sticky lg:top-0">
          <RoutingFlow />
        </aside>
      </div>
    </div>
  );
}

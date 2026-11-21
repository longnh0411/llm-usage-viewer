'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Database,
  Search,
  Sparkles,
} from 'lucide-react';
import type { SourceInfoDto } from '@/lib/types';
import type { SessionRow } from '@/lib/types';
import { DailyChart } from '@/app/_components/DailyChart';
import { DataSyncDialog } from '@/app/_components/DataSyncDialog';
import { SessionDrawer } from '@/app/_components/SessionDrawer';
import { QuotaCards } from '@/app/_components/QuotaCards';
import { ProviderKeys } from '@/app/_components/ProviderKeys';
import { DashboardSkeleton, SessionListSkeleton } from '@/app/_components/DashboardSkeleton';
import { DashboardHeader } from '@/app/_components/DashboardHeader';
import { RouterPanel } from '@/app/_components/RouterPanel';
import { KpiCard } from '@/app/_components/KpiCard';
import { SessionCard } from '@/app/_components/SessionCard';
import type { DailyTotals } from '@/app/_components/DailyChart';
import { fmtInt } from '@/lib/format';

interface SourcesResp {
  sources: SourceInfoDto[];
  selfLabel: string;
}
interface SessionsResp {
  sessions: SessionRow[];
  hiddenEmpty?: number;
  error?: string;
}

const WINDOWS: { id: string; label: string }[] = [
  { id: 'today', label: 'Hôm nay' },
  { id: '7d', label: '1 tuần' },
  { id: '30d', label: '1 tháng' },
  { id: '90d', label: '3 tháng' },
  { id: 'all', label: 'Tất cả' },
];

const PAGE_SIZE = 4;
const SOURCE_STORAGE_KEY = 'zuv-source';

export default function DashboardPage() {
  const [sources, setSources] = useState<SourceInfoDto[]>([]);
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [, setHiddenEmpty] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sourcesLoading, setSourcesLoading] = useState(true);
  const [win, setWin] = useState('today');
  const [totals, setTotals] = useState<DailyTotals | null>(null);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [nonce, setNonce] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [openHistory, setOpenHistory] = useState<string[]>([]);
  const [keysOpen, setKeysOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  /* đổi nguồn + nhớ lựa chọn cho lần reload sau */
  const selectSource = useCallback((id: string) => {
    setSource(id);
    try {
      window.localStorage.setItem(SOURCE_STORAGE_KEY, id);
    } catch {
      /* bỏ qua khi localStorage bị chặn */
    }
  }, []);

  /* keyboard ⌘K → focus search */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* sources: khôi phục nguồn đã chọn, nếu không còn thì mặc định DB sống */
  useEffect(() => {
    fetch('/api/sources')
      .then((r) => r.json())
      .then((d: SourcesResp) => {
        setSourcesLoading(false);
        setSources(d.sources);
        let saved: string | null = null;
        try {
          saved = window.localStorage.getItem(SOURCE_STORAGE_KEY);
        } catch {
          /* bỏ qua khi localStorage bị chặn */
        }
        const preferred =
          d.sources.find((s) => s.id === saved) ??
          d.sources[0];
        setSource(preferred?.id ?? '');
      })
      .catch(() => {
        setSourcesLoading(false);
        setError('Không tải được danh sách nguồn dữ liệu');
      });
  }, [nonce]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

  /* sessions list (server filter) — reset page khi lọc / đổi nguồn */
  useEffect(() => {
    if (!source) return;
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ source });
    if (debouncedQ) params.set('q', debouncedQ);
    fetch(`/api/sessions?${params}`)
      .then((r) => r.json())
      .then((d: SessionsResp) => {
        setSessions(d.sessions);
        setHiddenEmpty(d.hiddenEmpty ?? 0);
        if (d.error) setError(d.error);
        setPage(1);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [source, debouncedQ, nonce]);

  const selected = sources.find((s) => s.id === source);

  /* phân trang */
  const pageCount = Math.max(1, Math.ceil(sessions.length / PAGE_SIZE));
  const pageRows = sessions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  /* phần trăm tiết kiệm cache */
  const totalIn = totals ? totals.fresh + totals.cache + totals.out + totals.reas : 0;
  const cachePct = totals && totalIn > 0 ? Math.round((totals.cache / totalIn) * 100) : 0;

  const refresh = () => setNonce((n) => n + 1);

  /* xuất JSON timeline của cửa sổ hiện tại */
  const exportJson = useCallback(async () => {
    try {
      const res = await fetch(`/api/daily?source=${encodeURIComponent(source)}&window=${win}`);
      const data = await res.json();
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `llm-usage-viewer-${win}-${new Date().toISOString().slice(0, 10).split('-').reverse().join('-')}.json`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch {
      /* bỏ qua lỗi tải */
    }
  }, [source, win]);

  const toggleChildren = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const copyId = async (id: string) => {
    try { await navigator.clipboard.writeText(id); } catch { /* bỏ qua */ }
  };

  const openSession = (next: string) => {
    if (openId && openId !== next) setOpenHistory((h) => [...h.slice(-9), openId]);
    setOpenId(next);
  };
  const closeSession = () => {
    setOpenId(null);
    setOpenHistory([]);
  };
  const backSession = () => {
    const prev = openHistory[openHistory.length - 1];
    setOpenHistory((h) => h.slice(0, -1));
    setOpenId(prev ?? null);
  };

  return (
    <div className="h-screen flex flex-col overflow-hidden aurora-bg">
      <DashboardHeader
        sources={sources}
        source={source}
        sourcesLoading={sourcesLoading}
        onSelectSource={selectSource}
        onRefresh={refresh}
        onExportJson={exportJson}
        onOpenSync={() => setSyncOpen(true)}
      />

      <ProviderKeys open={keysOpen} onClose={() => setKeysOpen(false)} />
      <DataSyncDialog open={syncOpen} onClose={() => setSyncOpen(false)} />

      <div className="w-full flex-1 min-h-0 overflow-y-auto xl:overflow-hidden flex flex-col gap-5 px-4 lg:px-8 pt-4 lg:pt-6 pb-6">
        <main className="flex-1 min-h-0 min-w-0">
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(0,7fr)_minmax(0,3fr)] gap-6 xl:h-full">
        <div className="flex min-w-0 flex-col gap-6 xl:h-full xl:overflow-y-auto">
        {/* ===================== HẠN MỨC PROVIDER ===================== */}
        {/* Tạm ẩn — hạn mức đã lên thanh menu (QuotaStrip trong DashboardHeader).
            Bỏ class "hidden" để hiện lại khối card đầy đủ. */}
        <div className="glass-strong glass-hover hidden rounded-2xl p-4 shadow-2xl">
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
              <li>Đặt <code>OPENCODE_DB_PATH</code> trong <code>.env</code> nếu DB OpenCode ở chỗ khác.</li>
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

        {/* ===================== ROUTER LLM ===================== */}
        <RouterPanel />
        </div>

        <aside className="glass-strong glass-hover flex min-w-0 flex-col xl:h-full xl:overflow-hidden rounded-2xl p-4 shadow-2xl">
        {sources.length > 0 ? (
          <>
            {/* ===================== SESSIONS ===================== */}
            <section className="flex flex-col gap-4 xl:h-full xl:min-h-0">
              <div className="flex shrink-0 flex-col justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-lg">📁</span>
                  <h2 className="text-base font-bold text-obsidian-text tracking-tight">
                    Phiên làm việc gần đây
                  </h2>
                </div>
                <div className="flex flex-col items-stretch gap-3">
                  <div className="relative w-full">
                    <Search className="w-4 h-4 text-obsidian-muted absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      ref={searchRef}
                      value={q}
                      onChange={(e) => setQ(e.target.value)}
                      placeholder="Tìm theo tiêu đề hoặc thư mục dự án..."
                      className="glass-thin w-full focus:border-accent-violet focus:ring-1 focus:ring-accent-violet text-xs rounded-full pl-9 pr-14 py-2 text-obsidian-text placeholder-obsidian-muted transition-all"
                    />
                    <kbd className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono bg-obsidian-800 text-obsidian-muted px-1.5 py-0.5 rounded border border-obsidian-border">
                      ⌘K
                    </kbd>
                  </div>
                </div>
              </div>

              <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
                {loading && sessions.length === 0 ? (
                  <SessionListSkeleton />
                ) : null}
                {pageRows.length === 0 && !loading ? (
                  <p className="py-8 text-center text-sm text-obsidian-muted">
                    Không có phiên nào khớp bộ lọc trong nguồn này.
                  </p>
                ) : null}
                {pageRows.map((s, i) => (
                  <SessionCard
                    key={s.id}
                    s={s}
                    isActive={page === 1 && i === 0}
                    expanded={expanded.has(s.id)}
                    onToggle={() => toggleChildren(s.id)}
                    onCopy={copyId}
                    onOpen={() => openSession(s.id)}
                    onOpenChild={openSession}
                  />
                ))}
              </div>

              {pageCount > 1 ? (
                <div className="flex shrink-0 flex-col items-center justify-between gap-4 pt-3 text-xs text-obsidian-muted font-mono">
                  <div className="text-center">
                    Hiển thị {(page - 1) * PAGE_SIZE + 1} -{' '}
                    {Math.min(page * PAGE_SIZE, sessions.length)} của {fmtInt(sessions.length)} phiên
                    hoạt động
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <button
                      disabled={page === 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="glass-thin cursor-pointer rounded px-2.5 py-1 text-obsidian-text transition-colors hover:bg-white/10 disabled:opacity-50"
                    >
                      Trước
                    </button>
                    {Array.from({ length: pageCount }, (_, i) => i + 1)
                      .slice(Math.max(0, page - 3), Math.max(0, page - 3) + 5)
                      .map((p) => (
                        <button
                          key={p}
                          onClick={() => setPage(p)}
                          className={`cursor-pointer px-2 py-1 border border-obsidian-border rounded ${
                            p === page
                              ? 'glass-thin text-obsidian-text'
                              : 'text-obsidian-muted hover:text-obsidian-text'
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    <button
                      disabled={page === pageCount}
                      onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                      className="glass-thin cursor-pointer rounded px-2.5 py-1 text-obsidian-text transition-colors hover:bg-white/10"
                    >
                      Tiếp
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
        </aside>
        </div>
      </main>
      </div>

      {/* ===================== SESSION DRAWER (Jira-style) ===================== */}
      <SessionDrawer
        openId={openId}
        source={source}
        sourceKind={selected?.kind ?? null}
        sourceLabel={selected?.label ?? ''}
        onClose={closeSession}
        onOpenSession={openSession}
        onBack={backSession}
        canBack={openHistory.length > 0}
      />
    </div>
  );
}

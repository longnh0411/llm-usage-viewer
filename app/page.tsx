'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Calendar,
  ChevronDown,
  Clock,
  Cpu,
  Database,
  DatabaseZap,
  Download,
  ExternalLink,
  Folder,
  Play,
  RefreshCw,
  Search,
  Sparkles,
  Terminal,
} from 'lucide-react';
import type { SourceInfoDto } from '@/lib/types';
import type { SessionRow } from '@/lib/types';
import { DailyChart, keyVi } from '@/components/DailyChart';
import { ProviderNav } from '@/components/ProviderNav';
import { ThemeToggle } from '@/components/ThemeToggle';
import { DataSyncDialog } from '@/components/DataSyncDialog';
import { SessionDrawer } from '@/components/SessionDrawer';
import { OllamaQuota } from '@/components/OllamaQuota';
import { QuotaRail } from '@/components/QuotaRail';
import { ProviderKeys } from '@/components/ProviderKeys';
import { DashboardSkeleton, SessionListSkeleton } from '@/components/DashboardSkeleton';
import { useCountUp } from '@/components/useCountUp';
import type { DailyTotals } from '@/components/DailyChart';
import { fmtInt, fmtRelative, fmtSourceBytes } from '@/lib/format';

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

const projectName = (dir: string | null): string =>
  dir ? (dir.split('/').filter(Boolean).pop() ?? dir) : '—';

/** tách số + đơn vị kiểu mockup: 413.1 M / 1.06 B / 776 K */
function fmtSplit(v: number): { num: string; unit: string } {
  const av = Math.abs(v);
  if (av >= 1_000_000_000) return { num: (v / 1_000_000_000).toFixed(2), unit: 'B' };
  if (av >= 1_000_000) return { num: (v / 1_000_000).toFixed(1), unit: 'M' };
  if (av >= 1_000) return { num: Math.round(v / 1_000).toString(), unit: 'K' };
  return { num: fmtInt(v), unit: '' };
}

const PAGE_SIZE = 4;
const SOURCE_STORAGE_KEY = 'zuv-source';

export default function DashboardPage() {
  const [sources, setSources] = useState<SourceInfoDto[]>([]);
  const [source, setSource] = useState('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [hiddenEmpty, setHiddenEmpty] = useState(0);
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
          d.sources.find((s) => s.kind === 'live') ??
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

  /*-percent tiết kiệm cache */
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
      {/* ===================== HEADER ===================== */}
      <header className="glass-strong shrink-0 z-40 px-4 lg:px-8 py-3.5 shadow-2xl">
        <div className="max-w-[1720px] mx-auto flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-violet-600 via-indigo-600 to-purple-800 p-0.5 shadow-[0_0_25px_-4px_rgba(139,92,246,0.35)] flex items-center justify-center shrink-0">
              <div className="w-full h-full bg-obsidian-900 rounded-[7px] flex items-center justify-center">
                <Cpu className="w-5 h-5 text-accent-violetbright" />
              </div>
            </div>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-lg font-bold tracking-tight text-obsidian-text flex items-center gap-2">
                  LLM Usage Viewer
                </h1>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
            <div className="glass-thin flex items-center gap-2 px-2.5 py-1.5 rounded-full text-xs text-obsidian-muted">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              <span className="font-mono text-emerald-400 text-[11px] tracking-wide">LIVE SYNC</span>
            </div>

            <button
              onClick={refresh}
              title="Làm mới dữ liệu"
              className=" cursor-pointer glass-thin rounded-full p-2 hover:bg-white/10 text-obsidian-muted hover:text-obsidian-text transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <button
              onClick={exportJson}
              className=" cursor-pointer glass-thin inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full hover:bg-white/10 text-xs text-obsidian-text hover:text-obsidian-text transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-obsidian-muted" />
              <span>Xuất JSON</span>
            </button>

            <button
              onClick={() => setSyncOpen(true)}
              title="Đồng bộ data ZCode qua GitHub Release"
              className="glass-thin inline-flex cursor-pointer items-center gap-1.5 px-3 py-1.5 rounded-full hover:bg-white/10 text-xs text-obsidian-text transition-colors"
            >
              <DatabaseZap className="w-3.5 h-3.5 text-accent-violetbright" />
              <span>Đồng bộ</span>
            </button>

            <ThemeToggle />
            <div className="h-8 w-8 rounded-lg bg-gradient-to-tr from-obsidian-750 to-obsidian-700 border border-obsidian-border flex items-center justify-center font-mono text-xs font-semibold text-white ml-1">
              N
            </div>
          </div>
        </div>
      </header>

      {/* RAIL TRÁI kiểu macOS dock (fixed) */}
      <ProviderNav sources={sources} source={source} onSelect={selectSource} />
      {/* RAIL PHẢI: hạn mức các provider + cấu hình API key */}
      <QuotaRail onOpenSettings={() => setKeysOpen(true)} />
      <ProviderKeys open={keysOpen} onClose={() => setKeysOpen(false)} />
      <DataSyncDialog open={syncOpen} onClose={() => setSyncOpen(false)} />

      <div className="w-full flex-1 min-h-0 overflow-y-auto flex flex-col lg:flex-row items-start gap-5 pl-[112px] pr-[118px] pt-4 lg:pt-6 pb-6">
        <main className="flex-1 min-w-0 space-y-6 lg:pt-0">
        {/* ===================== FILTER BAR ===================== */}
        <section className="glass flex flex-col md:flex-row items-stretch md:items-center justify-between gap-4 p-2.5 rounded-2xl">
          <div className="flex items-center overflow-x-auto gap-1 bg-obsidian-950/70 p-1 rounded-full border border-obsidian-border/60">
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

          {totals?.range?.from ? (
            <div className="glass-thin flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs text-obsidian-muted font-mono">
              <Calendar className="w-3.5 h-3.5 text-accent-violetbright" />
              <span className="text-obsidian-text font-medium">{keyVi(totals.range.from)}</span>
              <span className="text-obsidian-muted">→</span>
              <span className="text-obsidian-text font-medium">{keyVi(totals.range.to)}</span>
            </div>
          ) : null}
        </section>

        {sources.length === 0 ? (
          sourcesLoading ? (
            <DashboardSkeleton />
          ) : (
          <div className="rounded-xl border border-amber-500/30 bg-amber-950/30 p-6 text-sm text-amber-200">
            <p className="font-medium">Chưa tìm thấy DB nào.</p>
            <ul className="mt-2 list-disc space-y-1 text-obsidian-muted">
              <li>
                Đặt <code>ZCODE_DB_DIR</code> trong <code>.env</code> trỏ tới folder chứa{' '}
                <code>db.sqlite</code> (mặc định <code>~/.zcode/cli/db</code>).
              </li>
              <li>Khi máy khác chạy app, provider card sẽ hiện DB sống của máy đó</li>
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

            {/* ===================== SESSIONS ===================== */}
            <section className="space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="flex items-center gap-2">
                  <span className="text-lg">📁</span>
                  <h2 className="text-base font-bold text-obsidian-text tracking-tight">
                    Danh sách session làm việc gần đây
                  </h2>
                </div>
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <div className="relative min-w-[280px] lg:min-w-[360px]">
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
                  <div className="glass-thin text-xs font-mono text-obsidian-muted flex items-center gap-1.5 px-3 py-2 rounded-full shrink-0 whitespace-nowrap">
                    <span className="text-obsidian-text font-medium">{fmtInt(sessions.length)}</span>
                    <span>phiên</span>
                    <span>·</span>
                    <span>{hiddenEmpty > 0 ? `ẩn ${fmtInt(hiddenEmpty)} phiên rỗng` : 'không ẩn gì'}</span>
                    <span>·</span>
                    <span className="text-accent-cyan">nguồn: {selected ? `${selected.label} (${selected.kind === 'live' ? 'live' : selected.kind === 'opencode' ? 'sqlite' : 'jsonl'})` : '—'}</span>
                  </div>
                </div>
              </div>

              <div className="space-y-2.5">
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
                <div className="flex flex-col sm:flex-row items-center justify-between gap-4 pt-3 text-xs text-obsidian-muted font-mono">
                  <div>
                    Hiển thị {(page - 1) * PAGE_SIZE + 1} -{' '}
                    {Math.min(page * PAGE_SIZE, sessions.length)} của {fmtInt(sessions.length)} phiên
                    hoạt động
                  </div>
                  <div className="flex items-center gap-2">
                    <button 
                      disabled={page === 1}
                      onClick={() => setPage((p) => Math.max(1, p - 1))}
                      className="cursor-pointer px-2.5 py-1 rounded bg-obsidian-900 border border-obsidian-border hover:bg-obsidian-800 text-obsidian-text disabled:opacity-50"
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
                              ? 'text-obsidian-text bg-obsidian-800'
                              : 'text-obsidian-muted hover:text-obsidian-text'
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    <button 
                      disabled={page === pageCount}
                      onClick={() => setPage((p) => Math.min(pageCount, p + 1))}
                      className="cursor-pointer px-2.5 py-1 rounded bg-obsidian-900 border border-obsidian-border hover:bg-obsidian-800 text-obsidian-text"
                    >
                      Tiếp
                    </button>
                  </div>
                </div>
              ) : null}
            </section>
          </>
        )}
      </main>
      </div>

      {/* ===================== FOOTER ===================== */}
      <footer className="glass-thin shrink-0 px-4 lg:px-8 py-4 text-xs font-mono text-obsidian-muted shadow-2xl">
        <div className="max-w-[1720px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-500" />
            <span>
              Database: {selected ? `${selected.label}` : '—'}
              {selected?.kind === 'live' || selected?.kind === 'opencode' ? '.sqlite (Read-Only)' : ' (Read-Only)'}
            </span>
            <span>·</span>
            <span>Last sync: {selected ? fmtRelative(selected.mtimeMs) : '—'}</span>
          </div>
          <div className="flex items-center gap-4">
            <span>Tài liệu API</span>
            <span>Cấu hình ZCode</span>
            <span>Quy tắc tính Token</span>
          </div>
        </div>
      </footer>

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

      {/* ===================== HẠN MỨC OLLAMA (float) ===================== */}
    </div>
  );
}

/* ===================== KPI card (mockup) ===================== */

const KPI_ACCENTS: Record<string, { line: string; chipBg: string; value: string }> = {
  emerald: {
    line: 'from-emerald-500/40 via-emerald-400 to-transparent',
    chipBg: 'bg-emerald-500/10',
    value: 'text-accent-emerald',
  },
  amber: {
    line: 'from-amber-500/40 via-amber-400 to-transparent',
    chipBg: 'bg-amber-500/10',
    value: 'text-accent-amber',
  },
  cyan: {
    line: 'from-cyan-500/40 via-cyan-400 to-transparent',
    chipBg: 'bg-cyan-500/10',
    value: 'text-accent-cyan',
  },
  violet: {
    line: 'from-violet-500/40 via-violet-400 to-transparent',
    chipBg: 'bg-violet-500/10',
    value: 'text-accent-violetbright',
  },
  plain: {
    line: 'from-obsidian-700 via-obsidian-700 to-transparent',
    chipBg: 'bg-obsidian-800',
    value: 'text-obsidian-text',
  },
};

function KpiCard({
  label,
  accent,
  icon,
  cap,
  value,
  ready,
}: {
  label: string;
  accent: string;
  icon: React.ReactNode;
  cap: string;
  value: number;
  ready: boolean;
}) {
  const a = KPI_ACCENTS[accent] ?? KPI_ACCENTS.plain;
  const shown = useCountUp(value);
  const parsed = ready ? fmtSplit(shown) : { num: '—', unit: '' };
  return (
    <div className="glass glass-hover rounded-2xl p-4 relative overflow-hidden group transition-all">
      <div className={`absolute top-0 left-0 w-full h-[2px] bg-gradient-to-r ${a.line}`} />
      <div className="flex items-center justify-between text-obsidian-muted mb-2">
        <span className="text-xs font-medium tracking-wide uppercase">{label}</span>
        <span className={`p-1 rounded ${a.chipBg}`}>{icon}</span>
      </div>
      <div className={`text-2xl font-bold font-mono tracking-tight ${a.value}`}>
        {parsed.num}
        {parsed.unit ? <span className="text-base font-normal"> {parsed.unit}</span> : null}
      </div>
      <p className="text-[11px] text-obsidian-muted mt-1 truncate" title={cap}>
        {cap}
      </p>
    </div>
  );
}

/* ===================== Session card (mockup) ===================== */

function SessionCard({
  s,
  isActive,
  expanded,
  onToggle,
  onCopy,
  onOpen,
  onOpenChild,
}: {
  s: SessionRow;
  isActive: boolean;
  expanded: boolean;
  onToggle: () => void;
  onCopy: (id: string) => void;
  onOpen: () => void;
  onOpenChild: (id: string) => void;
}) {
  const fresh = Math.max(0, s.inputTokens - s.cacheRead);
  const lastModel = s.models[0];

  return (
    <article
      onClick={onOpen}
      title="Mở chi tiết phiên (panel bên phải)"
      className="glass glass-hover relative z-0 hover:z-40 rounded-2xl p-4 transition-all duration-200 cursor-pointer"
    >
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
        <div className="space-y-2 min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-accent-cyan hover:underline tracking-tight min-w-0 truncate max-w-full" title={s.title}>
              {s.title}
            </span>
            {isActive ? (
              <span className="chip-emerald text-[10px] px-1.5 py-0.5 rounded font-mono border">
                active
              </span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center gap-1 text-obsidian-muted bg-obsidian-950 px-2 py-0.5 rounded border border-obsidian-border">
              <Folder className="w-3 h-3 text-accent-amber" />
              <span className="font-mono text-obsidian-text text-[11px]">{projectName(s.directory)}</span>
            </div>
            {lastModel ? (
              <div className="chip-violet inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono whitespace-nowrap">
                <Cpu className="w-3 h-3" />
                <span>{lastModel}</span>
              </div>
            ) : null}
            {s.models.length > 1 ? (
              <span className="group relative inline-flex">
                <span className="text-[10px] font-mono text-obsidian-muted px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-border cursor-default">
                  ...
                </span>
                {/* hover: xuống hàng, hiện đủ model dạng chip */}
                <span className="pointer-events-none absolute left-full top-0 z-30 ml-1.5 hidden flex-col items-start gap-1 whitespace-nowrap rounded-lg border border-obsidian-border bg-obsidian-900/95 p-1.5 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.7)] group-hover:flex">
                  {s.models.map((m) => (
                    <span
                      key={m}
                      className="chip-violet inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[11px] font-mono"
                    >
                      <Cpu className="w-3 h-3" />
                      <span>{m}</span>
                    </span>
                  ))}
                </span>
              </span>
            ) : null}
            {s.agentCount > 0 ? (
              <button 
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle();
                }}
                className="cursor-pointer chip-amber inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[11px] font-mono transition-colors hover:brightness-110"
              >
                <Play className="w-2.5 h-2.5 fill-current" />
                <span>{s.agentCount} task trong phiên</span>
                <ChevronDown className={`w-3 h-3 ml-0.5 text-accent-amber/80 transition-transform ${expanded ? 'rotate-180' : ''}`} />
              </button>
            ) : null}
            <span className="text-obsidian-muted text-[11px] flex items-center gap-1 font-mono">
              <Clock className="w-3 h-3" />
              {fmtRelative(s.updated)}
            </span>
          </div>
          {expanded && s.children && s.children.length > 0 ? (
            <div className="space-y-1 border-l-2 border-violet-800/40 pl-3 py-1 mt-1">
              {s.children.map((c) => (
                <button 
                  key={c.id}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenChild(c.id);
                  }}
                  className="cursor-pointer w-full flex items-center gap-2 rounded-md bg-obsidian-950 px-2 py-1 hover:bg-obsidian-800 text-[11px] text-left"
                  title={c.title}
                >
                  <span className="min-w-0 truncate text-obsidian-text">↳ {c.title}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[10px] text-obsidian-muted">
                    <span className="text-accent-emerald">{fmtSplit(Math.max(0, c.inputTokens - c.cacheRead)).num + ' ' + fmtSplit(Math.max(0, c.inputTokens - c.cacheRead)).unit}</span>
                    <span className="text-accent-cyan">{fmtSplit(c.outputTokens).num} {fmtSplit(c.outputTokens).unit}</span>
                    <span>{fmtInt(c.reqCount)} req</span>
                  </span>
                </button>
              ))}
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between xl:justify-end gap-5 pt-3 xl:pt-0 border-t xl:border-t-0 border-obsidian-border/60">
          <div className="grid grid-cols-4 gap-x-6 gap-y-2 text-xs font-mono">
            <Metric label="Input" tone="text-accent-emerald" value={fmtSplit(fresh)} />
            <Metric label="Cache" tone="text-accent-amber" value={fmtSplit(s.cacheRead)} />
            <Metric label="Output" tone="text-accent-cyan" value={fmtSplit(s.outputTokens)} />
            <Metric label="Reas" tone="text-accent-violetbright" value={fmtSplit(s.reasoningTokens)} />
          </div>
          <div className="flex items-center gap-1 pl-2 border-l border-obsidian-border">
            <button 
              onClick={(e) => {
                e.stopPropagation();
                onCopy(s.id);
              }}
              title="Sao chép Session ID"
              className="cursor-pointer p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800 transition-colors"
            >
              <Terminal className="w-4 h-4" />
            </button>
            <button 
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              title="Chi tiết phiên (panel)"
              className="cursor-pointer p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800 transition-colors"
            >
              <ExternalLink className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </article>
  );
}

function Metric({
  label,
  tone,
  value,
}: {
  label: string;
  tone: string;
  value: { num: string; unit: string };
}) {
  return (
    <div>
      <span className="text-[10px] text-obsidian-muted uppercase block">{label}</span>
      <span className={`font-semibold ${tone}`}>
        {value.num}
        {value.unit ? <span className="text-[10px] font-normal"> {value.unit}</span> : null}
      </span>
    </div>
  );
}

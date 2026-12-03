'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { SourceInfoDto } from '@/lib/types';
import type { SessionRow } from '@/lib/types';
import { SessionListSkeleton } from '@/app/_components/DashboardSkeleton';
import { SessionCard } from '@/app/_components/SessionCard';
import { SessionDrawer } from '@/app/_components/SessionDrawer';
import { fmtInt } from '@/lib/format';

interface SessionsResp {
  sessions: SessionRow[];
  hiddenEmpty?: number;
  error?: string;
}

const PAGE_SIZE = 4;

/**
 * Panel "Phiên làm việc gần đây" — danh sách phiên + tìm kiếm + phân trang.
 *
 * Tách riêng để dùng chung cho trang dashboard (cột phải) và trang /sessions.
 */
export function SessionListPanel({
  source,
  sources,
  nonce,
  selected,
}: {
  source: string;
  sources: SourceInfoDto[];
  /** đổi khi bấm refresh → nạp lại danh sách */
  nonce: number;
  selected?: SourceInfoDto;
}) {
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [, setHiddenEmpty] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [openId, setOpenId] = useState<string | null>(null);
  const [openHistory, setOpenHistory] = useState<string[]>([]);
  const searchRef = useRef<HTMLInputElement | null>(null);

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

  const pageCount = Math.max(1, Math.ceil(sessions.length / PAGE_SIZE));
  const pageRows = sessions.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const toggleChildren = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const copyId = useCallback(async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
    } catch {
      /* bỏ qua */
    }
  }, []);

  const openSession = useCallback((next: string) => {
    setOpenId((cur) => {
      if (cur && cur !== next) setOpenHistory((h) => [...h.slice(-9), cur]);
      return next;
    });
  }, []);

  const closeSession = useCallback(() => {
    setOpenId(null);
    setOpenHistory([]);
  }, []);

  const backSession = useCallback(() => {
    setOpenHistory((h) => {
      const prev = h[h.length - 1];
      setOpenId(prev ?? null);
      return h.slice(0, -1);
    });
  }, []);

  if (sources.length === 0) return null;

  return (
    <>
      <aside className="glass-strong glass-hover flex min-w-0 flex-col xl:h-full xl:overflow-hidden rounded-2xl p-4 shadow-2xl">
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
            {loading && sessions.length === 0 ? <SessionListSkeleton /> : null}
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
                {Math.min(page * PAGE_SIZE, sessions.length)} của {fmtInt(sessions.length)} phiên hoạt
                động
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
                  className="glass-thin cursor-pointer rounded px-2.5 py-1 text-obsidian-text transition-colors hover:bg-white/10 disabled:opacity-50"
                >
                  Tiếp
                </button>
              </div>
            </div>
          ) : null}
        </section>
      </aside>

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
    </>
  );
}

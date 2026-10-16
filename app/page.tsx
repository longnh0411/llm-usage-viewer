'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import type { SessionRow, SourceInfoDto } from '@/lib/types';
import { fmtDateTime, fmtExact, fmtInt, fmtRelative, fmtSourceBytes, fmtTokens } from '@/lib/format';

interface SourcesResp {
  sources: SourceInfoDto[];
  selfLabel: string;
}
interface SessionsResp {
  sessions: SessionRow[];
  hiddenEmpty?: number;
  error?: string;
}

const projectName = (dir: string | null): string =>
  dir ? (dir.split('/').filter(Boolean).pop() ?? dir) : '—';

function StatChip({
  label,
  value,
  exact,
  tone,
}: {
  label: string;
  value: string;
  exact: string;
  tone: string;
}) {
  // khung cố định width + số căn phải để các card có cột số đều như bảng
  return (
    <span className="inline-flex w-24 items-baseline justify-between whitespace-nowrap" title={exact}>
      <span className="text-zinc-400 dark:text-zinc-500">{label}</span>
      <span className={`font-mono font-semibold tabular-nums ${tone}`}>{value}</span>
    </span>
  );
}

function SkeletonBlock({ className = '' }: { className?: string }) {
  // motion-safe: giữ khung xám nếu user bật giảm chuyển động (IAB reduced-motion)
  return <span className={`inline-block motion-safe:animate-pulse rounded-md bg-zinc-200/80 dark:bg-zinc-800/80 ${className}`} />;
}

/** Skeleton giả card phiên: 2 hàng khớp layout thật. */
function SkeletonCard() {
  return (
    <article className="rounded-xl border border-zinc-200 bg-white px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-baseline gap-3">
        <SkeletonBlock className="h-4 w-1/3" />
        <SkeletonBlock className="ml-auto h-3 w-16" />
      </div>
      <div className="mt-2 flex items-center gap-4">
        <SkeletonBlock className="h-3.5 w-24" />
        <SkeletonBlock className="h-3.5 w-20 hidden sm:inline-block" />
        <span className="ml-auto flex items-center gap-2">
          <SkeletonBlock className="h-3.5 w-16" />
          <SkeletonBlock className="h-3.5 w-16" />
          <SkeletonBlock className="h-3.5 w-14" />
          <SkeletonBlock className="h-3.5 w-12" />
        </span>
      </div>
    </article>
  );
}

function SessionCard({ s, source }: { s: SessionRow; source: string }) {
  const fresh = Math.max(0, s.inputTokens - s.cacheRead);
  const href = `/session/${encodeURIComponent(s.id)}?src=${encodeURIComponent(source)}`;
  return (
    <article className="rounded-xl border border-zinc-200 bg-white px-4 py-2.5 transition-colors hover:border-emerald-300 dark:border-zinc-800 dark:bg-zinc-900 dark:hover:border-emerald-700/60">
      <div className="flex items-baseline gap-3">
        <Link
          href={href}
          className="min-w-0 flex-1 truncate text-sm font-semibold text-emerald-700 hover:underline dark:text-emerald-400"
          title={s.title}
        >
          {s.title}
        </Link>
        <span className="shrink-0 text-[11px] text-zinc-400 dark:text-zinc-500" title={fmtDateTime(s.updated)}>
          {fmtRelative(s.updated)}
        </span>
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
        <span className="text-zinc-500 dark:text-zinc-400" title={s.directory ?? ''}>
          📁 {projectName(s.directory)}
        </span>
        {s.models.length > 0 ? (
          <span className="flex min-w-0 items-center gap-1" title={s.models.join(' · ')}>
            {s.models.slice(0, 2).map((m) => (
              <span
                key={m}
                className="max-w-[10rem] truncate rounded-full border border-sky-200 bg-sky-50 px-2 py-px font-mono text-[10.5px] text-sky-700 dark:border-sky-500/30 dark:bg-sky-500/10 dark:text-sky-300"
              >
                {m}
              </span>
            ))}
            {s.models.length > 2 ? (
              <span className="text-[10.5px] text-zinc-400" title={s.models.join(' · ')}>
                +{s.models.length - 2}
              </span>
            ) : null}
          </span>
        ) : null}
        <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1">
          <StatChip label="Input" value={fmtTokens(fresh)} exact={fmtExact(fresh)} tone="text-emerald-600 dark:text-emerald-400" />
          <StatChip label="Cache" value={fmtTokens(s.cacheRead)} exact={fmtExact(s.cacheRead)} tone="text-amber-600 dark:text-amber-400" />
          <StatChip label="Output" value={fmtTokens(s.outputTokens)} exact={fmtExact(s.outputTokens)} tone="text-sky-600 dark:text-sky-400" />
          <StatChip label="Reas" value={fmtTokens(s.reasoningTokens)} exact={fmtExact(s.reasoningTokens)} tone="text-violet-600 dark:text-violet-400" />
        </span>
      </div>

      {s.children && s.children.length > 0 ? (
        <details className="mt-1.5 border-t border-zinc-100 pt-1.5 dark:border-zinc-800">
          <summary className="cursor-pointer select-none text-[12px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200">
            🤝 {s.children.length} task trong phiên
          </summary>
          <ul className="mt-1.5 space-y-1">
            {s.children.map((c) => (
              <li key={c.id}>
                <Link
                  href={`/session/${encodeURIComponent(c.id)}?src=${encodeURIComponent(source)}`}
                  className="flex items-center gap-2 rounded-lg bg-zinc-50 px-2 py-1 hover:bg-emerald-50 dark:bg-zinc-800/60 dark:hover:bg-emerald-500/10"
                  title={c.title}
                >
                  <span className="min-w-0 truncate text-[12px] text-zinc-700 dark:text-zinc-200">↳ {c.title}</span>
                  <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-[10.5px] text-zinc-400 dark:text-zinc-500">
                    <span className="text-emerald-600 dark:text-emerald-400">{fmtTokens(Math.max(0, c.inputTokens - c.cacheRead))}</span>
                    <span className="text-sky-600 dark:text-sky-400">{fmtTokens(c.outputTokens)}</span>
                    <span>{fmtInt(c.reqCount)} req</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </article>
  );
}

export default function DashboardPage() {
  const [sources, setSources] = useState<SourceInfoDto[]>([]);
  const [source, setSource] = useState<string>('');
  const [q, setQ] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [hiddenEmpty, setHiddenEmpty] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/sources')
      .then((r) => r.json())
      .then((d: SourcesResp) => {
        setSources(d.sources);
        // mặc định = DB sống (mới nhất) nếu máy có ZCode;
        // snapshot chỉ dùng khi máy không cài ZCode (kịch bản máy công xem phiên nhà)
        const live = d.sources.find((s) => s.kind === 'live');
        const selfSnap = d.sources.find((s) => s.isSelf && s.kind === 'snapshot');
        setSource((live ?? selfSnap ?? d.sources[0])?.id ?? '');
      })
      .catch(() => setError('Không tải được danh sách nguồn dữ liệu'));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q), 250);
    return () => clearTimeout(t);
  }, [q]);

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
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoading(false));
  }, [source, debouncedQ]);

  const totals = useMemo(
    () =>
      sessions.reduce(
        (a, s) => ({
          freshIn: a.freshIn + Math.max(0, s.inputTokens - s.cacheRead),
          cacheRead: a.cacheRead + s.cacheRead,
          out: a.out + s.outputTokens,
          reasoning: a.reasoning + s.reasoningTokens,
          req: a.req + s.reqCount,
          calls: a.calls + s.toolCalls,
        }),
        { freshIn: 0, cacheRead: 0, out: 0, reasoning: 0, req: 0, calls: 0 },
      ),
    [sessions],
  );

  const selected = sources.find((s) => s.id === source);

  return (
    <main className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <header className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">LLM Usage Viewer</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            Lịch sử phiên làm việc ZCode &amp; Claude Code — token theo session / tool / agent (chỉ đọc DB nguồn)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-zinc-500 dark:text-zinc-400">Nguồn:</label>
          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
          >
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.kind === 'live' ? '🖥 ' : s.kind === 'claude' ? '🧞 ' : '📦 '}
                {s.label}
                {s.kind === 'live' ? ' (DB sống)' : s.kind === 'claude' ? ' (jsonl)' : ' (snapshot)'} · {fmtSourceBytes(s.sizeBytes)}
              </option>
            ))}
          </select>
        </div>
      </header>

      {sources.length === 0 ? (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-6 text-sm dark:border-amber-700/50 dark:bg-amber-500/10">
          <p className="font-medium">Chưa tìm thấy DB nào.</p>
          <ul className="mt-2 list-disc space-y-1 text-zinc-600 dark:text-zinc-300">
            <li>Mount đúng folder chứa <code>db.sqlite</code> của ZCode vào <code>/data/zcode-db</code> (hoặc đặt <code>ZCODE_DB_DIR</code> trong <code>.env</code>).</li>
            <li>Hoặc copy một <code>*.snapshot.sqlite</code> từ máy khác vào <code>~/zcode-usage-sync</code> (folder bridge).</li>
          </ul>
        </div>
      ) : (
        <>
          <div className="mb-4 flex flex-wrap items-center gap-3">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Tìm theo tiêu đề hoặc thư mục dự án…"
              className="w-full max-w-sm rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm dark:border-zinc-700 dark:bg-zinc-900"
            />
            <span className="ml-auto text-xs text-zinc-500 dark:text-zinc-400">
              {loading ? 'Đang tải…' : `${fmtInt(sessions.length)} phiên`}
              {hiddenEmpty > 0 && !loading ? ` · ẩn ${fmtInt(hiddenEmpty)} phiên rỗng` : ''}
              {selected ? ` · nguồn: ${selected.label}${selected.kind === 'live' ? ' (live)' : selected.kind === 'claude' ? ' (jsonl)' : ' (snapshot)'}` : ''}
            </span>
          </div>

          {error ? (
            <div className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-sm text-red-700 dark:border-red-700/50 dark:bg-red-500/10 dark:text-red-300">
              {error}
            </div>
          ) : null}

          {loading && sessions.length === 0 ? (
            <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
                  <SkeletonBlock className="h-3 w-20" />
                  <div className="mt-2">
                    <SkeletonBlock className="h-5 w-16" />
                  </div>
                </div>
              ))}
            </div>
          ) : (
          <div className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">In mới</div>
              <div className="font-mono text-lg font-semibold text-emerald-600 dark:text-emerald-400">
                {fmtTokens(totals.freshIn)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">Cache đọc</div>
              <div className="font-mono text-lg font-semibold text-amber-600 dark:text-amber-400">
                {fmtTokens(totals.cacheRead)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">Output</div>
              <div className="font-mono text-lg font-semibold text-sky-600 dark:text-sky-400">
                {fmtTokens(totals.out)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">Reasoning</div>
              <div className="font-mono text-lg font-semibold text-violet-600 dark:text-violet-400">
                {fmtTokens(totals.reasoning)}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">Requests</div>
              <div className="font-mono text-lg font-semibold">{fmtInt(totals.req)}</div>
            </div>
            <div className="rounded-xl border border-zinc-200 bg-white px-4 py-3 dark:border-zinc-800 dark:bg-zinc-900">
              <div className="text-xs font-medium uppercase text-zinc-500">Tool calls</div>
              <div className="font-mono text-lg font-semibold">{fmtInt(totals.calls)}</div>
            </div>
          </div>
          )}

          <div className="grid grid-cols-1 gap-3">
            {loading && sessions.length === 0
              ? Array.from({ length: 7 }, (_, i) => <SkeletonCard key={i} />)
              : (
                <>
                  {sessions.length === 0 ? (
                    <p className="col-span-full py-8 text-center text-sm text-zinc-500">
                      Không có phiên nào khớp bộ lọc trong nguồn này.
                    </p>
                  ) : null}
                  {sessions.map((s) => (
                    <SessionCard key={s.id} s={s} source={source} />
                  ))}
                </>
              )}
          </div>

          <p className="mt-4 text-xs text-zinc-500 dark:text-zinc-400">
            “In mới” = input − cache đọc (phần context thực sự được xử lý mỗi request, cache rẻ hơn rất nhiều).
            Token của các task/subagent gộp nằm trong card cha (phần “task trong phiên”).
          </p>
        </>
      )}
    </main>
  );
}

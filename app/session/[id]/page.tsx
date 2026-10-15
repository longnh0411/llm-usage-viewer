'use client';

import { Suspense, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import type { SessionDetail } from '@/lib/types';
import { UsageCards } from '@/components/UsageCards';
import { fmtBytes, fmtDateTime, fmtExact, fmtInt, fmtMs, fmtRelative, fmtTokens } from '@/lib/format';

function DetailInner() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const source = sp.get('src') ?? 'live';

  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    fetch(`/api/sessions/${encodeURIComponent(id)}?source=${encodeURIComponent(source)}`)
      .then((r) => r.json())
      .then((d: { detail?: SessionDetail; error?: string }) => {
        if (!alive) return;
        if (d.detail) setDetail(d.detail);
        if (d.error) setError(d.error);
      })
      .catch((e) => alive && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [id, source]);

  if (loading) {
    return <div className="p-10 text-center text-sm text-zinc-500">Đang tải phiên…</div>;
  }
  if (error || !detail) {
    return (
      <div className="p-10">
        <div className="mx-auto max-w-lg rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-700/50 dark:bg-red-500/10 dark:text-red-300">
          {error ?? 'Không tìm thấy phiên.'}
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
      <header>
        <Link href="/" className="text-sm text-emerald-700 hover:underline dark:text-emerald-400">
          ← Danh sách phiên
        </Link>
        <h1 className="mt-1 text-xl font-semibold tracking-tight">{detail.title}</h1>
        <p className="mt-0.5 text-sm text-zinc-500 dark:text-zinc-400">
          {detail.directory || '—'} · tạo {fmtDateTime(detail.created)} · hoạt động {fmtRelative(detail.updated)}
          {detail.archived ? ' · ARCHIVED' : ''}
        </p>
      </header>

      <UsageCards totals={detail.totals} />

      {detail.models.length > 0 ? (
        <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">
              🧠 Token theo model — {fmtInt(detail.models.length)} model
            </h2>
            {detail.models.length > 1 ? (
              <span className="text-xs text-zinc-500">phiên này dùng nhiều model</span>
            ) : null}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-xs uppercase text-zinc-500 dark:text-zinc-400">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">Model</th>
                  <th className="px-2 py-1.5 text-left font-medium">Provider</th>
                  <th className="px-2 py-1.5 text-right font-medium">Req</th>
                  <th className="px-2 py-1.5 text-right font-medium">In mới</th>
                  <th className="px-2 py-1.5 text-right font-medium">Cache đọc</th>
                  <th className="px-2 py-1.5 text-right font-medium">Output</th>
                  <th className="px-2 py-1.5 text-right font-medium">Reasoning</th>
                  <th className="px-2 py-1.5 text-right font-medium">Tỉ lệ in mới</th>
                </tr>
              </thead>
              <tbody>
                {detail.models.map((m) => {
                  const key = `${m.providerId ?? ''}|${m.modelId}`;
                  const totalFresh = detail.models.reduce((a, x) => a + x.freshIn, 0);
                  const share = totalFresh > 0 ? (m.freshIn / totalFresh) * 100 : 0;
                  return (
                    <tr key={key} className="border-t border-zinc-100 dark:border-zinc-800">
                      <td className="px-2 py-1.5 font-mono">{m.modelId}</td>
                      <td className="px-2 py-1.5">
                        <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                          {m.providerId ?? '—'}
                        </span>
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtInt(m.reqCount)}</td>
                      <td className="px-2 py-1.5 text-right font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-400" title={fmtExact(m.freshIn)}>
                        {fmtTokens(m.freshIn)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400" title={fmtExact(m.cacheRead)}>
                        {fmtTokens(m.cacheRead)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums" title={fmtExact(m.output)}>
                        {fmtTokens(m.output)}
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500">
                        {fmtTokens(m.reasoning)}
                      </td>
                      <td className="px-2 py-1.5 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <div className="h-1.5 w-16 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                            <div className="h-full bg-emerald-500" style={{ width: `${share}%` }} />
                          </div>
                          <span className="w-10 text-right font-mono text-xs tabular-nums">{share.toFixed(0)}%</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
            Mỗi request đều log model đã gọi — cột token là SUM chính xác theo model, tổng của
            các model luôn bằng đúng tổng phiên (không xấp xỉ).
          </p>
        </section>
      ) : null}

      {detail.agents.length > 0 ? (
        <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">
              🤝 Agents (task con) — {fmtInt(detail.agents.length)} agent
            </h2>
            <span className="text-xs text-zinc-500">
              tổng: {fmtTokens(Math.max(0, detail.agentsTotals.inputTokens - detail.agentsTotals.cacheRead))} in mới ·{' '}
              {fmtTokens(detail.agentsTotals.outputTokens)} out · {fmtInt(detail.agentsTotals.reqCount)} req
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[48rem] text-sm">
              <thead className="text-xs uppercase text-zinc-500 dark:text-zinc-400">
                <tr>
                  <th className="px-2 py-1.5 text-left font-medium">Task</th>
                  <th className="px-2 py-1.5 text-left font-medium">Loại agent</th>
                  <th className="px-2 py-1.5 text-right font-medium">Req</th>
                  <th className="px-2 py-1.5 text-right font-medium">In mới</th>
                  <th className="px-2 py-1.5 text-right font-medium">Cache đọc</th>
                  <th className="px-2 py-1.5 text-right font-medium">Output</th>
                  <th className="px-2 py-1.5 text-right font-medium">Reasoning</th>
                  <th className="px-2 py-1.5 text-right font-medium">Kết thúc</th>
                </tr>
              </thead>
              <tbody>
                {detail.agents.map((a) => (
                  <tr key={a.id} className="border-t border-zinc-100 dark:border-zinc-800">
                    <td className="max-w-md px-2 py-1.5" title={a.title}>
                      <span className="block truncate">{a.title}</span>
                    </td>
                    <td className="px-2 py-1.5">
                      <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] dark:bg-zinc-800">
                        {(a.agentName ?? 'agent').replace(/^zcode-/, '')}
                      </span>
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtInt(a.reqCount)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400" title={fmtExact(Math.max(0, a.inputTokens - a.cacheRead))}>
                      {fmtTokens(Math.max(0, a.inputTokens - a.cacheRead))}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                      {fmtTokens(a.cacheRead)}
                    </td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtTokens(a.outputTokens)}</td>
                    <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500">
                      {fmtTokens(a.reasoningTokens)}
                    </td>
                    <td className="px-2 py-1.5 text-right text-xs text-zinc-500">{fmtRelative(a.updated)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mb-1 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold">🔧 Token theo tool</h2>
          <span className="text-xs text-zinc-500">{fmtInt(detail.tools.length)} loại tool đã gọi</span>
        </div>
        <p className="mb-3 text-xs text-zinc-500 dark:text-zinc-400">
          Token không được ghi theo từng lần gọi tool — cột “In mới/Cache/Out/Reasoning” là{' '}
          <strong>phân bổ xấp xỉ</strong>: token của mỗi turn được chia đều cho các tool trong turn đó
          (tổng luôn khớp tổng phiên). Cột “Lần gọi/Thời gian/Bytes” là số liệu chính xác từ log tool.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="text-xs uppercase text-zinc-500 dark:text-zinc-400">
              <tr>
                <th className="px-2 py-1.5 text-left font-medium">Tool</th>
                <th className="px-2 py-1.5 text-right font-medium">Lần gọi</th>
                <th className="px-2 py-1.5 text-right font-medium">Lỗi</th>
                <th className="px-2 py-1.5 text-right font-medium">Thời gian ∑</th>
                <th className="px-2 py-1.5 text-right font-medium">Output</th>
                <th className="px-2 py-1.5 text-right font-medium">In mới (xấp xỉ)</th>
                <th className="px-2 py-1.5 text-right font-medium">Cache (xấp xỉ)</th>
                <th className="px-2 py-1.5 text-right font-medium">Out (xấp xỉ)</th>
              </tr>
            </thead>
            <tbody>
              {detail.noTool.freshIn + detail.noTool.cacheRead + detail.noTool.output > 0 ? (
                <tr className="border-t border-zinc-100 bg-zinc-50/60 dark:border-zinc-800 dark:bg-zinc-800/30">
                  <td className="px-2 py-1.5 text-zinc-500 italic" title="Token của các turn không gọi tool nào">
                    (không có tool — trò chuyện / suy nghĩ)
                  </td>
                  <td className="px-2 py-1.5" />
                  <td className="px-2 py-1.5" />
                  <td className="px-2 py-1.5" />
                  <td className="px-2 py-1.5" />
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {fmtTokens(detail.noTool.freshIn)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {fmtTokens(detail.noTool.cacheRead)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400">
                    {fmtTokens(detail.noTool.output)}
                  </td>
                </tr>
              ) : null}
              {detail.tools.map((t) => (
                <tr key={t.name} className="border-t border-zinc-100 dark:border-zinc-800">
                  <td className="px-2 py-1.5 font-mono">{t.name}</td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtInt(t.calls)}</td>
                  <td className={`px-2 py-1.5 text-right font-mono tabular-nums ${t.errors > 0 ? 'text-red-600 dark:text-red-400' : 'text-zinc-400'}`}>
                    {t.errors}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500" title={fmtExact(t.durMs) + ' ms'}>
                    {fmtMs(t.durMs)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500">{fmtBytes(t.outBytes)}</td>
                  <td className="px-2 py-1.5 text-right font-mono font-medium tabular-nums text-emerald-700 dark:text-emerald-400">
                    {fmtTokens(t.freshIn)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {fmtTokens(t.cacheRead)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono tabular-nums text-sky-600 dark:text-sky-400">
                    {fmtTokens(t.output)}
                  </td>
                </tr>
              ))}
              {detail.tools.length === 0 && detail.noTool.freshIn === 0 ? (
                <tr>
                  <td colSpan={8} className="px-2 py-6 text-center text-zinc-500">
                    Phiên này không có tool call nào.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      {detail.turns.length > 0 ? (
        <TurnsTable turns={detail.turns} />
      ) : null}
    </div>
  );
}

function TurnsTable({ turns }: { turns: SessionDetail['turns'] }) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? turns : turns.slice(-100);
  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 className="text-sm font-semibold">⏱ Turns — {fmtInt(turns.length)} lượt tương tác</h2>
        {turns.length > 100 ? (
          <button
            onClick={() => setShowAll((v) => !v)}
            className="text-xs text-emerald-700 hover:underline dark:text-emerald-400"
          >
            {showAll ? 'Rút gọn (100 gần nhất)' : `Xem tất cả ${turns.length} turn`}
          </button>
        ) : null}
      </div>
      <div className="max-h-[28rem] overflow-auto rounded-lg border border-zinc-100 dark:border-zinc-800">
        <table className="w-full min-w-[44rem] text-sm">
          <thead className="sticky top-0 bg-zinc-50 text-xs uppercase text-zinc-500 dark:bg-zinc-900 dark:text-zinc-400">
            <tr>
              <th className="px-2 py-1.5 text-left font-medium">Bắt đầu</th>
              <th className="px-2 py-1.5 text-right font-medium">Kéo dài</th>
              <th className="px-2 py-1.5 text-right font-medium">Req</th>
              <th className="px-2 py-1.5 text-right font-medium">In mới</th>
              <th className="px-2 py-1.5 text-right font-medium">Cache</th>
              <th className="px-2 py-1.5 text-right font-medium">Out</th>
              <th className="px-2 py-1.5 text-right font-medium">Reas</th>
              <th className="px-2 py-1.5 text-right font-medium">Tools</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.turnId} className="border-t border-zinc-100 dark:border-zinc-800">
                <td className="px-2 py-1.5 text-xs text-zinc-500">{fmtDateTime(t.startedAt)}</td>
                <td className="px-2 py-1.5 text-right font-mono text-xs tabular-nums text-zinc-500">
                  {t.startedAt && t.completedAt ? fmtMs(t.completedAt - t.startedAt) : '—'}
                </td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtInt(t.reqCount)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                  {fmtTokens(Math.max(0, t.inputTokens - t.cacheRead))}
                </td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-amber-600 dark:text-amber-400">
                  {fmtTokens(t.cacheRead)}
                </td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums">{fmtTokens(t.outputTokens)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500">
                  {fmtTokens(t.reasoningTokens)}
                </td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-zinc-500">
                  {fmtInt(t.toolCalls)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

export default function SessionPage() {
  return (
    <Suspense fallback={<div className="p-10 text-center text-sm text-zinc-500">…</div>}>
      <DetailInner />
    </Suspense>
  );
}

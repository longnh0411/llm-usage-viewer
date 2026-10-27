'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Clock,
  Copy,
  Folder,
  X,
} from 'lucide-react';
import type { SessionDetail, SourceInfoDto } from '@/lib/types';
import { fmtBytes, fmtDateTime, fmtExact, fmtInt, fmtMs, fmtRelative, fmtTokens } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';
import { LiveTokens } from '@/components/LiveTokens';
import { SessionContext } from '@/components/SessionContext';

interface Props {
  openId: string | null;
  source: string;
  sourceKind: SourceInfoDto['kind'] | null;
  sourceLabel: string;
  onClose: () => void;
  onOpenSession: (id: string) => void;
  onBack: () => void;
  canBack: boolean;
}

/** tách số + đơn vị gọn cho chip trong drawer hẹp */
function fmtSplit(v: number): { num: string; unit: string } {
  const av = Math.abs(v);
  if (av >= 1_000_000_000) return { num: (v / 1_000_000_000).toFixed(2), unit: 'B' };
  if (av >= 1_000_000) return { num: (v / 1_000_000).toFixed(1), unit: 'M' };
  if (av >= 1_000) return { num: (v / 1_000).toFixed(v >= 10_000 ? 0 : 1), unit: 'K' };
  return { num: String(v), unit: '' };
}

export function SessionDrawer({
  openId,
  source,
  sourceKind,
  sourceLabel,
  onClose,
  onOpenSession,
  onBack,
  canBack,
}: Props) {
  const [detail, setDetail] = useState<SessionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [visible, setVisible] = useState(false); // slide-in
  const [closing, setClosing] = useState(false); // slide-out rồi mới unmount
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  /* mount → slide-in; openId đổi → reset fetch + scroll top */
  useEffect(() => {
    if (!openId) return;
    setDetail(null);
    setError(null);
    setLoading(true);
    setClosing(false);
    const raf = requestAnimationFrame(() => setVisible(true));
    return () => cancelAnimationFrame(raf);
  }, [openId]);

  useEffect(() => {
    if (!openId) return;
    let alive = true;
    fetch(`/api/sessions/${encodeURIComponent(openId)}?source=${encodeURIComponent(source)}`)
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
  }, [openId, source]);

  useEffect(() => {
    if (detail) scrollRef.current?.scrollTo({ top: 0 });
  }, [detail, openId]);

  /* đóng có animation 220ms rồi mới unmount */
  const requestClose = () => {
    if (closing) return;
    setClosing(true);
    setVisible(false);
    setTimeout(onClose, 240);
  };

  useEffect(() => {
    if (!openId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') requestClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // gắn lại mỗi render để closure `requestClose` luôn tươi (thay đổi `closing`)
  });

  if (!openId) return null;

  const copyId = async () => {
    if (!openId) return;
    try {
      await navigator.clipboard.writeText(openId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch {
      /* bỏ qua */
    }
  };

  return (
    <div className="fixed inset-0 z-50">
      {/* scrim */}
      <div
        onClick={requestClose}
        className={`absolute inset-0 bg-obsidian-950/70 transition-opacity duration-300 ${
          visible && !closing ? 'opacity-100' : 'opacity-0'
        }`}
      />
      {/* panel */}
      <aside
        className={`absolute inset-y-0 right-0 w-full sm:w-[min(40vw,640px)] min-w-0 max-w-full sm:min-w-[400px] bg-obsidian-900 border-l border-obsidian-border shadow-2xl flex flex-col transition-transform duration-300 ${
          visible && !closing ? 'translate-x-0' : 'translate-x-full'
        }`}
      >
        {/* header */}
        <div className="shrink-0 border-b border-obsidian-border bg-obsidian-900 px-4 py-3 flex items-start justify-between gap-3">
          <div className="flex items-start gap-2 min-w-0">
            {canBack ? (
              <button
                onClick={onBack}
                title="Về phiên trước đó"
                className="p-1.5 rounded-lg border border-obsidian-border bg-obsidian-850 text-obsidian-muted hover:text-obsidian-text transition-colors shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
              </button>
            ) : null}
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-obsidian-text truncate" title={detail?.title}>
                {loading && !detail ? 'Đang tải phiên…' : detail?.title}
              </h2>
              <p className="text-[11px] text-obsidian-muted truncate flex items-center gap-1.5">
                <Folder className="w-3 h-3 text-amber-400" />
                <span className="truncate">{detail?.directory ?? '—'}</span>
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              onClick={copyId}
              title="Sao chép Session ID"
              className="p-2 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-850 transition-colors"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
            </button>
            <button
              onClick={requestClose}
              title="Đóng (Esc)"
              className="p-2 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-850 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* body */}
        <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4">
          {loading && !detail ? (
            <div className="space-y-3">
              <SkeletonBlock className="h-28 w-full" />
              <SkeletonBlock className="h-40 w-full" />
              <SkeletonBlock className="h-24 w-full" />
            </div>
          ) : error || !detail ? (
            <div className="rounded-xl border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-300">
              {error ?? 'Không tìm thấy phiên trong nguồn này.'}
            </div>
          ) : (
            <>
              {/* meta chips */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
                <span className="px-1.5 py-0.5 rounded bg-violet-950/50 text-accent-violetbright border border-violet-800/40">
                  {sourceKind === 'live' ? 'live DB' : sourceKind === 'claude' ? 'jsonl' : 'snapshot'} · {sourceLabel}
                </span>
                <span className="px-1.5 py-0.5 rounded bg-obsidian-950 text-obsidian-muted border border-obsidian-border">
                  {detail.taskType}
                </span>
                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-obsidian-950 text-obsidian-muted border border-obsidian-border">
                  <Clock className="w-3 h-3" />
                  tạo {fmtDateTime(detail.created)} · hoạt động {fmtRelative(detail.updated)}
                </span>
              </div>

              {/* realtime */}
              {sourceKind === 'live' ? (
                <LiveTokens sessionId={openId} source={source} />
              ) : (
                <div className="rounded-xl border border-obsidian-border bg-obsidian-950/60 px-4 py-3 text-xs text-obsidian-muted">
                  Token realtime chỉ chạy với nguồn live — nguồn này là bản {sourceKind === 'snapshot' ? 'snapshot (cập nhật 10 phút/lần)' : 'cache jsonl'}.
                </div>
              )}

              {/* context */}
              <SessionContext sessionId={openId} source={source} />

              {/* totals */}
              <section className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4">
                <h3 className="text-sm font-bold text-obsidian-text tracking-wide mb-3">Tổng token phiên</h3>
                <div className="grid grid-cols-3 gap-2">
                  <DrawerMetric
                    label="In mới"
                    tone="text-accent-emerald"
                    value={fmtSplit(Math.max(0, detail.totals.inputTokens - detail.totals.cacheRead))}
                    exact={fmtExact(Math.max(0, detail.totals.inputTokens - detail.totals.cacheRead))}
                  />
                  <DrawerMetric label="Cache" tone="text-accent-amber" value={fmtSplit(detail.totals.cacheRead)} exact={fmtExact(detail.totals.cacheRead)} />
                  <DrawerMetric label="Output" tone="text-accent-cyan" value={fmtSplit(detail.totals.outputTokens)} exact={fmtExact(detail.totals.outputTokens)} />
                  <DrawerMetric label="Thinking" tone="text-accent-violetbright" value={fmtSplit(detail.totals.reasoningTokens)} exact={fmtExact(detail.totals.reasoningTokens)} />
                  <DrawerMetric label="Req" tone="text-obsidian-text" value={{ num: fmtInt(detail.totals.reqCount), unit: '' }} exact={`${fmtInt(detail.totals.reqCount)} request`} />
                  <DrawerMetric label="Tool calls" tone="text-obsidian-text" value={{ num: fmtInt(detail.totals.toolCalls), unit: '' }} exact={`${fmtInt(detail.totals.toolCalls)} tool`} />
                </div>
              </section>

              {detail.models.length > 0 ? <ModelsTable detail={detail} /> : null}

              {detail.agents.length > 0 ? (
                <section className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4">
                  <div className="flex items-baseline justify-between mb-2">
                    <h3 className="text-sm font-bold text-obsidian-text tracking-wide">
                      🤝 Agents (task con) — {fmtInt(detail.agents.length)}
                    </h3>
                    <span className="text-[11px] text-obsidian-muted">
                      {fmtInt(detail.agentsTotals.reqCount)} req
                    </span>
                  </div>
                  <div className="space-y-1.5">
                    {detail.agents.map((a) => (
                      <button
                        key={a.id}
                        onClick={() => onOpenSession(a.id)}
                        title={a.title}
                        className="w-full text-left rounded-lg bg-obsidian-900 border border-obsidian-border hover:border-obsidian-700 hover:bg-obsidian-850 px-3 py-2 transition-colors"
                      >
                        <span className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-xs text-obsidian-text">{a.title}</span>
                          <span className="shrink-0 font-mono text-[10px] px-1.5 py-0.5 rounded bg-amber-950/40 text-accent-amber border border-amber-800/40">
                            {(a.agentName ?? 'agent').replace(/^zcode-/, '')}
                          </span>
                        </span>
                        <span className="mt-0.5 flex items-center gap-3 font-mono text-[10px] text-obsidian-muted">
                          <span>{fmtInt(a.reqCount)} req</span>
                          <span className="text-accent-emerald">
                            {fmtTokens(Math.max(0, a.inputTokens - a.cacheRead))} in
                          </span>
                          <span className="text-accent-cyan">{fmtTokens(a.outputTokens)} out</span>
                          <span className="ml-auto">{fmtRelative(a.updated)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              ) : null}

              <ToolsTable detail={detail} />

              {detail.turns.length > 0 ? <TurnsTable turns={detail.turns} /> : null}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}

function DrawerMetric({
  label,
  tone,
  value,
  exact,
}: {
  label: string;
  tone: string;
  value: { num: string; unit: string };
  exact: string;
}) {
  return (
    <div className="rounded-lg bg-obsidian-900/80 border border-obsidian-border/70 px-2.5 py-1.5" title={exact}>
      <span className="text-[10px] text-obsidian-muted uppercase block tracking-wide">{label}</span>
      <span className={`font-mono font-semibold text-sm ${tone}`}>
        {value.num}
        {value.unit ? <span className="text-[10px] font-normal"> {value.unit}</span> : null}
      </span>
    </div>
  );
}

/* th section dùng chung */
const thRight = 'px-1.5 py-1 text-right font-medium';
const thLeft = 'px-1.5 py-1 text-left font-medium';
const tdRight = 'px-1.5 py-1 text-right font-mono tabular-nums';

function ModelsTable({ detail }: { detail: SessionDetail }) {
  const totalFresh = detail.models.reduce((a, m) => a + m.freshIn, 0);
  return (
    <section className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4">
      <h3 className="text-sm font-bold text-obsidian-text tracking-wide mb-2">
        🧠 Token theo model — {fmtInt(detail.models.length)} model
      </h3>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="text-[10px] uppercase text-obsidian-muted">
            <tr>
              <th className={thLeft}>Model</th>
              <th className={thRight}>Req</th>
              <th className={thRight}>In mới</th>
              <th className={thRight}>Cache</th>
              <th className={thRight}>Out</th>
              <th className={thRight}>Reason</th>
              <th className={thLeft}>Tỉ lệ</th>
            </tr>
          </thead>
          <tbody>
            {detail.models.map((m) => {
              const share = totalFresh > 0 ? (m.freshIn / totalFresh) * 100 : 0;
              return (
                <tr key={`${m.providerId ?? ''}|${m.modelId}`} className="border-t border-obsidian-border/50">
                  <td className="px-1.5 py-1 font-mono" title={m.modelId}>{m.modelId}</td>
                  <td className={tdRight}>{fmtInt(m.reqCount)}</td>
                  <td className={`${tdRight} text-accent-emerald`} title={fmtExact(m.freshIn)}>{fmtTokens(m.freshIn)}</td>
                  <td className={`${tdRight} text-accent-amber`} title={fmtExact(m.cacheRead)}>{fmtTokens(m.cacheRead)}</td>
                  <td className={tdRight}>{fmtTokens(m.output)}</td>
                  <td className={`${tdRight} text-obsidian-muted`}>{fmtTokens(m.reasoning)}</td>
                  <td className="px-1.5 py-1">
                    <div className="flex items-center gap-1.5">
                      <div className="h-1 w-12 overflow-hidden rounded-full bg-obsidian-800">
                        <div className="h-full bg-accent-violet" style={{ width: `${share}%` }} />
                      </div>
                      <span className="w-8 text-right font-mono text-[10px] text-obsidian-muted">{share.toFixed(0)}%</span>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function ToolsTable({ detail }: { detail: SessionDetail }) {
  const has = detail.tools.length > 0 || detail.noTool.freshIn + detail.noTool.cacheRead + detail.noTool.output > 0;
  return (
    <details className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4 group/tool">
      <summary className="cursor-pointer list-none flex items-center justify-between">
        <h3 className="text-sm font-bold text-obsidian-text tracking-wide">🔧 Token theo tool — {fmtInt(detail.tools.length)} loại</h3>
        <span className="text-obsidian-muted text-xs group-open/tool:hidden">mở ▾</span>
        <span className="text-obsidian-muted text-xs hidden group-open/tool:inline">đóng ▴</span>
      </summary>
      {has ? (
        <>
          <p className="mt-2 text-[11px] text-obsidian-muted">
            Token phân bổ <strong>xấp xỉ</strong> theo turn (chia đều các tool trong turn) — cột lần gọi/thời gian là chính xác.
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[10px] uppercase text-obsidian-muted">
                <tr>
                  <th className={thLeft}>Tool</th>
                  <th className={thRight}>Gọi</th>
                  <th className={thRight}>Lỗi</th>
                  <th className={thRight}>Thời gian</th>
                  <th className={thRight}>Out KB</th>
                  <th className={thRight}>In mới ≈</th>
                  <th className={thRight}>Cache ≈</th>
                  <th className={thRight}>Out ≈</th>
                </tr>
              </thead>
              <tbody>
                {detail.noTool.freshIn + detail.noTool.cacheRead + detail.noTool.output > 0 ? (
                  <tr className="border-t border-obsidian-border/50">
                    <td className="px-1.5 py-1 italic text-obsidian-muted">(không tool — thuần chat)</td>
                    <td />
                    <td />
                    <td />
                    <td />
                    <td className={`${tdRight} text-accent-emerald`}>{fmtTokens(detail.noTool.freshIn)}</td>
                    <td className={`${tdRight} text-accent-amber`}>{fmtTokens(detail.noTool.cacheRead)}</td>
                    <td className={tdRight}>{fmtTokens(detail.noTool.output)}</td>
                  </tr>
                ) : null}
                {detail.tools.map((t) => (
                  <tr key={t.name} className="border-t border-obsidian-border/50">
                    <td className="px-1.5 py-1 font-mono" title={t.name}>{t.name}</td>
                    <td className={tdRight}>{fmtInt(t.calls)}</td>
                    <td className={`${tdRight} ${t.errors > 0 ? 'text-red-400' : 'text-obsidian-muted'}`}>{t.errors}</td>
                    <td className={`${tdRight} text-obsidian-muted`} title={`${fmtInt(t.durMs)} ms`}>{fmtMs(t.durMs)}</td>
                    <td className={`${tdRight} text-obsidian-muted`}>{fmtBytes(t.outBytes)}</td>
                    <td className={`${tdRight} text-accent-emerald`}>{fmtTokens(t.freshIn)}</td>
                    <td className={`${tdRight} text-accent-amber`}>{fmtTokens(t.cacheRead)}</td>
                    <td className={tdRight}>{fmtTokens(t.output)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <p className="mt-2 text-xs text-obsidian-muted">Phiên này không có tool call nào.</p>
      )}
    </details>
  );
}

function TurnsTable({ turns }: { turns: SessionDetail['turns'] }) {
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? turns : turns.slice(-100);
  return (
    <details className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4 group/turns">
      <summary className="cursor-pointer list-none flex items-center justify-between">
        <h3 className="text-sm font-bold text-obsidian-text tracking-wide">
          ⏱ Turns — {fmtInt(turns.length)} lượt tương tác
        </h3>
        <span className="text-obsidian-muted text-xs group-open/turns:hidden">mở ▾</span>
        <span className="text-obsidian-muted text-xs hidden group-open/turns:inline">đóng ▴</span>
      </summary>
      <div className="mt-2 max-h-72 overflow-auto rounded-lg border border-obsidian-border/50">
        <table className="w-full text-xs">
          <thead className="sticky top-0 bg-obsidian-950 text-[10px] uppercase text-obsidian-muted">
            <tr>
              <th className={thLeft}>Bắt đầu</th>
              <th className={thRight}>Kéo dài</th>
              <th className={thRight}>Req</th>
              <th className={thRight}>In mới</th>
              <th className={thRight}>Cache</th>
              <th className={thRight}>Out</th>
              <th className={thRight}>Reason</th>
              <th className={thRight}>Tools</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <tr key={t.turnId} className="border-t border-obsidian-border/50">
                <td className="px-1.5 py-1 text-obsidian-muted whitespace-nowrap">{fmtDateTime(t.startedAt)}</td>
                <td className={`${tdRight} text-obsidian-muted`}>
                  {t.startedAt && t.completedAt ? fmtMs(t.completedAt - t.startedAt) : '—'}
                </td>
                <td className={tdRight}>{fmtInt(t.reqCount)}</td>
                <td className={`${tdRight} text-accent-emerald`}>{fmtTokens(Math.max(0, t.inputTokens - t.cacheRead))}</td>
                <td className={`${tdRight} text-accent-amber`}>{fmtTokens(t.cacheRead)}</td>
                <td className={tdRight}>{fmtTokens(t.outputTokens)}</td>
                <td className={`${tdRight} text-obsidian-muted`}>{fmtTokens(t.reasoningTokens)}</td>
                <td className={`${tdRight} text-obsidian-muted`}>{fmtInt(t.toolCalls)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {turns.length > 100 ? (
        <button
          onClick={() => setShowAll((v) => !v)}
          className="mt-2 text-xs text-accent-violetbright hover:underline"
        >
          {showAll ? 'Rút gọn (100 gần nhất)' : `Xem tất cả ${turns.length} turn`}
        </button>
      ) : null}
    </details>
  );
}

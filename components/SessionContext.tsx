'use client';

import { useEffect, useRef, useState } from 'react';
import { History, ScrollText } from 'lucide-react';
import type { ContextMessage, SessionContext } from '@/lib/types';
import { fmtInt, fmtDateTime, fmtTokens } from '@/lib/format';
import { SkeletonBlock } from '@/components/SkeletonBlock';

interface Props {
  sessionId: string | null;
  source: string;
}

interface ContextResp {
  available?: boolean;
  reason?: string;
  moreOlder?: boolean;
  oldestSeq?: number | null;
  messages?: ContextMessage[];
  error?: string;
}

const TOOL_TONE: Record<string, string> = {
  completed: 'text-emerald-400 border-emerald-800/40 bg-emerald-950/40',
  error: 'text-red-400 border-red-800/40 bg-red-950/40',
  running: 'text-amber-400 border-amber-800/40 bg-amber-950/40',
};

/** Transcript của phiên (user prompt → assistant trả lời → tool call) — chỉ nguồn live. */
export function SessionContext({ sessionId, source }: Props) {
  const [data, setData] = useState<ContextResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [open, setOpen] = useState(true);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setData(null);
    setLoading(true);
    if (!sessionId) return;
    let alive = true;
    fetch(`/api/sessions/${encodeURIComponent(sessionId)}/context?source=${encodeURIComponent(source)}`)
      .then((r) => r.json())
      .then((d: ContextResp) => {
        if (alive) setData(d);
      })
      .catch((e) => alive && setData({ available: false, error: e instanceof Error ? e.message : String(e) }))
      .finally(() => alive && setLoading(false));
    return () => {
      alive = false;
    };
  }, [sessionId, source]);

  /* load-more: giữ tránh nhảy cuộn — neo theo khoảng cách đáy container */
  const keepBottom = useRef<number | null>(null);
  useEffect(() => {
    const el = scrollRef.current;
    if (el && keepBottom.current !== null) {
      el.scrollTop = el.scrollHeight - keepBottom.current;
      keepBottom.current = null;
    }
  }, [data]);

  const loadOlder = () => {
    if (!data?.moreOlder || data?.oldestSeq == null) return;
    setLoadingOlder(true);
    const el = scrollRef.current;
    keepBottom.current = el ? el.scrollHeight - el.scrollTop : null;
    fetch(
      `/api/sessions/${encodeURIComponent(sessionId ?? '')}/context?source=${encodeURIComponent(source)}&before=${data.oldestSeq}`,
    )
      .then((r) => r.json())
      .then((d: ContextResp) => {
        setData((prev) => ({
          available: d.available ?? prev?.available,
          moreOlder: d.moreOlder,
          oldestSeq: d.oldestSeq ?? prev?.oldestSeq,
          messages: [...(d.messages ?? []), ...(prev?.messages ?? [])],
        }));
      })
      .catch(() => {/* bỏ qua, nút còn nguyên */})
      .finally(() => setLoadingOlder(false));
  };

  if (!sessionId) return null;

  if (loading || data === null) {
    return (
      <section className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4">
        <SkeletonBlock className="h-28 w-full" />
      </section>
    );
  }

  if (!data.available) {
    return (
      <section className="flex items-center gap-2 rounded-xl border border-obsidian-border bg-obsidian-950/60 px-4 py-3 text-xs text-obsidian-muted">
        <History className="w-4 h-4 shrink-0" />
        <span>{data.reason ?? data.error ?? 'Context không xem được với nguồn này.'}</span>
      </section>
    );
  }

  const messages = data.messages ?? [];

  return (
    <section className="rounded-xl border border-obsidian-border bg-obsidian-950/60 p-4" data-purpose="session-context">
      <button
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 mb-3 text-left"
      >
        <div className="flex items-center gap-2">
          <span className="p-1.5 rounded-lg bg-cyan-950/60 border border-cyan-800/40 text-accent-cyan">
            <ScrollText className="w-4 h-4" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-obsidian-text tracking-wide">Context phiên</h3>
            <p className="text-[11px] text-obsidian-muted">
              {fmtInt(messages.length)} message gần nhất · cập nhật lúc mở panel
            </p>
          </div>
        </div>
        <span className="text-obsidian-muted text-xs">{open ? '▾' : '▸'}</span>
      </button>

      {open ? (
        <div ref={scrollRef} className="max-h-[420px] overflow-y-auto space-y-2 pr-1">
          {messages.length === 0 ? (
            <p className="py-4 text-center text-xs text-obsidian-muted">Phiên này chưa có message nào (có thể là task tool-only).</p>
          ) : null}
          {messages.map((m) => (
            <MessageRow key={m.id} m={m} />
          ))}
        </div>
      ) : null}

      {data.moreOlder && data.oldestSeq != null ? (
        <button
          onClick={loadOlder}
          disabled={loadingOlder}
          className="mt-3 w-full text-xs text-accent-violetbright hover:underline disabled:opacity-50"
        >
          {loadingOlder ? 'Đang load…' : 'Hiện thêm message cũ hơn'}
        </button>
      ) : null}
    </section>
  );
}

function MessageRow({ m }: { m: ContextMessage }) {
  const isUser = m.role === 'user';
  return (
    <div className={`rounded-lg border px-3 py-2 ${isUser ? 'border-obsidian-border bg-obsidian-900/80' : 'border-obsidian-border/60 bg-obsidian-900/40'}`}>
      <div className="flex items-center gap-2 text-[10px] font-mono text-obsidian-muted mb-1">
        <span className={isUser ? 'text-accent-amber' : 'text-accent-violetbright'}>
          {isUser ? '🧑 user' : '🤖 assistant'}
        </span>
        {m.model ? <span className="truncate max-w-[220px]">{m.model}</span> : null}
        {m.contextTokens ? <span className="text-accent-cyan">⌘ {fmtTokens(m.contextTokens)}</span> : null}
        <span className="ml-auto">{m.time ? fmtDateTime(m.time) : ''}</span>
      </div>
      <div className="space-y-1.5">
        {m.parts.length === 0 ? <p className="text-xs text-obsidian-muted italic">— message không có nội dung hiển thị —</p> : null}
        {m.parts.map((p, i) => {
          if (p.kind === 'text') {
            return (
              <p key={i} className="text-xs text-obsidian-text whitespace-pre-wrap break-words leading-relaxed">
                {p.text}
              </p>
            );
          }
          if (p.kind === 'reasoning') {
            return (
              <details key={i} className="group">
                <summary className="text-[11px] text-obsidian-muted cursor-pointer hover:text-obsidian-text">
                  💭 Thinking (bấm để xem)
                </summary>
                <p className="mt-1 text-[11px] text-obsidian-muted whitespace-pre-wrap break-words border-l border-obsidian-border pl-2 leading-relaxed">
                  {p.text}
                </p>
              </details>
            );
          }
          if (p.kind === 'tool') {
            const tone = TOOL_TONE[p.status] ?? 'text-obsidian-muted border-obsidian-border bg-obsidian-900';
            return (
              <div key={i} className="rounded-md bg-obsidian-950/70 border border-obsidian-border/60 px-2 py-1.5">
                <div className="flex items-center gap-2 text-[11px]">
                  <span className="font-mono text-obsidian-text">🔧 {p.toolName}</span>
                  <span className={`px-1.5 py-0.5 rounded font-mono text-[10px] border ${tone}`}>{p.status || '—'}</span>
                </div>
                {p.output ? (
                  <p className="mt-1 text-[10px] font-mono text-obsidian-muted whitespace-pre-wrap break-words line-clamp-2" title={p.output}>
                    {p.output}
                  </p>
                ) : null}
              </div>
            );
          }
          return (
            <p key={i} className="text-[11px] text-obsidian-muted italic">
              {p.text}
            </p>
          );
        })}
      </div>
    </div>
  );
}

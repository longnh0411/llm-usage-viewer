'use client';

import {
  ChevronDown,
  Clock,
  Cpu,
  ExternalLink,
  Folder,
  Play,
  Terminal,
} from 'lucide-react';
import type { SessionRow } from '@/lib/types';
import { fmtInt, fmtRelative, fmtSplit } from '@/lib/format';

const projectName = (dir: string | null): string =>
  dir ? (dir.split('/').filter(Boolean).pop() ?? dir) : '—';

export function SessionCard({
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
      className="glass-strong glass-hover relative z-0 hover:z-40 rounded-2xl p-4 transition-all duration-200 cursor-pointer shadow-2xl"
    >
      <div className="space-y-3">
        <div className="flex min-w-0 items-center gap-2">
          {isActive ? (
            <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]" />
          ) : null}
          <span className="min-w-0 truncate text-sm font-semibold tracking-tight text-accent-cyan hover:underline" title={s.title}>
            {s.title}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="flex w-full min-w-0 items-center gap-2">
            <div className="inline-flex min-w-0 flex-1 items-center gap-1 rounded border border-obsidian-border bg-obsidian-950/40 px-2 py-0.5 text-obsidian-muted">
              <Folder className="h-3 w-3 shrink-0 text-accent-amber" />
              <span className="truncate font-mono text-[11px] text-obsidian-text">{projectName(s.directory)}</span>
            </div>
            {lastModel ? (
              <div className="chip-violet inline-flex min-w-0 max-w-[50%] items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px]">
                <Cpu className="h-3 w-3 shrink-0" />
                <span className="truncate">{lastModel}</span>
              </div>
            ) : null}
          </div>
          {s.models.length > 1 ? (
            <span className="group relative inline-flex">
              <span className="cursor-default rounded border border-obsidian-border bg-obsidian-800 px-1.5 py-0.5 font-mono text-[10px] text-obsidian-muted">
                ...
              </span>
              <span className="pointer-events-none absolute right-0 top-full z-30 mt-1 hidden flex-col items-start gap-1 whitespace-nowrap rounded-lg border border-obsidian-border bg-obsidian-900/95 p-1.5 shadow-[0_12px_40px_-12px_rgba(0,0,0,0.7)] group-hover:flex">
                {s.models.map((m) => (
                  <span
                    key={m}
                    className="chip-violet inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px]"
                  >
                    <Cpu className="h-3 w-3" />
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
              className="chip-amber inline-flex cursor-pointer items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 font-mono text-[11px] transition-colors hover:brightness-110"
            >
              <Play className="h-2.5 w-2.5 fill-current" />
              <span>{s.agentCount} task trong phiên</span>
              <ChevronDown className={`ml-0.5 h-3 w-3 text-accent-amber/80 transition-transform ${expanded ? 'rotate-180' : ''}`} />
            </button>
          ) : null}
        </div>

        {expanded && s.children && s.children.length > 0 ? (
          <div className="mt-1 space-y-1 border-l-2 border-violet-800/40 py-1 pl-3">
            {s.children.map((c) => (
              <button
                key={c.id}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenChild(c.id);
                }}
                className="flex w-full cursor-pointer items-center gap-2 rounded-md bg-obsidian-950/40 px-2 py-1 text-left text-[11px] hover:bg-obsidian-800/60"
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

        <div className="grid grid-cols-4 gap-2">
          <Metric label="Input" tone="text-accent-emerald" value={fmtSplit(fresh)} />
          <Metric label="Cache" tone="text-accent-amber" value={fmtSplit(s.cacheRead)} />
          <Metric label="Output" tone="text-accent-cyan" value={fmtSplit(s.outputTokens)} />
          <Metric label="Reas" tone="text-accent-violetbright" value={fmtSplit(s.reasoningTokens)} />
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="flex items-center gap-1 font-mono text-[11px] text-obsidian-muted">
            <Clock className="h-3 w-3" />
            {fmtRelative(s.updated)}
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={(e) => {
                e.stopPropagation();
                onCopy(s.id);
              }}
              title="Sao chép Session ID"
              className="cursor-pointer rounded-lg p-1.5 text-obsidian-muted transition-colors hover:bg-obsidian-800 hover:text-obsidian-text"
            >
              <Terminal className="h-4 w-4" />
            </button>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onOpen();
              }}
              title="Chi tiết phiên (panel)"
              className="cursor-pointer rounded-lg p-1.5 text-obsidian-muted transition-colors hover:bg-obsidian-800 hover:text-obsidian-text"
            >
              <ExternalLink className="h-4 w-4" />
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
    <div className="min-w-0 rounded-lg border border-obsidian-border/60 bg-obsidian-950/30 px-2 py-1.5">
      <span className="block text-[9px] uppercase text-obsidian-muted">{label}</span>
      <span className={`block truncate text-[11px] font-semibold ${tone}`}>
        {value.num}
        {value.unit ? <span className="text-[10px] font-normal"> {value.unit}</span> : null}
      </span>
    </div>
  );
}

'use client';

import {
  Blocks,
  ChevronDown,
  Mountain,
  Rocket,
  Terminal,
} from 'lucide-react';
import { useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import type { SourceInfoDto } from '@/lib/types';
import { fmtSourceBytes } from '@/lib/format';

interface Props {
  sources: SourceInfoDto[];
  source: string;
  onSelect: (id: string) => void;
  /** 'sidebar' = cột trái cố định; 'top' = dải chips ngang cho màn nhỏ */
  variant?: 'sidebar' | 'top';
  className?: string;
}

const PLACEHOLDERS: { name: string; Glyph: ComponentType<{ className?: string }>; note: string }[] = [
  { name: 'Cline Code', Glyph: Blocks, note: 'chưa có DB' },
  { name: 'Kilo Code', Glyph: Mountain, note: 'chưa có DB' },
  { name: 'Antigravity', Glyph: Rocket, note: 'chưa có DB' },
  { name: 'Codex CLI', Glyph: Terminal, note: 'chưa có DB' },
];

const kindDot = (kind: SourceInfoDto['kind']): string =>
  kind === 'live' ? 'bg-emerald-500' : kind === 'claude' ? 'bg-accent-cyan' : 'bg-amber-400';

const kindLabel = (kind: SourceInfoDto['kind']): string =>
  kind === 'live' ? 'DB sống' : 'jsonl';

/** Cột trái: card provider (ZCode / Claude Code + placeholder) — chọn provider = chọn nguồn. */
export function ProviderNav({ sources, source, onSelect, variant = 'sidebar', className = '' }: Props) {
  const [expanded, setExpanded] = useState<string | null>(null);

  const zcodeSources = sources.filter((s) => s.kind === 'live');
  const claudeSource = sources.find((s) => s.kind === 'claude');

  const zcodeActive = zcodeSources.some((s) => s.id === source);
  const claudeActive = source === claudeSource?.id;
  const zcodeDefault = zcodeSources.find((s) => s.kind === 'live') ?? zcodeSources[0];

  const isTop = variant === 'top';
  const wrap = isTop
    ? `glass rounded-2xl px-2.5 py-2 flex items-center gap-1.5 overflow-x-auto ${className}`
    : `glass rounded-2xl p-2.5 ${className}`;
  const itemWrap = isTop
    ? 'relative shrink-0'
    : 'relative';
  const itemBtn = (active: boolean): string =>
    isTop
      ? `flex items-center gap-2 rounded-full px-2.5 py-1.5 transition-all ${
          active ? 'bg-violet-500/10 ring-1 ring-accent-violet/50' : 'hover:bg-white/5'
        }`
      : `w-full flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-all ${
          active ? 'bg-violet-500/10 ring-1 ring-accent-violet/50' : 'hover:bg-white/5 border border-transparent'
        }`;

  const subSources = (list: SourceInfoDto[]): ReactNode =>
    expanded === list[0]?.id && !isTop && list.length > 1 ? (
      <div className="mt-1 mb-2 ml-2 space-y-0.5">
        {list.map((s2) => (
          <button
            key={s2.id}
            onClick={() => onSelect(s2.id)}
            className={`w-full flex items-center gap-2 rounded-lg px-2 py-1 text-[11px] transition-colors ${
              s2.id === source ? 'bg-white/10 text-obsidian-text' : 'text-obsidian-muted hover:bg-white/5 hover:text-obsidian-text'
            }`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${kindDot(s2.kind)} shrink-0`} />
            <span className="truncate">{s2.label}</span>
            <span className="shrink-0 ml-auto font-mono text-[10px]">
              {kindLabel(s2.kind)} · {fmtSourceBytes(s2.sizeBytes)}
            </span>
          </button>
        ))}
      </div>
    ) : null;

  const zcodeCard: ReactNode = zcodeSources.length || zcodeDefault ? (
    <div className={itemWrap} key="zcode-provider">
      <button
        onClick={() => {
          if (!zcodeDefault) return;
          if (isTop) { onSelect(zcodeDefault.id); return; }
          if (zcodeActive && zcodeSources.length > 1) {
            setExpanded((e) => (e === zcodeDefault.id ? null : (zcodeDefault?.id ?? null)));
          } else {
            setExpanded(zcodeDefault.id);
            onSelect(zcodeDefault.id);
          }
        }}
        className={itemBtn(zcodeActive)}
      >
        <img src="/brands/zcode.png" alt="ZCode" className="h-9 w-9 shrink-0 rounded-lg object-cover" />
        <span className="flex-1 min-w-0">
          <span className={isTop ? 'block text-xs font-semibold text-obsidian-text truncate' : 'block text-sm font-semibold text-obsidian-text truncate'}>
            ZCode
          </span>
          {!isTop ? (
            zcodeActive ? (
              <span className="mt-0.5 flex items-center gap-1.5">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
                </span>
                <span className="text-[10px] font-mono text-emerald-400">active</span>
              </span>
            ) : (
              <span className="block text-[10px] font-mono text-obsidian-muted truncate">bấm để xem</span>
            )
          ) : null}
        </span>
        {!isTop && zcodeSources.length > 1 ? (
          <ChevronDown className={`w-3.5 h-3.5 text-obsidian-muted transition-transform ${zcodeActive && expanded === zcodeDefault?.id ? 'rotate-180' : ''}`} />
        ) : null}
      </button>
      {zcodeDefault ? subSources(zcodeSources) : null}
    </div>
  ) : null;

  const claudeCard: ReactNode = claudeSource ? (
    <div className={itemWrap} key="claude-provider">
      <button
        onClick={() => onSelect(claudeSource.id)}
        className={itemBtn(claudeActive)}
      >
        <span className="h-9 w-9 shrink-0 rounded-lg bg-obsidian-950 border border-obsidian-border flex items-center justify-center">
          <img src="/brands/claude.svg" alt="Claude Code" className="h-5 w-5" />
        </span>
        <span className="flex-1 min-w-0">
          <span className={isTop ? 'block text-xs font-semibold text-obsidian-text truncate' : 'block text-sm font-semibold text-obsidian-text truncate'}>
            Claude Code
          </span>
          {!isTop && claudeActive ? (
            <span className="mt-0.5 flex items-center gap-1.5">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              <span className="text-[10px] font-mono text-emerald-400">active</span>
            </span>
          ) : null}
        </span>
      </button>
    </div>
  ) : null;

  const placeholderCards: ReactNode[] = PLACEHOLDERS.map(({ name, Glyph, note }) => (
    <div className={itemWrap} key={name}>
      <div
        className={`${itemBtn(false)} opacity-45 cursor-not-allowed`}
        title={note}
      >
        <span className="h-9 w-9 shrink-0 rounded-lg bg-obsidian-750 border border-obsidian-border flex items-center justify-center text-obsidian-muted">
          <Glyph className="w-4 h-4" />
        </span>
        <span className="flex-1 min-w-0">
          <span className={isTop ? 'block text-xs font-semibold text-obsidian-muted truncate' : 'block text-sm font-semibold text-obsidian-muted truncate'}>
            {name}
          </span>
          {!isTop ? <span className="block text-[10px] font-mono text-obsidian-muted/70">{note}</span> : null}
        </span>
      </div>
    </div>
  ));

  return (
    <nav className={wrap} data-purpose="provider-nav">
      {!isTop ? (
        <p className="px-2.5 pt-1 pb-2 text-[10px] font-mono uppercase tracking-wider text-obsidian-muted">
          Providers
        </p>
      ) : null}
      <div className={isTop ? 'contents' : 'space-y-1'}>
        {zcodeCard}
        {claudeCard}
        {!isTop ? placeholderCards : placeholderCards.slice(0, 2)}
      </div>
    </nav>
  );
}

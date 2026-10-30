'use client';

import { Blocks, KeyRound, Mountain, Rocket, Terminal } from 'lucide-react';
import type { ComponentType, ReactNode } from 'react';
import type { SourceInfoDto } from '@/lib/types';

interface Props {
  sources: SourceInfoDto[];
  source: string;
  onSelect: (id: string) => void;
  onOpenSettings?: () => void;
}

const PLACEHOLDERS: { name: string; Glyph: ComponentType<{ className?: string }> }[] = [
  { name: 'Cline Code', Glyph: Blocks },
  { name: 'Kilo Code', Glyph: Mountain },
  { name: 'Antigravity', Glyph: Rocket },
  { name: 'Codex CLI', Glyph: Terminal },
];

/**
 * Thanh menu trái kiểu macOS dock: chỉ icon, sát lề trái, bo tròn 2 đầu,
 * hover icon to lên + sáng lên + tooltip tên (hiệu ứng kiểu dock).
 * Chọn icon = chọn nguồn dữ liệu.
 */
export function ProviderNav({ sources, source, onSelect, onOpenSettings }: Props) {
  const zcodeSources = sources.filter((s) => s.kind === 'live');
  const claudeSource = sources.find((s) => s.kind === 'claude');
  const zcodeDefault = zcodeSources.find((s) => s.kind === 'live') ?? zcodeSources[0];

  const zActive = zcodeSources.some((s) => s.id === source);
  const cActive = source === claudeSource?.id;

  return (
    <nav
      data-purpose="provider-nav"
      className="fixed left-6 top-1/2 z-40 flex h-auto w-16 -translate-y-1/2 flex-col items-center gap-3 glass-strong rounded-full px-3 py-4"
    >
      <RailItem name="ZCode" active={zActive} onClick={() => zcodeDefault && onSelect(zcodeDefault.id)}>
        <img src="/brands/zcode.png" alt="" className="h-7 w-7 rounded-lg object-cover" />
      </RailItem>

      {claudeSource ? (
        <RailItem name="Claude Code" active={cActive} onClick={() => onSelect(claudeSource.id)}>
          <img src="/brands/claude.svg" alt="" className="h-6 w-6" />
        </RailItem>
      ) : null}

      <div className="my-1 h-px w-6 bg-obsidian-border/90" />

      {PLACEHOLDERS.map(({ name, Glyph }) => (
        <RailItem key={name} name={`${name} — sắp có`} active={false} dimmed>
          <Glyph className="h-6 w-6" />
        </RailItem>
      ))}

      <div className="my-1 h-px w-6 bg-obsidian-border/90" />

      <div className="group relative flex justify-center">
        <button
          onClick={onOpenSettings}
          title="Cấu hình API key"
          aria-label="Cấu hình API key"
          className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-obsidian-muted transition-all duration-200 hover:scale-110 hover:bg-white/10 hover:brightness-125"
        >
          <KeyRound className="h-5 w-5" />
        </button>
        <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 translate-x-[-4px] whitespace-nowrap rounded-lg glass-thin px-2 py-1 text-[11px] text-obsidian-text opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
          Cấu hình API key
        </span>
      </div>
    </nav>
  );
}

function RailItem({
  name,
  active,
  onClick,
  children,
  dimmed,
}: {
  name: string;
  active: boolean;
  onClick?: () => void;
  children: ReactNode;
  dimmed?: boolean;
}) {
  return (
    <div className="group relative flex justify-center">
      <button
        onClick={onClick}
        title={name}
        className={`cursor-pointer relative flex h-10 w-10 items-center justify-center rounded-xl transition-all duration-200 hover:scale-110 hover:bg-white/10 hover:brightness-125 active:scale-95 ${
          active ? 'bg-violet-500/15 shadow-[0_0_16px_-2px_rgba(139,92,246,0.5)]' : ''
        } ${dimmed ? 'opacity-40' : ''}`}
      >
        {children}
        {active ? (
          <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-obsidian-950" />
        ) : null}
      </button>
      {/* tooltip bên phải — hover mới hiện */}
      <span className="pointer-events-none absolute left-full top-1/2 z-50 ml-2 -translate-y-1/2 translate-x-[-4px] whitespace-nowrap rounded-lg glass-thin px-2 py-1 text-[11px] text-obsidian-text opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
        {name}
      </span>
    </div>
  );
}

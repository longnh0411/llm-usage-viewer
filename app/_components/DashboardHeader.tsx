'use client';

import { useState } from 'react';
import {
  Check,
  ChevronDown,
  Cpu,
  DatabaseZap,
  Download,
  RefreshCw,
} from 'lucide-react';
import type { SourceInfoDto } from '@/lib/types';
import { ThemeToggle } from '@/app/_components/ThemeToggle';
import { QuotaStrip } from '@/app/_components/QuotaStrip';

const sourceLogo = (kind: SourceInfoDto['kind']): string =>
  kind === 'claude' ? '/brands/claude.svg' : kind === 'opencode' ? '/brands/opencode.svg' : '/brands/zcode.png';

export function DashboardHeader({
  sources,
  source,
  sourcesLoading,
  onSelectSource,
  onRefresh,
  onExportJson,
  onOpenSync,
}: {
  sources: SourceInfoDto[];
  source: string;
  sourcesLoading: boolean;
  onSelectSource: (id: string) => void;
  onRefresh: () => void;
  onExportJson: () => void;
  onOpenSync: () => void;
}) {
  const [providerOpen, setProviderOpen] = useState(false);
  const selected = sources.find((s) => s.id === source);

  return (
    <header className="shrink-0 z-40 px-4 pt-4 lg:px-8">
      <div className="w-full glass-strong rounded-full px-4 py-2.5 shadow-2xl lg:px-6">
        {/* grid 3 cột: trái = nguồn dữ liệu, giữa = hạn mức, phải = hành động.
            Quota nằm chính giữa header (justify-center cột giữa). */}
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3">
          <div className="flex shrink-0 items-center gap-3.5">
            <div className="h-10 w-10 flex items-center justify-center shrink-0">
              {selected ? (
                <img src={sourceLogo(selected.kind)} alt="" className="h-8 w-8 object-contain" />
              ) : (
                <Cpu className="w-6 h-6 text-accent-violetbright" />
              )}
            </div>
            <div className="relative">
              <button
                onClick={() => setProviderOpen((v) => !v)}
                title="Chọn provider"
                aria-label="Chọn provider"
                className="flex cursor-pointer items-center gap-1.5 rounded-full px-2 py-1 transition-colors hover:bg-white/10"
              >
                <span className="max-w-[220px] truncate text-base font-bold tracking-tight text-obsidian-text">
                  {selected?.label ?? (sourcesLoading ? 'Đang tải…' : 'Chọn provider')}
                </span>
                <ChevronDown className={`h-4 w-4 shrink-0 text-obsidian-muted transition-transform ${providerOpen ? 'rotate-180' : ''}`} />
              </button>

              {providerOpen ? (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setProviderOpen(false)} aria-hidden />
                  <div className="absolute left-0 top-full z-50 mt-2 w-56 overflow-hidden rounded-xl border border-obsidian-border bg-obsidian-900/95 p-1 shadow-[0_18px_50px_-12px_rgba(0,0,0,0.8)] backdrop-blur-2xl">
                    {sources.map((s) => (
                      <button
                        key={s.id}
                        onClick={() => {
                          onSelectSource(s.id);
                          setProviderOpen(false);
                        }}
                        className={`flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-obsidian-800/70 ${
                          s.id === source ? 'bg-obsidian-800/60 text-obsidian-text' : 'text-obsidian-muted'
                        }`}
                      >
                        <img src={sourceLogo(s.kind)} alt="" className="h-5 w-5 shrink-0 object-contain" />
                        <span className="min-w-0 flex-1 truncate">{s.label}</span>
                        {s.id === source ? <Check className="h-3.5 w-3.5 shrink-0 text-accent-emerald" /> : null}
                      </button>
                    ))}
                    {sources.length === 0 ? (
                      <p className="px-2.5 py-2 text-[11px] text-obsidian-muted">Chưa có nguồn dữ liệu</p>
                    ) : null}
                  </div>
                </>
              ) : null}
            </div>
          </div>

          <div className="flex min-w-0 justify-center">
            <QuotaStrip />
          </div>

          <div className="flex shrink-0 flex-nowrap items-center justify-end gap-2.5 sm:gap-3">
            <div className="glass-thin flex shrink-0 items-center gap-2 whitespace-nowrap px-2.5 py-1.5 rounded-full text-xs text-obsidian-muted">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              <span className="font-mono text-emerald-400 text-[11px] tracking-wide">LIVE SYNC</span>
            </div>

            <button
              onClick={onRefresh}
              title="Làm mới dữ liệu"
              className=" cursor-pointer glass-thin shrink-0 rounded-full p-2 hover:bg-white/10 text-obsidian-muted hover:text-obsidian-text transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
            </button>

            <button
              onClick={onExportJson}
              className=" cursor-pointer glass-thin inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-full hover:bg-white/10 text-xs text-obsidian-text hover:text-obsidian-text transition-colors"
            >
              <Download className="w-3.5 h-3.5 text-obsidian-muted" />
              <span>Xuất JSON</span>
            </button>

            <button
              onClick={onOpenSync}
              title="Đồng bộ data ZCode qua GitHub Release"
              className="glass-thin inline-flex cursor-pointer shrink-0 items-center gap-1.5 whitespace-nowrap px-3 py-1.5 rounded-full hover:bg-white/10 text-xs text-obsidian-text transition-colors"
            >
              <DatabaseZap className="w-3.5 h-3.5 text-accent-violetbright" />
              <span>Đồng bộ</span>
            </button>

            <ThemeToggle />
            <div className="h-8 w-8 rounded-lg bg-obsidian-800/70 border border-obsidian-border flex items-center justify-center font-mono text-xs font-semibold text-white ml-1">
              N
            </div>
          </div>
        </div>
      </div>
    </header>
  );
}

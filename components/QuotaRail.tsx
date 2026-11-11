'use client';

import { OllamaQuota } from '@/components/OllamaQuota';
import { CharmQuota } from '@/components/CharmQuota';
import { CommandCodeQuota } from '@/components/CommandCodeQuota';
import { ZcodeQuota } from '@/components/ZcodeQuota';
import { OpenCodeQuota } from '@/components/OpenCodeQuota';
import { QuotaIsland } from '@/components/QuotaIsland';

/**
 * Dock phải kiểu macOS: hạn mức Ollama + Charm + Command Code + ZCode + OpenCode free
 * (icon donut, hover to/sáng như dock trái) và nút cấu hình API key của provider.
 */
export function QuotaRail({ onOpenSettings }: { onOpenSettings?: () => void }) {
  return (
    <div
      data-purpose="quota-rail"
      className="fixed right-6 top-1/2 z-40 flex h-auto w-16 -translate-y-1/2 flex-col items-center gap-3 glass-strong rounded-full px-2 py-4"
    >
      <OllamaQuota />
      <CharmQuota />
      <CommandCodeQuota />
      <ZcodeQuota />
      <OpenCodeQuota />
      <QuotaIsland />

      <div className="my-1 h-0.5 w-7 rounded-full bg-obsidian-muted/60" />

      <div className="group relative flex justify-center">
        <button
          onClick={onOpenSettings}
          title="Cấu hình API key"
          aria-label="Cấu hình API key"
          className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-amber-400 drop-shadow-[0_0_6px_rgba(251,191,36,0.55)] transition-all duration-200 hover:scale-110 hover:bg-amber-400/10 hover:text-amber-300 hover:drop-shadow-[0_0_10px_rgba(251,191,36,0.85)]"
        >
          <svg viewBox="0 0 24 24" className="h-5 w-5" fill="currentColor" aria-hidden>
            <path d="M12.65 10C11.83 7.67 9.61 6 7 6c-3.31 0-6 2.69-6 6s2.69 6 6 6c2.61 0 4.83-1.67 5.65-4H17v4h4v-4h2v-4H12.65zM7 14c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z" />
          </svg>
        </button>
        {/* tooltip bên trái — dock phải nên mở ngược lại */}
        <span className="pointer-events-none absolute right-full top-1/2 z-50 mr-2 -translate-y-1/2 translate-x-[4px] whitespace-nowrap rounded-lg glass-thin px-2 py-1 text-[11px] text-obsidian-text opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
          Cấu hình API key
        </span>
      </div>
    </div>
  );
}

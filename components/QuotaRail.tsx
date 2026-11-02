'use client';

import { OllamaQuota } from '@/components/OllamaQuota';
import { CharmQuota } from '@/components/CharmQuota';
import { CommandCodeQuota } from '@/components/CommandCodeQuota';
import { ZcodeQuota } from '@/components/ZcodeQuota';

/** Dock phải kiểu macOS: hạn mức Ollama + Charm + Command Code + ZCode (icon donut, hover to/sáng như dock trái). */
export function QuotaRail() {
  return (
    <div
      data-purpose="quota-rail"
      className="fixed right-6 top-1/2 z-40 flex h-auto w-16 -translate-y-1/2 flex-col items-center gap-3 glass-strong rounded-full px-2 py-4"
    >
      <OllamaQuota />
      <CharmQuota />
      <CommandCodeQuota />
      <ZcodeQuota />
    </div>
  );
}

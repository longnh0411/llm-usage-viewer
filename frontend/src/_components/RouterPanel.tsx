'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, Copy, LogOut, Route } from 'lucide-react';
import { listRouterModels } from '@/lib/router/model-catalog';
import { ComboManager } from '@/app/_components/ComboManager';

interface ModelDto {
  provider: string;
  providerLabel: string;
  id: string;
  name: string;
}

const ENDPOINTS = [
  { path: '/api/v1/chat/completions', format: 'OpenAI' },
  { path: '/api/v1/messages', format: 'Anthropic' },
];

export function RouterPanel() {
  const [models, setModels] = useState<ModelDto[]>([]);
  const [copied, setCopied] = useState<string | null>(null);
  const [baseUrl, setBaseUrl] = useState('');

  useEffect(() => {
    setModels(listRouterModels() as ModelDto[]);
    setBaseUrl(window.location.origin);
  }, []);

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(text);
      setTimeout(() => setCopied(null), 1600);
    } catch {
      // clipboard bị chặn — bỏ qua
    }
  }, []);

  return (
    <section aria-label="Router" className="glass-strong glass-hover rounded-2xl p-4 shadow-2xl">
      <div className="mb-3 flex items-center gap-2">
        <Route className="h-4 w-4 text-accent-violetbright" />
        <h2 className="text-base font-bold tracking-tight text-obsidian-text">Router LLM</h2>
        <span className="font-mono text-[10px] text-obsidian-muted">
          trỏ base_url của CLI vào đây
        </span>
        <button
          onClick={() => {
            void fetch('/api/auth/logout', { method: 'POST' }).then(() => {
              window.location.href = '/login';
            });
          }}
          title="Đăng xuất"
          className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-obsidian-border px-3 py-1 text-xs text-obsidian-muted transition-colors hover:border-red-800/60 hover:text-red-300"
        >
          <LogOut className="h-3.5 w-3.5" />
          <span>Đăng xuất</span>
        </button>
      </div>

      <div className="space-y-3">
        {ENDPOINTS.map((e) => (
          <div key={e.path} className="glass-thin flex items-center gap-2 rounded-xl px-3 py-2">
            <span className="shrink-0 rounded-md bg-violet-950/60 px-1.5 py-0.5 font-mono text-[10px] text-accent-violetbright">
              {e.format}
            </span>
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-obsidian-text">
              {baseUrl}
              {e.path}
            </code>
            <button
              onClick={() => void copy(`${baseUrl}${e.path}`)}
              title="Sao chép"
              aria-label="Sao chép endpoint"
              className="grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md border border-obsidian-border text-obsidian-muted transition-colors hover:text-obsidian-text"
            >
              {copied === `${baseUrl}${e.path}` ? (
                <Check className="h-3.5 w-3.5 text-accent-emerald" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        ))}

        <div className="glass-thin rounded-xl px-3 py-2">
          <p className="mb-1.5 text-[11px] font-medium text-obsidian-muted">
            Model dùng được ({models.length})
          </p>
          <div className="flex flex-wrap gap-1.5">
            {models.map((m) => (
              <button
                key={m.id}
                onClick={() => void copy(m.id)}
                title={`${m.providerLabel} — ${m.name}`}
                className="cursor-pointer rounded-md bg-obsidian-800/70 px-2 py-1 font-mono text-[10px] text-obsidian-text transition-colors hover:bg-accent-violet/20"
              >
                {m.id}
              </button>
            ))}
          </div>
        </div>

        <ComboManager modelIds={models.map((m) => m.id)} />
      </div>
    </section>
  );
}

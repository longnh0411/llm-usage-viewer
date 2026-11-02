'use client';

import { useCallback, useEffect, useState } from 'react';
import { KeyRound, X } from 'lucide-react';
import { SkeletonBlock } from '@/components/SkeletonBlock';

interface KeyStatus {
  configured: boolean;
  source: 'file' | 'env' | null;
}

const PROVIDERS: { id: 'ollama' | 'charm' | 'zcode' | 'commandcode'; name: string; hint: string; link: string; linkText: string }[] = [
  {
    id: 'ollama',
    name: 'Ollama Cloud',
    hint: 'sk-… lấy ở ollama.com/settings/keys',
    link: 'https://ollama.com/settings/keys',
    linkText: 'ollama.com/settings/keys',
  },
  {
    id: 'charm',
    name: 'Charm Hyper',
    hint: 'sk-hyper-… lấy ở dashboard Charm',
    link: 'https://hyper.charm.land/docs/api/credits.html',
    linkText: 'hyper.charm.land/docs',
  },
  {
    id: 'zcode',
    name: 'ZCode (Z.ai)',
    hint: 'API key coding plan của Z.ai (token trong ZCode Desktop bị 401 từ app ngoài)',
    link: 'https://z.ai',
    linkText: 'z.ai',
  },
  {
    id: 'commandcode',
    name: 'Command Code',
    hint: 'user_… lấy ở commandcode.ai/settings/keys',
    link: 'https://commandcode.ai/settings/keys',
    linkText: 'commandcode.ai/settings/keys',
  },
];

/** Hộp cấu hình API key — lưu vào data/provider-keys.json (không cần sửa .env). */
export function ProviderKeys({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<Record<string, KeyStatus> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/provider-keys');
      const d = (await r.json()) as { keys?: Record<string, KeyStatus> };
      setStatus(d.keys ?? {});
    } catch {
      setStatus({});
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const save = async (id: (typeof PROVIDERS)[number]['id']): Promise<void> => {
    await fetch('/api/provider-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: id, key: drafts[id] ?? '' }),
    });
    setDrafts((d) => ({ ...d, [id]: '' }));
    setSaved(id);
    setTimeout(() => setSaved(null), 1800);
    await load();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-obsidian-950/70 cursor-pointer" onClick={onClose} aria-hidden />
      <div className="relative w-[min(92vw,440px)] glass-strong rounded-2xl border border-obsidian-border shadow-[0_24px_70px_-12px_rgba(0,0,0,0.8)] p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
              <KeyRound className="w-4 h-4" />
            </span>
            <span className="text-sm font-bold text-obsidian-text">API key của provider</span>
          </div>
          <button
            onClick={onClose}
            title="Đóng"
            className="p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4">
          {PROVIDERS.map((p) => {
            const st = status?.[p.id];
            return (
              <div key={p.id} className="glass-thin rounded-xl p-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <span className="text-xs font-semibold text-obsidian-text">{p.name}</span>
                  {st?.configured ? (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-accent-emerald">
                      đã cấu hình ({st.source === 'env' ? 'từ .env' : 'đã lưu'})
                    </span>
                  ) : (
                    <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-border text-obsidian-muted">
                      chưa có key
                    </span>
                  )}
                </div>
                <input
                  type="password"
                  value={drafts[p.id] ?? ''}
                  onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                  placeholder={p.hint}
                  autoComplete="off"
                  className="w-full bg-obsidian-950 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs font-mono text-obsidian-text outline-none"
                />
                <div className="mt-2 flex items-center gap-2">
                  <button
                    onClick={() => void save(p.id)}
                    className="px-3 py-1.5 rounded-lg bg-accent-violet hover:bg-violet-500 text-white text-xs font-medium cursor-pointer transition-colors"
                  >
                    Lưu
                  </button>
                  {st?.configured ? (
                    <button
                      onClick={() => void save(p.id)}
                      className="px-3 py-1.5 rounded-lg border border-obsidian-border text-xs text-obsidian-muted hover:text-obsidian-text cursor-pointer transition-colors"
                    >
                      Xoá key
                    </button>
                  ) : null}
                  {saved === p.id ? <span className="text-[10px] font-mono text-accent-emerald">đã lưu ✓</span> : null}
                  <a
                    href={p.link}
                    target="_blank"
                    rel="noreferrer"
                    className="ml-auto text-[11px] text-accent-cyan hover:underline cursor-pointer"
                  >
                    {p.linkText}
                  </a>
                </div>
              </div>
            );
          })}
        </div>

        <p className="mt-4 text-[11px] text-obsidian-muted leading-relaxed">
          Key được lưu ở <code className="font-mono text-obsidian-text">data/provider-keys.json</code> (file này đã gitignore,
          không đẩy lên git). Ưu tiên key trong file, sau đó mới tới biến môi trường trong <code className="font-mono">.env</code>.
        </p>
      </div>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check, KeyRound, Trash2, X } from 'lucide-react';

interface KeyStatus {
  configured: boolean;
  source: 'file' | null;
}

const PROVIDERS: {
  id: 'ollama' | 'zcode' | 'commandcode' | 'glm';
  name: string;
  hint: string;
  link: string;
  linkText: string;
  logo: string;
  logoClass?: string;
}[] = [
  {
    id: 'ollama',
    name: 'Ollama Cloud',
    hint: 'sk-… lấy ở ollama.com/settings/keys',
    link: 'https://ollama.com/settings/keys',
    linkText: 'ollama.com/settings/keys',
    logo: '/brands/ollama.svg',
    logoClass: 'invert',
  },
  {
    id: 'glm',
    name: 'GLM (Z.ai)',
    hint: 'API key coding plan — dùng cho router /v1',
    link: 'https://open.bigmodel.cn/usercenter/apikeys',
    linkText: 'open.bigmodel.cn/usercenter/apikeys',
    logo: '/brands/zcode.png',
  },
  {
    id: 'zcode',
    name: 'ZCode (Z.ai)',
    hint: 'API key coding plan của Z.ai (token trong ZCode Desktop bị 401 từ app ngoài)',
    link: 'https://z.ai',
    linkText: 'z.ai',
    logo: '/brands/zcode.png',
  },
  {
    id: 'commandcode',
    name: 'Command Code',
    hint: 'user_… lấy ở commandcode.ai/settings/keys',
    link: 'https://commandcode.ai/settings/keys',
    linkText: 'commandcode.ai/settings/keys',
    logo: '/brands/commandcode.png',
  },
];

/** Giá trị giả hiển thị khi provider đã có key — không thể copy, chỉ để báo "đã có key". */
const MASKED_VALUE = '••••••••••••••••';

/** Hộp cấu hình API key — lưu vào data/provider-keys.json (không cần sửa .env). */
export function ProviderKeys({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [status, setStatus] = useState<Record<string, KeyStatus> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState<Record<string, boolean>>({});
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

  const persist = async (id: (typeof PROVIDERS)[number]['id'], key: string): Promise<void> => {
    await fetch('/api/provider-keys', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: id, key }),
    });
    setDrafts((d) => ({ ...d, [id]: '' }));
    setEditing((e) => ({ ...e, [id]: false }));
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
            const draft = drafts[p.id] ?? '';
            const isEditing = editing[p.id] === true || !st?.configured;
            const showMasked = !!st?.configured && !isEditing && draft === '';
            return (
              <div key={p.id} className="glass-thin rounded-xl p-3">
                <div className="flex items-center justify-between gap-2 mb-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-obsidian-border/70 bg-obsidian-950">
                      <img src={p.logo} alt="" className={`h-5 w-5 object-contain ${p.logoClass ?? ''}`} />
                    </span>
                    <span className="truncate text-xs font-semibold text-obsidian-text">{p.name}</span>
                  </div>
                  {st?.configured ? (
                    <span className="shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-accent-emerald">
                      đã cấu hình
                    </span>
                  ) : (
                    <span className="shrink-0 text-[10px] font-mono px-1.5 py-0.5 rounded bg-obsidian-800 border border-obsidian-border text-obsidian-muted">
                      chưa có key
                    </span>
                  )}
                </div>

                {showMasked ? (
                  <button
                    type="button"
                    onClick={() => setEditing((e) => ({ ...e, [p.id]: true }))}
                    onCopy={(e) => e.preventDefault()}
                    onCut={(e) => e.preventDefault()}
                    title="Giá trị đã ẩn — bấm để nhập key mới"
                    className="w-full select-none cursor-pointer rounded-lg border border-obsidian-border bg-obsidian-950 px-2.5 py-1.5 text-left font-mono text-xs tracking-[0.18em] text-obsidian-muted outline-none transition-colors hover:border-accent-violet/60"
                  >
                    {MASKED_VALUE}
                  </button>
                ) : (
                  <input
                    type="password"
                    value={draft}
                    autoFocus={editing[p.id] === true}
                    onChange={(e) => setDrafts((d) => ({ ...d, [p.id]: e.target.value }))}
                    onBlur={() => {
                      if (st?.configured && draft.trim() === '') setEditing((e) => ({ ...e, [p.id]: false }));
                    }}
                    placeholder={st?.configured ? 'Nhập key mới để thay thế…' : p.hint}
                    autoComplete="off"
                    className="w-full bg-obsidian-950 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs font-mono text-obsidian-text outline-none"
                  />
                )}

                <div className="mt-2 flex items-center gap-1.5">
                  <button
                    onClick={() => void persist(p.id, draft)}
                    disabled={draft.trim() === ''}
                    title="Lưu key"
                    aria-label="Lưu key"
                    className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg bg-accent-violet text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Check className="h-4 w-4" />
                  </button>
                  {st?.configured ? (
                    <button
                      onClick={() => void persist(p.id, '')}
                      title="Xoá key"
                      aria-label="Xoá key"
                      className="grid h-7 w-7 cursor-pointer place-items-center rounded-lg border border-obsidian-border text-obsidian-muted transition-colors hover:border-red-800/60 hover:text-red-300"
                    >
                      <Trash2 className="h-4 w-4" />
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
      </div>
    </div>
  );
}

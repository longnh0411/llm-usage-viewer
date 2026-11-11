'use client';

import { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { PictureInPicture2, X } from 'lucide-react';
import type { OllamaQuotaSnapshot } from '@/lib/types-ollama';
import type { CharmQuotaSnapshot } from '@/lib/types-charm';
import type { CommandCodeQuotaSnapshot } from '@/lib/types-commandcode';
import type { ZcodeQuotaSnapshot } from '@/lib/types-zcode';
import type { OpencodeFreeQuotaSnapshot } from '@/lib/types-opencode-quota';

/** Document Picture-in-Picture chỉ có trên Chromium; khai báo tối thiểu để dùng. */
interface DocumentPictureInPictureApi {
  window: Window | null;
  requestWindow(options?: { width?: number; height?: number; disallowReturnToOpener?: boolean }): Promise<Window>;
}
declare global {
  interface Window {
    documentPictureInPicture?: DocumentPictureInPictureApi;
  }
}

interface IslandWindow {
  label: string;
  pct: number;
}

interface IslandItem {
  name: string;
  logo: string;
  windows: IslandWindow[];
}

const clamp = (pct: number): number => Math.min(100, Math.max(0, pct));
const barColor = (pct: number): string => (pct >= 80 ? '#f43f5e' : pct >= 60 ? '#f59e0b' : '#10b981');

/** Copy toàn bộ stylesheet của app sang cửa sổ PiP để Tailwind/theme hoạt động. */
function copyStyles(source: Document, target: Document): void {
  for (const sheet of Array.from(source.styleSheets)) {
    try {
      const css = Array.from(sheet.cssRules)
        .map((rule) => rule.cssText)
        .join('\n');
      const style = target.createElement('style');
      style.textContent = css;
      target.head.appendChild(style);
    } catch {
      if (sheet.href) {
        const link = target.createElement('link');
        link.rel = 'stylesheet';
        link.href = sheet.href;
        target.head.appendChild(link);
      }
    }
  }
}

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const r = await fetch(url);
    return r.ok ? ((await r.json()) as T) : null;
  } catch {
    return null;
  }
}

function buildItems(
  ollama: OllamaQuotaSnapshot | null,
  charm: CharmQuotaSnapshot | null,
  commandcode: CommandCodeQuotaSnapshot | null,
  zcode: ZcodeQuotaSnapshot | null,
  opencode: OpencodeFreeQuotaSnapshot | null,
): IslandItem[] {
  const items: IslandItem[] = [];

  if (ollama?.session) {
    const windows: IslandWindow[] = [{ label: '5 giờ', pct: ollama.session.usedPct }];
    if (ollama.weekly) windows.push({ label: 'Tuần', pct: ollama.weekly.usedPct });
    items.push({ name: 'Ollama', logo: '/brands/ollama.svg', windows });
  } else if (ollama?.kind === 'credits' && ollama.credits?.pctRemaining != null) {
    items.push({
      name: 'Ollama',
      logo: '/brands/ollama.svg',
      windows: [{ label: 'Credit', pct: 100 - ollama.credits.pctRemaining }],
    });
  }

  if (charm?.pctUsed != null) {
    items.push({ name: 'Charm', logo: '/brands/charm.png', windows: [{ label: 'Tuần', pct: charm.pctUsed }] });
  }

  if (commandcode?.fiveHour || commandcode?.weekly) {
    const windows: IslandWindow[] = [];
    if (commandcode.fiveHour) windows.push({ label: '5 giờ', pct: commandcode.fiveHour.pctUsed });
    if (commandcode.weekly) windows.push({ label: 'Tuần', pct: commandcode.weekly.pctUsed });
    items.push({ name: 'Command Code', logo: '/brands/commandcode.png', windows });
  }

  if (zcode?.limits?.length) {
    const fiveHour = zcode.limits.find((l) => l.title.includes('giờ'));
    const weekly = zcode.limits.find((l) => l.title.toLowerCase().includes('tuần'));
    const windows: IslandWindow[] = [];
    if (fiveHour) windows.push({ label: '5 giờ', pct: fiveHour.pct });
    if (weekly) windows.push({ label: 'Tuần', pct: weekly.pct });
    if (!windows.length) windows.push({ label: 'Hạn mức', pct: zcode.pctUsed ?? 0 });
    items.push({ name: 'ZCode', logo: '/brands/zcode.png', windows });
  } else if (zcode?.pctUsed != null) {
    items.push({ name: 'ZCode', logo: '/brands/zcode.png', windows: [{ label: 'Hạn mức', pct: zcode.pctUsed }] });
  }

  if (opencode) {
    const peak = (opencode.models ?? []).reduce((max, m) => Math.max(max, m.pctUsed), 0);
    items.push({ name: 'OpenCode', logo: '/brands/opencode.svg', windows: [{ label: 'Hôm nay', pct: peak }] });
  }

  return items;
}

export function QuotaIsland() {
  const [pipWindow, setPipWindow] = useState<Window | null>(null);
  const [supported, setSupported] = useState(false);

  useEffect(() => {
    setSupported(typeof window !== 'undefined' && 'documentPictureInPicture' in window);
  }, []);

  const open = useCallback(async () => {
    const api = window.documentPictureInPicture;
    if (!api) return;
    if (api.window) {
      api.window.focus();
      return;
    }
    try {
      const win = await api.requestWindow({ width: 380, height: 280, disallowReturnToOpener: false });
      copyStyles(document, win.document);
      win.document.documentElement.className = document.documentElement.className;
      win.document.documentElement.style.height = '100%';
      win.document.body.style.height = '100vh';
      win.document.body.style.margin = '0';
      win.document.body.style.overflow = 'hidden';
      win.document.body.style.background = 'var(--c-page-bg)';
      win.document.title = 'Hạn mức provider';
      win.addEventListener('pagehide', () => setPipWindow(null));
      setPipWindow(win);
    } catch {
      /* user từ chối / trình duyệt chặn */
    }
  }, []);

  // đồng bộ dark/light khi toggle theme ở cửa sổ chính
  useEffect(() => {
    if (!pipWindow) return;
    const sync = (): void => {
      pipWindow.document.documentElement.className = document.documentElement.className;
    };
    const obs = new MutationObserver(sync);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, [pipWindow]);

  const close = useCallback(() => {
    pipWindow?.close();
    setPipWindow(null);
  }, [pipWindow]);

  return (
    <>
      <div className="group relative flex justify-center">
        <button
          onClick={open}
          title={
            supported
              ? 'Dynamic Island hạn mức (Picture-in-Picture)'
              : 'Trình duyệt không hỗ trợ Picture-in-Picture'
          }
          aria-label="Mở Dynamic Island hạn mức"
          disabled={!supported}
          className="relative flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-accent-cyan drop-shadow-[0_0_6px_rgba(6,182,212,0.45)] transition-all duration-200 hover:scale-110 hover:bg-cyan-400/10 hover:text-cyan-300 hover:drop-shadow-[0_0_10px_rgba(6,182,212,0.8)] disabled:cursor-not-allowed disabled:opacity-30"
        >
          <PictureInPicture2 className="h-5 w-5" />
        </button>
        <span className="pointer-events-none absolute right-full top-1/2 z-50 mr-2 -translate-y-1/2 translate-x-[4px] whitespace-nowrap rounded-lg glass-thin px-2 py-1 text-[11px] text-obsidian-text opacity-0 transition-all duration-150 group-hover:translate-x-0 group-hover:opacity-100">
          Dynamic Island hạn mức
        </span>
      </div>

      {pipWindow ? createPortal(<QuotaIslandContent onClose={close} />, pipWindow.document.body) : null}
    </>
  );
}

function QuotaIslandContent({ onClose }: { onClose: () => void }) {
  const [items, setItems] = useState<IslandItem[]>([]);
  const [fetchedAt, setFetchedAt] = useState<number | null>(null);

  useEffect(() => {
    let alive = true;
    const load = async (): Promise<void> => {
      const [ollama, charm, commandcode, zcode, opencode] = await Promise.all([
        getJson<OllamaQuotaSnapshot>('/api/quota'),
        getJson<CharmQuotaSnapshot>('/api/charm-quota'),
        getJson<CommandCodeQuotaSnapshot>('/api/commandcode-quota'),
        getJson<ZcodeQuotaSnapshot>('/api/zcode-quota'),
        getJson<OpencodeFreeQuotaSnapshot>('/api/opencode-quota'),
      ]);
      if (!alive) return;
      setItems(buildItems(ollama, charm, commandcode, zcode, opencode));
      setFetchedAt(Date.now());
    };
    void load();
    const iv = setInterval(() => void load(), 60_000);
    return () => {
      alive = false;
      clearInterval(iv);
    };
  }, []);

  return (
    <div className="flex h-full w-full flex-col gap-2 border border-white/10 bg-obsidian-900/95 px-3 py-2.5 text-obsidian-text">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-tight">Hạn mức provider</span>
        <div className="flex items-center gap-1.5">
          {fetchedAt ? (
            <span className="font-mono text-[9px] text-obsidian-muted">
              {new Date(fetchedAt).toLocaleTimeString('vi-VN')}
            </span>
          ) : null}
          <button
            onClick={onClose}
            title="Đóng"
            className="cursor-pointer rounded-md p-1 text-obsidian-muted transition-colors hover:bg-obsidian-800/70 hover:text-obsidian-text"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-0.5">
        {items.map((item) => (
          <div key={item.name} className="flex items-center gap-2">
            <img src={item.logo} alt="" className="h-5 w-5 shrink-0 rounded object-contain" />
            <span className="w-[86px] shrink-0 truncate text-[11px] font-medium">{item.name}</span>
            <div className="min-w-0 flex-1 space-y-1">
              {item.windows.map((w) => {
                const pct = clamp(w.pct);
                return (
                  <div key={w.label}>
                    <div className="flex items-baseline justify-between gap-2 text-[9px] leading-none text-obsidian-muted">
                      <span>{w.label}</span>
                      <span className="font-mono text-obsidian-text">{pct.toFixed(pct < 10 ? 1 : 0)}%</span>
                    </div>
                    <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-obsidian-800">
                      <div className="h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: barColor(pct) }} />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}

        {items.length === 0 ? (
          <p className="text-[10px] text-obsidian-muted">{fetchedAt ? 'Chưa có dữ liệu hạn mức.' : 'Đang tải…'}</p>
        ) : null}
      </div>
    </div>
  );
}

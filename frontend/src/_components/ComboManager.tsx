'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react';
import { listRouterModels } from '@/lib/router/model-catalog';

interface ComboDto {
  id: string;
  name: string;
  models: string[];
}

export function ComboManager({ modelIds }: { modelIds: string[] }) {
  const [combos, setCombos] = useState<ComboDto[]>([]);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/combos');
      const d = (await r.json()) as { combos?: ComboDto[] };
      setCombos(d.combos ?? []);
    } catch {
      setCombos([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = useCallback(async () => {
    setError(null);
    if (!name.trim()) {
      setError('Cần tên combo');
      return;
    }
    if (picked.length === 0) {
      setError('Cần chọn ít nhất 1 model');
      return;
    }
    setBusy(true);
    try {
      const r = await fetch('/api/combos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), models: picked }),
      });
      const d = (await r.json()) as { error?: string };
      if (!r.ok) {
        setError(d.error ?? 'Không tạo được combo');
        return;
      }
      setName('');
      setPicked([]);
      await load();
    } catch {
      setError('Không kết nối được server');
    } finally {
      setBusy(false);
    }
  }, [name, picked, load]);

  const remove = useCallback(
    async (id: string) => {
      await fetch(`/api/combos/${id}`, { method: 'DELETE' });
      await load();
    },
    [load],
  );

  const toggleModel = (id: string) => {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  };

  return (
    <div className="glass-thin rounded-xl px-3 py-2">
      <button
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center gap-2 text-left"
      >
        <span className="text-[11px] font-medium text-obsidian-muted">
          Combo (fallback khi model lỗi)
        </span>
        <span className="font-mono text-[10px] text-obsidian-muted">({combos.length})</span>
        {open ? (
          <ChevronUp className="ml-auto h-3.5 w-3.5 text-obsidian-muted" />
        ) : (
          <ChevronDown className="ml-auto h-3.5 w-3.5 text-obsidian-muted" />
        )}
      </button>

      {open ? (
        <div className="mt-2 space-y-2">
          {combos.map((c) => (
            <div key={c.id} className="rounded-lg bg-obsidian-800/50 px-2 py-1.5">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setExpanded((e) => (e === c.id ? null : c.id))}
                  className="flex min-w-0 cursor-pointer items-center gap-1.5 text-left"
                >
                  <span className="font-mono text-xs font-semibold text-accent-violetbright">
                    {c.name}
                  </span>
                  <span className="font-mono text-[10px] text-obsidian-muted">
                    {c.models.length} model
                  </span>
                </button>
                <button
                  onClick={() => void remove(c.id)}
                  title="Xoá combo"
                  aria-label="Xoá combo"
                  className="ml-auto grid h-6 w-6 shrink-0 cursor-pointer place-items-center rounded-md border border-obsidian-border text-obsidian-muted transition-colors hover:border-red-800/60 hover:text-red-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </div>
              {expanded === c.id ? (
                <ol className="mt-1.5 space-y-0.5 pl-1">
                  {c.models.map((m, i) => (
                    <li key={`${m}-${i}`} className="font-mono text-[10px] text-obsidian-muted">
                      <span className="text-obsidian-text">{i + 1}.</span> {m}
                    </li>
                  ))}
                </ol>
              ) : null}
            </div>
          ))}

          <div className="rounded-lg border border-obsidian-border/70 p-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="tên combo (vd: haiku, sonnet)"
              className="w-full rounded-md bg-obsidian-950 px-2 py-1.5 font-mono text-xs text-obsidian-text outline-none focus:border-accent-violet"
            />

            <div className="mt-1.5 flex max-h-28 flex-wrap gap-1 overflow-y-auto">
              {modelIds.map((m) => (
                <button
                  key={m}
                  onClick={() => toggleModel(m)}
                  className={`cursor-pointer rounded-md px-1.5 py-0.5 font-mono text-[10px] transition-colors ${
                    picked.includes(m)
                      ? 'bg-accent-violet/30 text-accent-violetbright'
                      : 'bg-obsidian-800/70 text-obsidian-muted hover:bg-obsidian-700'
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>

            {error ? <p className="mt-1.5 text-[10px] text-red-400">{error}</p> : null}

            <button
              onClick={() => void create()}
              disabled={busy || !name.trim() || picked.length === 0}
              className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-md bg-accent-violet px-2 py-1 text-[11px] font-semibold text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Plus className="h-3 w-3" />
              Tạo combo
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Gauge, Pencil, Plus, Trash2, X } from 'lucide-react';
import { fmtTokens } from '@/lib/format';
import type { UsageLimitStatus } from '@/lib/types-limits';
import { SkeletonBlock } from '@/components/SkeletonBlock';

interface LimitsResp {
  limits: UsageLimitStatus[];
  providers: { provider: string; req: number }[];
  error?: string;
}

/** Preset nhanh — pattern luôn sửa được sau khi chọn */
const PRESETS = [
  { provider: 'Ollama', pattern: 'ollama' },
  { provider: 'Claude Code', pattern: 'claude' },
  { provider: 'Hyper Champ', pattern: 'hyperchamp' },
];

const PERIOD_LABELS: Record<string, string> = { day: 'ngày', week: 'tuần', month: 'tháng' };

interface FormState {
  id: string;
  provider: string;
  pattern: string;
  period: string;
  /** giới hạn nhập theo triệu token */
  millions: string;
}

const emptyForm = (): FormState => ({ id: '', provider: '', pattern: '', period: 'day', millions: '' });

const barColor = (pct: number): string =>
  pct >= 100 ? 'bg-red-500' : pct >= 70 ? 'bg-amber-500' : 'bg-emerald-500';

const barText = (pct: number): string =>
  pct >= 100 ? 'text-red-400' : pct >= 70 ? 'text-accent-amber' : 'text-accent-emerald';

export function UsageLimits({ nonce }: { nonce?: number }) {
  const [data, setData] = useState<LimitsResp | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(emptyForm);

  const load = useCallback(async () => {
    try {
      const r = await fetch('/api/limits');
      const d = (await r.json()) as LimitsResp;
      setData(d);
      setError(d.error ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, nonce]);

  const openAdd = (): void => {
    setForm(emptyForm());
    setFormOpen(true);
  };

  const openEdit = (l: UsageLimitStatus): void => {
    setForm({ id: l.id, provider: l.provider, pattern: l.pattern, period: l.period, millions: String(l.limitTokens / 1_000_000) });
    setFormOpen(true);
  };

  const submit = async (): Promise<void> => {
    const millions = Number(form.millions);
    if (!form.provider.trim() || !form.pattern.trim() || !Number.isFinite(millions) || millions <= 0) {
      setError('Nhập đủ tên provider, pattern và giới hạn > 0');
      return;
    }
    setError(null);
    try {
      const r = await fetch('/api/limits', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: form.id || undefined,
          provider: form.provider.trim(),
          pattern: form.pattern.trim(),
          period: form.period,
          limitTokens: Math.round(millions * 1_000_000),
        }),
      });
      const d = (await r.json()) as LimitsResp;
      if (!r.ok) {
        setError(d.error ?? 'Không lưu được giới hạn');
        return;
      }
      setData(d);
      setFormOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const remove = async (l: UsageLimitStatus): Promise<void> => {
    if (!window.confirm(`Xoá giới hạn "${l.provider}"?`)) return;
    try {
      const r = await fetch(`/api/limits?id=${encodeURIComponent(l.id)}`, { method: 'DELETE' });
      if (r.ok) setData((await r.json()) as LimitsResp);
    } catch {
      /* bỏ qua lỗi xoá */
    }
  };

  const limits = data?.limits ?? [];
  const providers = data?.providers ?? [];

  return (
    <section
      className="bg-obsidian-900/80 rounded-xl border border-obsidian-border p-5"
      data-purpose="usage-limits"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-obsidian-border/80">
        <div className="flex items-center gap-2.5">
          <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
            <Gauge className="w-4 h-4" />
          </span>
          <div>
            <h2 className="text-sm font-bold text-obsidian-text tracking-wide">Limit usage</h2>
            <p className="text-xs text-obsidian-muted">
              Ngân sách token theo provider — đo từ DB sống của máy này
            </p>
          </div>
        </div>
        {!formOpen ? (
          <button
            onClick={openAdd}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-violet-950/60 hover:bg-violet-900 border border-violet-800/40 text-xs text-accent-violetbright transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Thêm giới hạn</span>
          </button>
        ) : null}
      </div>

      {error ? (
        <div className="mt-4 rounded-lg bg-red-950/50 border border-red-900/60 px-3 py-2 text-sm text-red-300">{error}</div>
      ) : null}

      {formOpen ? (
        <div className="mt-4 rounded-lg border border-obsidian-border bg-obsidian-950/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-obsidian-muted mr-1">Preset:</span>
            {PRESETS.map((p) => (
              <button
                key={p.provider}
                onClick={() => setForm((f) => ({ ...f, provider: p.provider, pattern: p.pattern }))}
                className="px-2 py-0.5 rounded bg-obsidian-800 hover:bg-obsidian-700 border border-obsidian-border text-[11px] text-obsidian-text transition-colors"
              >
                {p.provider}
              </button>
            ))}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <label className="block">
              <span className="text-[11px] text-obsidian-muted block mb-1">Provider</span>
              <input
                value={form.provider}
                onChange={(e) => setForm((f) => ({ ...f, provider: e.target.value }))}
                placeholder="vd: Ollama"
                className="w-full bg-obsidian-900 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs text-obsidian-text outline-none"
              />
            </label>
            <label className="block">
              <span className="text-[11px] text-obsidian-muted block mb-1">Pattern (khớp provider/model)</span>
              <input
                value={form.pattern}
                onChange={(e) => setForm((f) => ({ ...f, pattern: e.target.value }))}
                placeholder="vd: ollama, claude, glm…"
                list="limit-pattern-hints"
                className="w-full bg-obsidian-900 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs font-mono text-obsidian-text outline-none"
              />
              <datalist id="limit-pattern-hints">
                {providers.map((p) => (
                  <option key={p.provider} value={p.provider} />
                ))}
              </datalist>
            </label>
            <label className="block">
              <span className="text-[11px] text-obsidian-muted block mb-1">Kỳ đo</span>
              <select
                value={form.period}
                onChange={(e) => setForm((f) => ({ ...f, period: e.target.value }))}
                className="w-full bg-obsidian-900 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs text-obsidian-text outline-none cursor-pointer"
              >
                <option value="day">Theo ngày</option>
                <option value="week">Theo tuần (7 ngày)</option>
                <option value="month">Theo tháng (30 ngày)</option>
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] text-obsidian-muted block mb-1">Giới hạn (triệu token)</span>
              <input
                value={form.millions}
                onChange={(e) => setForm((f) => ({ ...f, millions: e.target.value }))}
                placeholder="vd: 50"
                inputMode="decimal"
                className="w-full bg-obsidian-900 border border-obsidian-border focus:border-accent-violet rounded-lg px-2.5 py-1.5 text-xs font-mono text-obsidian-text outline-none"
              />
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => void submit()}
              className="px-3 py-1.5 rounded-lg bg-accent-violet hover:bg-violet-500 text-white text-xs font-medium transition-colors"
            >
              {form.id ? 'Cập nhật giới hạn' : 'Lưu giới hạn'}
            </button>
            <button
              onClick={() => setFormOpen(false)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-obsidian-border text-xs text-obsidian-muted hover:text-obsidian-text transition-colors"
            >
              <X className="w-3.5 h-3.5" />
              Huỷ
            </button>
            <span className="text-[10px] font-mono text-obsidian-muted">
              token đo = input + output + reasoning + cache đọc
            </span>
          </div>
        </div>
      ) : null}

      {loading ? (
        <SkeletonBlock className="mt-4 h-20 w-full" />
      ) : limits.length === 0 && !formOpen ? (
        <p className="mt-4 py-6 text-center text-sm text-obsidian-muted">
          Chưa có giới hạn nào — thêm để theo dõi ngân sách token theo provider.
        </p>
      ) : (
        <div className="mt-4 space-y-2.5">
          {limits.map((l) => (
            <div
              key={l.id}
              className="flex flex-col lg:flex-row lg:items-center gap-3 bg-obsidian-950/60 border border-obsidian-border rounded-lg px-3.5 py-3"
            >
              <div className="min-w-[180px] shrink-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-obsidian-text">{l.provider}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-obsidian-800 text-obsidian-muted border border-obsidian-border">
                    {PERIOD_LABELS[l.period] ?? l.period}
                  </span>
                </div>
                <div className="text-[10px] font-mono text-obsidian-muted mt-0.5 truncate" title={l.pattern}>
                  khớp “{l.pattern}”
                </div>
              </div>
              <div className="flex-1">
                <div className="h-2.5 rounded-full bg-obsidian-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all ${barColor(l.pct)}`}
                    style={{ width: `${Math.min(100, Math.max(l.pct > 0 ? 2 : 0, l.pct))}%` }}
                  />
                </div>
              </div>
              <div className="text-xs font-mono whitespace-nowrap lg:text-right shrink-0">
                <span className={barText(l.pct)}>{fmtTokens(l.usedTokens)}</span>
                <span className="text-obsidian-muted">
                  {' '}/ {fmtTokens(l.limitTokens)} · {l.pct}%
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => openEdit(l)}
                  title="Sửa giới hạn"
                  className="p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800 transition-colors"
                >
                  <Pencil className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => void remove(l)}
                  title="Xoá giới hạn"
                  className="p-1.5 rounded-lg text-obsidian-muted hover:text-red-400 hover:bg-red-950/40 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

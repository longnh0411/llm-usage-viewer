'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { DatabaseBackup, ExternalLink, X } from 'lucide-react';
import { fmtInt, fmtSourceBytes } from '@/lib/format';

interface Info {
  cliDir: string;
  dbExists: boolean;
  dbSize: number;
  platform: string;
  repo: string | null;
  tokenReady: boolean;
  release: { asset: string; sizeMb: number; updatedAt: string } | null;
  releaseError: string | null;
  running: { id: string; kind: string; status: string; lines: string[] } | null;
}

interface Job {
  id: string;
  kind: string;
  status: 'running' | 'done' | 'error';
  lines: string[];
  error?: string | null;
}

/** Dialog đồng bộ data ZCode qua GitHub Release (export ở máy có ZCode, restore ở máy kia). */
export function DataSyncDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [includeHeavy, setIncludeHeavy] = useState(false);
  const [busy, setBusy] = useState(false);
  const logRef = useRef<HTMLDivElement | null>(null);

  const loadInfo = useCallback(async () => {
    try {
      const r = await fetch('/api/zcode-sync');
      setInfo((await r.json()) as Info);
    } catch {
      /* bỏ qua */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadInfo();
    const iv = setInterval(() => void loadInfo(), 5000);
    return () => clearInterval(iv);
  }, [open, loadInfo]);

  // poll job 1.2s khi đang chạy
  useEffect(() => {
    if (!open || !job || job.status !== 'running') return;
    const iv = setInterval(async () => {
      const r = await fetch(`/api/zcode-sync?id=${encodeURIComponent(job.id)}`);
      if (r.ok) setJob((await r.json()) as Job);
    }, 1200);
    return () => clearInterval(iv);
  }, [open, job]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [job?.lines.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const start = async (action: 'export' | 'restore'): Promise<void> => {
    setBusy(true);
    try {
      const r = await fetch('/api/zcode-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, includeHeavy }),
      });
      const d = (await r.json()) as { ok?: boolean; jobId?: string; error?: string };
      if (d.ok && d.jobId) {
        setJob({ id: d.jobId, kind: action, status: 'running', lines: ['Đang khởi tạo…'] });
      }
    } finally {
      setBusy(false);
    }
  };

  const runningJob = job && job.status === 'running' ? job : null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center">
      <div className="absolute inset-0 bg-obsidian-950/70 cursor-pointer" onClick={onClose} aria-hidden />
      <div className="relative w-[min(92vw,520px)] max-h-[86vh] overflow-y-auto rounded-2xl border border-obsidian-border bg-obsidian-900/95 backdrop-blur-2xl p-5 shadow-[0_24px_70px_-12px_rgba(0,0,0,0.8)] ring-1 ring-white/5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-violet-950/60 border border-violet-800/40 text-accent-violetbright">
              <DatabaseBackup className="w-4 h-4" />
            </span>
            <span className="text-sm font-bold text-obsidian-text">Đồng bộ data ZCode</span>
          </div>
          <button
            onClick={onClose}
            title="Đóng"
            className="p-1.5 rounded-lg text-obsidian-muted hover:text-obsidian-text hover:bg-obsidian-800/70 cursor-pointer transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {!info ? (
          <p className="text-xs text-obsidian-muted">Đang tải thông tin máy…</p>
        ) : (
          <>
            <div className="glass-thin rounded-xl p-3 text-xs space-y-1.5 text-obsidian-muted">
              <p>
                <span className="text-obsidian-text">Máy này:</span> {info.platform}
              </p>
              <p className="truncate" title={info.cliDir}>
                <span className="text-obsidian-text">Data ZCode:</span> {info.cliDir}{' '}
                {info.dbExists ? `· db ${fmtSourceBytes(info.dbSize)}` : '· không có db'}
              </p>
              <p className="truncate">
                <span className="text-obsidian-text">Repo GitHub:</span> {info.repo ?? '—'}{' '}
                {info.tokenReady ? (
                  <span className="text-accent-emerald">· token sẵn sàng</span>
                ) : (
                  <span className="text-red-400">· thiếu token (GITHUB_TOKEN / git credential)</span>
                )}
              </p>
              <p className="truncate">
                <span className="text-obsidian-text">Release mới nhất:</span>{' '}
                {info.release ? (
                  <span>
                    {info.release.asset} · {info.release.sizeMb} MB · {new Date(info.release.updatedAt).toLocaleString('vi-VN')}
                  </span>
                ) : (
                  <span>{info.releaseError ?? 'chưa có'}</span>
                )}
              </p>
            </div>

            <label className="mt-3 flex items-center gap-2 text-xs text-obsidian-muted cursor-pointer">
              <input
                type="checkbox"
                checked={includeHeavy}
                onChange={(e) => setIncludeHeavy(e.target.checked)}
                className="accent-violet-600"
              />
              Gồm cả thư mục nặng (plugins, artifacts, rollout, image-cache, exec — thêm ~500 MB)
            </label>

            <div className="mt-3 grid grid-cols-1 gap-2.5">
              <button
                onClick={() => void start('export')}
                disabled={busy || !info.dbExists || !!runningJob || !info.tokenReady}
                className="w-full px-3 py-2 rounded-xl bg-accent-violet hover:bg-violet-500 disabled:opacity-40 text-white text-xs font-medium cursor-pointer transition-colors text-left px-3.5"
              >
                <span className="block font-semibold">Tạo backup &amp; đẩy lên GitHub Release</span>
                <span className="block text-[10px] opacity-80">
                  {info.dbExists ? 'Snapshot db + data chính → release "zcode-data"' : 'Máy này không có db ZCode'}
                </span>
              </button>
              <button
                onClick={() => void start('restore')}
                disabled={busy || !!runningJob || !info.tokenReady || !info.release}
                className="w-full px-3.5 py-2 rounded-xl glass-thin hover:bg-white/5 disabled:opacity-40 text-xs cursor-pointer transition-colors text-left"
              >
                <span className="block font-semibold text-obsidian-text">Tải release mới nhất &amp; merge vào máy này</span>
                <span className="block text-[10px] text-obsidian-muted">
                  {info.release ? `Tải ${info.release.asset} về ${info.cliDir}` : 'Chưa có release nào để tải'}
                </span>
              </button>
            </div>
            <p className="mt-2 text-[10px] text-obsidian-muted leading-relaxed">
              Restore ghi đè db của máy này (db cũ được giữ thành <code className="font-mono">.bak</code>). Nếu máy có ZCode Desktop đang
              chạy — đóng app trước khi restore.
            </p>

            {job ? (
              <div
                ref={logRef}
                className="mt-3 h-44 overflow-y-auto rounded-lg bg-obsidian-950 border border-obsidian-border p-2 font-mono text-[10px] leading-relaxed text-obsidian-text whitespace-pre-wrap"
              >
                {job.lines.map((l, i) => (
                  <div key={i}>{l}</div>
                ))}
                {job.status === 'done' ? <div className="text-accent-emerald">✓ Xong.</div> : null}
                {job.error ? <div className="text-red-400">✖ {job.error}</div> : null}
              </div>
            ) : null}

            {info.running && !job ? (
              <p className="mt-2 text-[10px] font-mono text-amber-400">Đang có job khác chạy: {info.running.kind}…</p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

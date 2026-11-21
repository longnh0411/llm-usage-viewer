'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { KeyRound, LogIn } from 'lucide-react';

function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get('next') || '/';

  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // đã đăng nhập rồi → vào thẳng dashboard
    void (async () => {
      try {
        const r = await fetch('/api/auth/status');
        const d = (await r.json()) as { authenticated?: boolean };
        if (d.authenticated) router.replace(next);
      } catch {
        // bỏ qua
      }
    })();
  }, [next, router]);

  const submit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try {
        const r = await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        const d = (await r.json()) as { error?: string };
        if (!r.ok) {
          setError(d.error ?? 'Đăng nhập thất bại');
          return;
        }
        router.replace(next);
        router.refresh();
      } catch {
        setError('Không kết nối được server');
      } finally {
        setBusy(false);
      }
    },
    [password, next, router],
  );

  return (
    <form onSubmit={submit} className="glass-strong w-[min(92vw,380px)] rounded-2xl p-6">
      <div className="mb-5 flex items-center gap-3">
        <span className="grid h-10 w-10 place-items-center rounded-xl bg-violet-950/60 text-accent-violetbright">
          <KeyRound className="h-5 w-5" />
        </span>
        <div>
          <h1 className="text-base font-bold text-obsidian-text">Đăng nhập</h1>
          <p className="text-xs text-obsidian-muted">LLM Usage Viewer</p>
        </div>
      </div>

      <label htmlFor="pw" className="mb-1.5 block text-xs font-medium text-obsidian-muted">
        Mật khẩu
      </label>
      <input
        id="pw"
        type="password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        autoFocus
        autoComplete="current-password"
        placeholder="Nhập mật khẩu"
        className="w-full rounded-lg border border-obsidian-border bg-obsidian-950 px-3 py-2 text-sm text-obsidian-text outline-none focus:border-accent-violet"
      />

      {error ? <p className="mt-2 text-xs text-red-400">{error}</p> : null}

      <button
        type="submit"
        disabled={busy || password.length === 0}
        className="mt-4 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-lg bg-accent-violet px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <LogIn className="h-4 w-4" />
        {busy ? 'Đang kiểm tra…' : 'Đăng nhập'}
      </button>

      <p className="mt-4 text-center text-[11px] text-obsidian-muted">
        Mật khẩu mặc định <code className="font-mono text-obsidian-text">123456</code> — đổi trong
        <code className="ml-1 font-mono">data/auth.json</code>
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <main className="aurora-bg flex min-h-screen items-center justify-center p-4">
      <Suspense
        fallback={
          <div className="glass-strong w-[min(92vw,380px)] rounded-2xl p-6 text-center text-sm text-obsidian-muted">
            Đang tải…
          </div>
        }
      >
        <LoginForm />
      </Suspense>
    </main>
  );
}

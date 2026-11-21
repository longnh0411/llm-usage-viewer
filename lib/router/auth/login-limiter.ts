/**
 * Chống brute-force login — port từ 9Router (src/lib/auth/loginLimiter.js).
 *
 * In-memory, reset khi restart. 5 lần sai → khóa dần: 30s → 2m → 10m → 30m.
 * Vì server chỉ lắng nghe 127.0.0.1 nên bucket theo "unknown" là đủ.
 */
const MAX_FAILS_BEFORE_LOCK = 5;
const LOCK_STEPS_MS = [30_000, 120_000, 600_000, 1_800_000];
const FAIL_WINDOW_MS = 60 * 60 * 1000;

interface Entry {
  fails: number;
  lockUntil: number;
  lockLevel: number;
  lastFailAt: number;
}

const attempts = new Map<string, Entry>();

function getEntry(ip: string): Entry | null {
  const e = attempts.get(ip);
  if (!e) return null;
  const now = Date.now();
  if (e.lastFailAt && now - e.lastFailAt > FAIL_WINDOW_MS && (!e.lockUntil || now >= e.lockUntil)) {
    attempts.delete(ip);
    return null;
  }
  return e;
}

export function checkLock(ip: string): { locked: boolean; retryAfter: number } {
  const e = getEntry(ip);
  if (!e || !e.lockUntil) return { locked: false, retryAfter: 0 };
  const remaining = e.lockUntil - Date.now();
  if (remaining <= 0) return { locked: false, retryAfter: 0 };
  return { locked: true, retryAfter: Math.ceil(remaining / 1000) };
}

export function recordFail(ip: string): { remainingBeforeLock: number } {
  const now = Date.now();
  const e = getEntry(ip) ?? { fails: 0, lockUntil: 0, lockLevel: 0, lastFailAt: 0 };
  e.fails += 1;
  e.lastFailAt = now;
  if (e.fails >= MAX_FAILS_BEFORE_LOCK) {
    const step = LOCK_STEPS_MS[Math.min(e.lockLevel, LOCK_STEPS_MS.length - 1)];
    e.lockUntil = now + step;
    e.lockLevel += 1;
    e.fails = 0;
  }
  attempts.set(ip, e);
  return { remainingBeforeLock: Math.max(0, MAX_FAILS_BEFORE_LOCK - e.fails) };
}

export function recordSuccess(ip: string): void {
  attempts.delete(ip);
}

/**
 * IP client. Không tin header tùy ý (spoof được) nên khi không có proxy
 * đáng tin thì dùng 1 bucket chung.
 */
export function getClientIp(request: Request): string {
  if (process.env.TRUST_PROXY === 'true') {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) return xff.split(',')[0].trim();
  }
  return 'unknown';
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { DB_FILENAME, bridgeDir, dbDir, ensureDir, machineLabel, openReadonly } from './db';

export const DEFAULT_SNAPSHOT_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Các bảng cần cho thống kê token (session/tool/agent).
 * KHÔNG gồm message/part (nội dung chat) — là phần nặng nhất (~107MB),
 * vì user chỉ cần thống kê → snapshot nhỏ gọn để Syncthing đồng bộ nhanh.
 */
const KEEP_TABLES = ['session', 'model_usage', 'turn_usage', 'tool_usage'];

let lastRun = Date.now();

/** Log bất cứ cơ chế console nào của runtime cũng không nuốt được. */
function slog(msg: string): void {
  process.stdout.write(`${msg}\n`);
}

export function snapshotFileFor(label: string): string {
  return path.join(bridgeDir(), `${label}.snapshot.sqlite`);
}

/**
 * Tạo snapshot rút gọn: 1 file sqlite thuần (journal DELETE) chỉ chứa KEEP_TABLES.
 * Serialize bằng file-lock (mkdir) vì Next có thể chạy nhiều worker process;
 * file dựng tạm nằm ở local fs container (backup/copy nhanh, tránh fsync-storm
 * trên bind mount Docker Desktop) rồi cp 1 lần liền nét sang bridge.
 */
export async function takeSnapshot(force = false): Promise<{ ok: boolean; file?: string; skipped?: boolean; error?: string }> {
  const live = path.join(dbDir(), DB_FILENAME);
  if (!fs.existsSync(live)) {
    return { ok: false, error: 'Máy này không có DB ZCode (db.sqlite không tồn tại)' };
  }

  const minGap = Number(process.env.SNAPSHOT_INTERVAL_MS ?? DEFAULT_SNAPSHOT_INTERVAL_MS);
  if (!force && !process.env.SNAPSHOT_FORCE && Date.now() - lastRun < minGap) {
    return { ok: true, skipped: true, file: snapshotFileFor(machineLabel()) };
  }

  const dest = snapshotFileFor(machineLabel());
  const lock = `${dest}.lock`;
  ensureDir(bridgeDir());

  // ── bắt lock (mkdir nguyên tử, lock quá 15' coi là rác của run chết) ──
  let ownLock = false;
  try {
    fs.mkdirSync(lock);
    ownLock = true;
  } catch {
    try {
      const staleMs = Date.now() - fs.statSync(lock).mtimeMs;
      if (staleMs > 15 * 60 * 1000) {
        slog(`[snapshot] lock cũ ${staleMs}ms → lấy lại`);
        fs.rmdirSync(lock);
        fs.mkdirSync(lock);
        ownLock = true;
      }
    } catch {
      // vừa rmdir vừa mkdir đuổi nhau với process khác — coi như bị chiếm
    }
  }
  if (!ownLock) {
    return { ok: true, skipped: true, file: dest };
  }

  // đường dọn dẹp nếu lỗi ở bất kỳ bước nào (lock đã giữ, tự dọn rác của mình)
  const tmpLocal = path.join(os.tmpdir(), `zuv-snap-${machineLabel()}-${process.pid ?? 0}.sqlite`);
  const tmpBridge = `${dest}.pid${process.pid ?? 0}.tmp`;

  try {
    const t0 = Date.now();
    const src = openReadonly(live);
    const out = new Database(tmpLocal);
    try {
      // phiên không có model_usage/tool_usage nào = session rỗng — không copy
      // (user không cần các phiện tự tạo lập 0/0 trong file đồng bộ)
      const keepSessionIds = new Set(
        (
          src
            .prepare(
              `SELECT session_id AS sid FROM model_usage
               UNION SELECT session_id FROM tool_usage`,
            )
            .all() as { sid: string }[]
        ).map((r) => r.sid),
      );

      for (const table of KEEP_TABLES) {
        const stmt = src.prepare(`SELECT * FROM ${table}`);
        const cols = stmt.columns().map((c) => c.name);
        // khai báo cột không có type → affinity BLOB (không convert) — giá trị giữ nguyên dạng
        out.exec(`CREATE TABLE "${table}" (${cols.map((c) => `"${c}"`).join(', ')})`);
        const placeholders = cols.map(() => '?').join(', ');
        const list = cols.map((c) => `"${c}"`).join(', ');
        const ins = out.prepare(`INSERT INTO "${table}" (${list}) VALUES (${placeholders})`);
        const tx = out.transaction(() => {
          for (const row of stmt.iterate()) {
            const r = row as Record<string, unknown>;
            if (table === 'session' && !keepSessionIds.has(r.id as string)) continue;
            ins.run(cols.map((c) => r[c]));
          }
        });
        tx();
      }
    } finally {
      src.close();
      out.close();
    }

    for (const suffix of ['-wal', '-shm', '-journal']) {
      try { fs.rmSync(tmpLocal + suffix, { force: true }); } catch { /* không có thì thôi */ }
    }
    fs.cpSync(tmpLocal, tmpBridge);
    fs.rmSync(tmpLocal, { force: true });
    fs.renameSync(tmpBridge, dest);
    lastRun = Date.now();
    const mb = (fs.statSync(dest).size / 1_048_576).toFixed(1);
    slog(`[snapshot] OK ${machineLabel()} tổng=${Date.now() - t0}ms ${mb}MB → ${dest}`);
    return { ok: true, file: dest };
  } catch (e) {
    for (const f of [tmpLocal, tmpBridge]) {
      try { fs.rmSync(f, { force: true }); } catch { /* chưa có */ }
    }
    slog(`[snapshot] FAIL: ${e instanceof Error ? e.message : String(e)}`);
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    try { fs.rmdirSync(lock); } catch { /* lock đã bị dọn */ }
  }
}

/** Fire-and-forget kèm throttle — dùng cho API route không muốn block. */
export function snapshotSoon(): void {
  void takeSnapshot().catch(() => {});
}

/** Lần đầu khi app boot: chạy ngay, không bị throttle. */
export async function snapshotAtBoot(): Promise<void> {
  try {
    await takeSnapshot(true);
  } catch {
    // snapshot là tính năng phụ — không phá app nếu lỗi
  }
}

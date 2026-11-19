/**
 * Đồng bộ data ZCode giữa 2 máy qua GitHub Release (giống backup MongoDB):
 *   - EXPORT (máy có ZCode): snapshot db.sqlite (VACUUM INTO — an toàn khi ZCode đang chạy)
 *     + config/memories/agents (+ tuỳ chọn plugins/artifacts/rollout/image-cache/exec)
 *     → tar.gz → upload lên release tag cuộn `zcode-data`.
 *   - RESTORE (máy kia): tải asset mới nhất của tag `zcode-data` → extract đè vào ~/.zcode/cli
 *     (merge: không xoá file lạ; db cũ được đổi tên thành .bak trước khi ghi đè; xoá -wal/-shm cũ).
 * Key GitHub: env GITHUB_TOKEN hoặc PAT trong git credential store (git credential fill).
 * Repo: env ZCODE_BACKUP_REPO hoặc parse `git remote get-url origin`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { Database } from 'bun:sqlite';
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { closeSource } from './sources.ts';

export const BACKUP_TAG = 'zcode-data';
const HEAVY_DIRS = ['plugins', 'artifacts', 'rollout', 'image-cache', 'exec'];
const LIGHT_DIRS = ['memories', 'agents'];

export interface SyncJob {
  id: string;
  kind: 'export' | 'restore';
  status: 'running' | 'done' | 'error';
  lines: string[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

const jobs = new Map<string, SyncJob>();

export function getJob(id: string): SyncJob | undefined {
  return jobs.get(id);
}

export function activeJob(): SyncJob | undefined {
  for (const j of jobs.values()) if (j.status === 'running') return j;
  return undefined;
}

function newJob(kind: 'export' | 'restore'): SyncJob {
  const job: SyncJob = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    kind,
    status: 'running',
    lines: [],
    startedAt: Date.now(),
  };
  jobs.set(job.id, job);
  return job;
}

function log(job: SyncJob, line: string): void {
  job.lines.push(`[${new Date().toLocaleTimeString('vi-VN')}] ${line}`);
}

export function cliDir(): string {
  return process.env.ZCODE_CLI_DIR ?? path.join(os.homedir(), '.zcode', 'cli');
}

export function dataInfo(): {
  cliDir: string;
  dbExists: boolean;
  dbSize: number;
  platform: string;
} {
  const dir = cliDir();
  const db = path.join(dir, 'db', 'db.sqlite');
  return {
    cliDir: dir,
    dbExists: existsSync(db),
    dbSize: existsSync(db) ? statSync(db).size : 0,
    platform: `${os.platform()}/${os.arch()}`,
  };
}

/* ---------- GitHub ---------- */

export function githubInfo(): { repo: string | null; tokenReady: boolean; tokenSource: string | null } {
  const repo = resolveRepo();
  return { repo, tokenReady: !!resolveToken(false), tokenSource: process.env.GITHUB_TOKEN ? 'env' : 'git-credential' };
}

export function resolveRepo(): string | null {
  if (process.env.ZCODE_BACKUP_REPO) return process.env.ZCODE_BACKUP_REPO;
  try {
    const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
    const url = r.stdout.trim();
    const m = url.match(/github\.com[:/](.+?)(?:\.git)?$/);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export function resolveToken(quiet = true): string | null {
  if (process.env.GITHUB_TOKEN?.trim()) return process.env.GITHUB_TOKEN.trim();
  try {
    const r = spawnSync('git', ['credential', 'fill'], {
      input: 'protocol=https\nhost=github.com\n\n',
      encoding: 'utf8',
    });
    const m = r.stdout.match(/^password=(.+)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return quiet ? null : (() => { throw new Error('Không lấy được GitHub token (cần GITHUB_TOKEN hoặc git credential)'); })();
  }
}

function ghHeaders(token: string, json = false): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'llm-usage-viewer',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

/* ---------- job runner ---------- */

async function runCmd(cmd: string, args: string[], job: SyncJob): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(cmd, args);
    child.stderr.on('data', (d: Buffer) => {
      for (const line of d.toString().split('\n')) if (line.trim()) log(job, line.trim().slice(0, 200));
    });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} thoát mã ${code}`))));
  });
}

async function runJob(job: SyncJob, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    job.status = 'done';
    log(job, '✓ Hoàn tất.');
  } catch (e) {
    job.status = 'error';
    job.error = e instanceof Error ? e.message : String(e);
    log(job, `✖ LỖI: ${job.error}`);
  } finally {
    job.finishedAt = Date.now();
  }
}

/* ---------- EXPORT ---------- */

function copyDir(src: string, dest: string): void {
  if (!existsSync(src)) return;
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) {
      const { copyFileSync } = require('node:fs') as typeof import('node:fs');
      copyFileSync(s, d);
    }
  }
}

export function startExportJob(includeHeavy: boolean): { ok: boolean; jobId?: string; error?: string } {
  if (activeJob()) return { ok: false, error: 'Đã có job đang chạy' };
  const job = newJob('export');
  void runJob(job, async () => {
    const src = cliDir();
    const db = path.join(src, 'db', 'db.sqlite');
    if (!existsSync(db)) throw new Error(`Máy này không có db ZCode: ${db}`);
    log(job, `Nguồn: ${db} (${(statSync(db).size / 1e6).toFixed(0)} MB)`);

    const staging = path.join(os.tmpdir(), `zcode-backup-${job.id}`);
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(path.join(staging, 'cli', 'db'), { recursive: true });

    log(job, 'Chụp snapshot db bằng VACUUM INTO (an toàn khi ZCode đang chạy)…');
    const conn = new Database(db, { readonly: true });
    // bun:sqlite không có backup() của better-sqlite3 — VACUUM INTO tạo bản sao
    // nhất quán (đọc được cả phần WAL chưa checkpoint) và không ghi vào db nguồn.
    conn.run(`VACUUM INTO '${path.join(staging, 'cli', 'db', 'db.sqlite').replace(/'/g, "''")}'`);
    conn.close();
    log(job, `Snapshot: ${(statSync(path.join(staging, 'cli', 'db', 'db.sqlite')).size / 1e6).toFixed(0)} MB`);

    if (existsSync(path.join(src, 'config.json'))) {
      const { copyFileSync } = await import('node:fs');
      copyFileSync(path.join(src, 'config.json'), path.join(staging, 'cli', 'config.json'));
    }
    for (const d of LIGHT_DIRS) {
      log(job, `Copy ${d}/…`);
      copyDir(path.join(src, d), path.join(staging, 'cli', d));
    }
    if (includeHeavy) {
      for (const d of HEAVY_DIRS) {
        log(job, `Copy ${d}/ (nặng)…`);
        copyDir(path.join(src, d), path.join(staging, 'cli', d));
      }
    }

    writeFileSync(
      path.join(staging, 'cli', 'manifest.json'),
      JSON.stringify({ createdAt: new Date().toISOString(), machine: os.hostname(), platform: os.platform(), arch: os.arch(), includeHeavy }, null, 2),
    );

    const outDir = path.join(process.cwd(), 'data', 'backup');
    mkdirSync(outDir, { recursive: true });
    const machine = os.hostname().replace(/[^a-zA-Z0-9-]+/g, '-');
    const outFile = path.join(outDir, `zcode-data-${machine}-${new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)}.tar.gz`);
    log(job, 'Nén tar.gz…');
    await runCmd('tar', ['-czf', outFile, '-C', staging, 'cli'], job);
    const size = statSync(outFile).size;
    rmSync(staging, { recursive: true, force: true });
    log(job, `Bản nén: ${outFile} (${(size / 1e6).toFixed(1)} MB)`);

    const repo = resolveRepo();
    const token = resolveToken();
    if (!repo || !token) throw new Error('Thiếu GitHub repo/token (cần GITHUB_TOKEN hoặc git credential)');
    log(job, `Repo: ${repo} — tag ${BACKUP_TAG}`);

    const headers = ghHeaders(token, true);
    let release: { id: number; assets?: { id: number; name: string }[] };
    const found = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${BACKUP_TAG}`, { headers });
    if (found.status === 404) {
      log(job, 'Tạo release mới…');
      const cr = await fetch(`https://api.github.com/repos/${repo}/releases`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ tag_name: BACKUP_TAG, name: 'ZCode data backup', target_commitish: 'main', body: 'Backup data ZCode — tạo tự động bởi LLM Usage Viewer' }),
      });
      if (!cr.ok) throw new Error(`Tạo release thất bại: HTTP ${cr.status} ${await cr.text().then((t) => t.slice(0, 200))}`);
      release = (await cr.json()) as { id: number };
    } else if (!found.ok) {
      throw new Error(`GitHub HTTP ${found.status}`);
    } else {
      release = (await found.json()) as { id: number; assets?: { id: number; name: string }[] };
    }

    const assetName = path.basename(outFile);
    for (const a of release.assets ?? []) {
      if (a.name === assetName || a.name.startsWith('zcode-data-')) {
        log(job, `Xoá asset cũ: ${a.name}`);
        await fetch(`https://api.github.com/repos/${repo}/releases/assets/${a.id}`, { method: 'DELETE', headers: ghHeaders(token) });
      }
    }

    log(job, `Đẩy asset lên GitHub (${(size / 1e6).toFixed(1)} MB)…`);
    const up = await fetch(`https://uploads.github.com/repos/${repo}/releases/${release.id}/assets?name=${encodeURIComponent(assetName)}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-gzip', 'Content-Length': String(size) },
      body: Readable.toWeb(createReadStream(outFile)) as unknown as BodyInit,
      // @ts-expect-error duplex cần cho stream body
      duplex: 'half',
    });
    if (!up.ok) throw new Error(`Upload thất bại: HTTP ${up.status} ${await up.text().then((t) => t.slice(0, 200))}`);
    log(job, `✓ Đã đẩy lên release ${BACKUP_TAG}: ${assetName}`);
    log(job, `Bản nén giữ tại máy: ${outFile}`);
  });
  return { ok: true, jobId: job.id };
}

/* ---------- RESTORE ---------- */

export function startRestoreJob(): { ok: boolean; jobId?: string; error?: string } {
  if (activeJob()) return { ok: false, error: 'Đã có job đang chạy' };
  const job = newJob('restore');
  void runJob(job, async () => {
    const repo = resolveRepo();
    const token = resolveToken();
    if (!repo || !token) throw new Error('Thiếu GitHub repo/token');

    const res = await fetch(`https://api.github.com/repos/${repo}/releases/tags/${BACKUP_TAG}`, { headers: ghHeaders(token, true) });
    if (!res.ok) throw new Error(`Không thấy release ${BACKUP_TAG}: HTTP ${res.status}`);
    const release = (await res.json()) as { assets?: { id: number; name: string; size: number; updated_at: string }[] };
    const assets = (release.assets ?? []).filter((a) => a.name.endsWith('.tar.gz')).sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    if (assets.length === 0) throw new Error('Release không có asset .tar.gz nào');
    const asset = assets[0];
    log(job, `Tải ${asset.name} (${(asset.size / 1e6).toFixed(1)} MB)…`);

    const tmp = path.join(os.tmpdir(), `zcode-restore-${job.id}.tar.gz`);
    const dl = await fetch(`https://api.github.com/repos/${repo}/releases/assets/${asset.id}`, {
      headers: { ...ghHeaders(token), Accept: 'application/octet-stream' },
    });
    if (!dl.ok || !dl.body) throw new Error(`Tải asset thất bại: HTTP ${dl.status}`);
    await pipeline(
      Readable.fromWeb(dl.body as unknown as import('node:stream/web').ReadableStream),
      (await import('node:fs')).createWriteStream(tmp),
    );
    log(job, `Đã tải: ${(statSync(tmp).size / 1e6).toFixed(1)} MB`);

    // archive chứa 'cli/…' → giải nén vào THƯ MỤC CHA của cli (merge đè lên ~/.zcode/cli)
    const cli = cliDir();
    const home = path.dirname(cli);
    const dbDir = path.join(cli, 'db');
    mkdirSync(dbDir, { recursive: true });
    const dbPath = path.join(dbDir, 'db.sqlite');
    if (existsSync(dbPath)) {
      const bak = `${dbPath}.bak-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}`;
      for (const stale of readdirSync(dbDir).filter((f) => f.startsWith('db.sqlite.bak-'))) {
        rmSync(path.join(dbDir, stale), { force: true });
      }
      (await import('node:fs')).renameSync(dbPath, bak);
      log(job, `Đã giữ db cũ thành ${path.basename(bak)}`);
    }

    log(job, `Giải nén vào ${home} (merge — giữ file lạ)…`);
    await runCmd('tar', ['-xzf', tmp, '-C', home], job);
    for (const suffix of ['-wal', '-shm']) rmSync(path.join(dbDir, `db.sqlite${suffix}`), { force: true });

    const check = new Database(path.join(dbDir, 'db.sqlite'), { readonly: true });
    const n = (check.prepare('SELECT COUNT(*) AS c FROM session').get() as { c: number }).c;
    check.close();
    rmSync(tmp, { force: true });
    closeSource('live');
    log(job, `✓ Merge xong — db có ${n} phiên. (Nếu máy có ZCode Desktop: mở lại app để nạp data mới.)`);
  });
  return { ok: true, jobId: job.id };
}

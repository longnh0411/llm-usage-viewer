/**
 * Hạn mức model FREE của OpenCode — KHÔNG có API công khai trả số còn lại.
 *
 * Thực tế (đã kiểm tra 2026-11): quota free tính theo IP, reset theo ngày UTC,
 * hạn mức thật nằm trong secret ZEN_LIMITS của server (`Subscription.getFreeLimits()`)
 * và `/zen/go/v1/usage` chỉ mở cho tài khoản Go (user thường 403).
 *
 * Vì vậy panel này là ƯỚC TÍNH: đếm message assistant của các model free trong
 * `~/.local/share/opencode/opencode.db` theo ngày UTC, so với cap cấu hình được
 * (`OPENCODE_FREE_DAILY_LIMIT`, mặc định 200/ngày/model).
 *
 * Model free lấy từ `~/.cache/opencode/models.json` (provider `opencode`,
 * cost input & output = 0) + mọi modelID `*-free` từng thấy trong DB.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { opencodeDbPath } from './opencode';
import type { OpencodeFreeModelQuota, OpencodeFreeQuotaSnapshot } from './types-opencode-quota';

const DAY_MS = 86_400_000;
const DEFAULT_DAILY_LIMIT = 200;
const CACHE_TTL_MS = 30_000;

interface Cache {
  snapshot: OpencodeFreeQuotaSnapshot | null;
  nextFetchAt: number;
}

let cache: Cache = { snapshot: null, nextFetchAt: 0 };
let inflight: Promise<OpencodeFreeQuotaSnapshot> | null = null;

function modelsJsonPath(): string {
  return process.env.OPENCODE_MODELS_PATH ?? path.join(os.homedir(), '.cache', 'opencode', 'models.json');
}

function dailyLimit(): number {
  const raw = Number(process.env.OPENCODE_FREE_DAILY_LIMIT);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : DEFAULT_DAILY_LIMIT;
}

/** modelID → tên hiển thị; chỉ gồm model free của provider opencode. */
function loadFreeModels(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const catalog = JSON.parse(fs.readFileSync(modelsJsonPath(), 'utf8')) as {
      opencode?: { models?: Record<string, { name?: string; cost?: { input?: number; output?: number } }> };
    };
    const models = catalog.opencode?.models ?? {};
    for (const [id, m] of Object.entries(models)) {
      const cost = m?.cost;
      if (cost && cost.input === 0 && cost.output === 0) {
        out.set(id, m.name ?? id);
      }
    }
  } catch {
    // thiếu/hỏng models.json → chỉ dựa vào suffix -free từ DB
  }
  return out;
}

interface UsageRow {
  model: string | null;
  provider: string | null;
  requests: number;
  input: number | null;
  output: number | null;
}

function readTodayUsage(startMs: number, endMs: number): UsageRow[] {
  const db = new Database(opencodeDbPath(), { readonly: true, fileMustExist: true });
  try {
    return db
      .prepare(
        `SELECT json_extract(data, '$.modelID') AS model,
                json_extract(data, '$.providerID') AS provider,
                COUNT(*) AS requests,
                SUM(COALESCE(json_extract(data, '$.tokens.input'), 0)) AS input,
                SUM(COALESCE(json_extract(data, '$.tokens.output'), 0)) AS output
           FROM message
          WHERE json_extract(data, '$.role') = 'assistant'
            AND time_created >= ? AND time_created < ?
            AND json_extract(data, '$.modelID') IS NOT NULL
          GROUP BY model, provider`,
      )
      .all(startMs, endMs) as UsageRow[];
  } finally {
    db.close();
  }
}

const isFreeId = (id: string, provider: string | null): boolean =>
  id.endsWith('-free') && (provider === null || provider === 'opencode');

function buildSnapshot(): OpencodeFreeQuotaSnapshot {
  const file = opencodeDbPath();
  if (!fs.existsSync(file)) {
    return { configured: false, error: `Không thấy DB OpenCode tại ${file}` };
  }

  const now = new Date();
  const startMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const endMs = startMs + DAY_MS;
  const limit = dailyLimit();

  const free = loadFreeModels();
  const rows = readTodayUsage(startMs, endMs);

  const used = new Map<string, UsageRow>();
  for (const row of rows) {
    if (!row.model) continue;
    if (free.has(row.model)) {
      used.set(row.model, row);
      continue;
    }
    if (isFreeId(row.model, row.provider)) {
      used.set(row.model, row);
    }
  }

  const models: OpencodeFreeModelQuota[] = [...used.values()]
    .map((row) => {
      const id = row.model as string;
      const requests = Number(row.requests) || 0;
      return {
        id,
        name: free.get(id) ?? id,
        requests,
        inputTokens: Number(row.input) || 0,
        outputTokens: Number(row.output) || 0,
        dailyLimit: limit,
        pctUsed: (requests / limit) * 100,
      };
    })
    .sort((a, b) => b.requests - a.requests);

  const totalRequests = models.reduce((sum, m) => sum + m.requests, 0);

  return {
    configured: true,
    date: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-${String(now.getUTCDate()).padStart(2, '0')}`,
    resetsAtMs: endMs,
    dailyLimit: limit,
    models,
    totalRequests,
    freeModelCount: free.size,
    fetchedAt: Date.now(),
  };
}

export function getOpencodeFreeQuotaSnapshot(): Promise<OpencodeFreeQuotaSnapshot> {
  const now = Date.now();
  if (cache.snapshot && now < cache.nextFetchAt) return Promise.resolve(cache.snapshot);
  if (inflight) return inflight;

  inflight = Promise.resolve()
    .then(buildSnapshot)
    .then((snapshot) => {
      cache = { snapshot, nextFetchAt: Date.now() + CACHE_TTL_MS };
      return snapshot;
    })
    .catch((e: unknown) => {
      const message = e instanceof Error ? e.message : String(e);
      return { configured: true, error: message } satisfies OpencodeFreeQuotaSnapshot;
    })
    .finally(() => {
      inflight = null;
    });

  return inflight;
}

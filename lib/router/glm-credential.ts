/**
 * Credential của GLM (Z.ai coding plan).
 *
 * GLM trong 9Router dùng OAuth (`cli_poll`) → access token là chuỗi opaque,
 * không có hạn rõ ràng trong DB và được 9Router tự làm mới.
 *
 * Ở bản rút gọn, app đọc token theo thứ tự:
 *   1. `data/provider-keys.json` (nhập tay trong UI "Cấu hình API key")
 *   2. fallback: connection `glm` trong DB của 9Router
 *      (%APPDATA%/9router/db/data.sqlite) — để token đã đăng nhập ở 9Router
 *      dùng được ngay mà không phải copy tay.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { getProviderKey } from '../provider-keys';

function nineRouterDbPath(): string {
  if (process.env.NINEROUTER_DB_PATH) return process.env.NINEROUTER_DB_PATH;
  if (process.platform === 'win32') {
    const appdata = process.env.APPDATA;
    if (appdata) return path.join(appdata, '9router', 'db', 'data.sqlite');
  }
  return path.join(os.homedir(), '.9router', 'db', 'data.sqlite');
}

/** Đọc access token của connection `glm` trong DB 9Router (readonly). */
function tokenFromNineRouterDb(): string | undefined {
  const file = nineRouterDbPath();
  if (!fs.existsSync(file)) return undefined;

  let db: Database | null = null;
  try {
    db = new Database(file, { readonly: true });
    const row = db
      .prepare("SELECT data FROM providerConnections WHERE provider = 'glm' LIMIT 1")
      .get() as { data?: string } | undefined;
    if (!row?.data) return undefined;
    const parsed = JSON.parse(row.data) as { accessToken?: string };
    const token = parsed.accessToken?.trim();
    return token || undefined;
  } catch {
    return undefined;
  } finally {
    db?.close();
  }
}

/**
 * Token GLM dùng cho router.
 * Ưu tiên key nhập tay trong app, fallback sang DB 9Router.
 */
export function getGlmToken(): string | undefined {
  const fromFile = getProviderKey('glm');
  if (fromFile) return fromFile;
  return tokenFromNineRouterDb();
}

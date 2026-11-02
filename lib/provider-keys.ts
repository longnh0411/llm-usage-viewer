import fs from 'node:fs';
import path from 'node:path';

export type ProviderKeyName = 'ollama' | 'charm' | 'zcode' | 'commandcode';

/** Key lưu trong file (data/ đã gitignore) — ưu tiên hơn env, không bao giờ trả về qua API. */
const KEYS_FILE = path.join(process.cwd(), 'data', 'provider-keys.json');

const ENV_KEYS: Record<ProviderKeyName, string | undefined> = {
  ollama: process.env.OLLAMA_API_KEY,
  charm: process.env.CHARM_API_KEY,
  zcode: process.env.ZCODE_API_KEY,
  commandcode: process.env.COMMAND_CODE_API_KEY,
};

/** Đọc file, chấp nhận cả 2 cách đặt tên: provider id ('ollama') hoặc tên env ('OLLAMA_API_KEY'). */
function readAll(): Partial<Record<ProviderKeyName, string>> {
  try {
    const raw = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) as Record<string, string>;
    if (!raw || typeof raw !== 'object') return {};
    const out: Partial<Record<ProviderKeyName, string>> = {};
    for (const name of ['ollama', 'charm', 'zcode', 'commandcode'] as ProviderKeyName[]) {
      const v = raw[name] ?? raw[name.toUpperCase() + '_API_KEY'];
      if (typeof v === 'string' && v.trim()) out[name] = v.trim();
    }
    return out;
  } catch {
    return {};
  }
}

function writeAll(data: Partial<Record<ProviderKeyName, string>>): void {
  fs.mkdirSync(path.dirname(KEYS_FILE), { recursive: true });
  fs.writeFileSync(KEYS_FILE, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 });
}

/** Key đang dùng cho provider: file trước, env sau. */
export function getProviderKey(name: ProviderKeyName): string | undefined {
  const fromFile = readAll()[name];
  if (typeof fromFile === 'string' && fromFile.trim()) return fromFile.trim();
  const fromEnv = ENV_KEYS[name];
  return fromEnv && fromEnv.trim() ? fromEnv.trim() : undefined;
}

/** Lưu key (chuỗi rỗng = xoá key trong file). */
export function saveProviderKey(name: ProviderKeyName, key: string): void {
  const data = readAll();
  const value = key.trim();
  if (value) data[name] = value;
  else delete data[name];
  writeAll(data);
}

/** Trạng thái hiển thị — KHÔNG bao giờ trả về giá trị key. */
export function providerKeyStatus(name: ProviderKeyName): {
  configured: boolean;
  source: 'file' | 'env' | null;
} {
  const fromFile = readAll()[name];
  if (typeof fromFile === 'string' && fromFile.trim()) return { configured: true, source: 'file' };
  const fromEnv = ENV_KEYS[name];
  if (fromEnv && fromEnv.trim()) return { configured: true, source: 'env' };
  return { configured: false, source: null };
}

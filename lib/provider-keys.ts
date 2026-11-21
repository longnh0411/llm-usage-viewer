import fs from 'node:fs';
import path from 'node:path';

export type ProviderKeyName = 'ollama' | 'zcode' | 'commandcode' | 'glm';

/** Key lưu trong file (data/ đã gitignore) — nguồn DUY NHẤT, không đọc từ .env. */
const KEYS_FILE = path.join(process.cwd(), 'data', 'provider-keys.json');

/** Danh sách provider có key trong app. */
const KEY_NAMES: ProviderKeyName[] = ['ollama', 'zcode', 'commandcode', 'glm'];

/** Đọc file, chấp nhận cả 2 cách đặt tên: provider id ('ollama') hoặc tên env ('OLLAMA_API_KEY'). */
function readAll(): Partial<Record<ProviderKeyName, string>> {
  try {
    const raw = JSON.parse(fs.readFileSync(KEYS_FILE, 'utf8')) as Record<string, string>;
    if (!raw || typeof raw !== 'object') return {};
    const out: Partial<Record<ProviderKeyName, string>> = {};
    for (const name of KEY_NAMES) {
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

/** Key đang dùng cho provider: chỉ lấy từ provider-keys.json. */
export function getProviderKey(name: ProviderKeyName): string | undefined {
  const fromFile = readAll()[name];
  return typeof fromFile === 'string' && fromFile.trim() ? fromFile.trim() : undefined;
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
  source: 'file' | null;
} {
  const fromFile = readAll()[name];
  if (typeof fromFile === 'string' && fromFile.trim()) return { configured: true, source: 'file' };
  return { configured: false, source: null };
}

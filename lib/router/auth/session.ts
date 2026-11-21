/**
 * Session đăng nhập — port từ 9Router (src/lib/auth/dashboardSession.js).
 *
 * 9Router dùng `jose` (JWT HS256, hạn 24h) + `bcryptjs` so mật khẩu.
 * Mật khẩu lưu trong data/auth.json (data/ đã gitignore), mặc định "123456"
 * nếu chưa đặt — khớp hành vi 9Router.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import bcrypt from 'bcryptjs';

const DATA_DIR = path.join(process.cwd(), 'data');
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');
const SECRET_FILE = path.join(DATA_DIR, 'jwt-secret');

const DEFAULT_PASSWORD = '123456';
const TOKEN_TTL = '24h';

export interface AuthSettings {
  /** bcrypt hash của mật khẩu */
  password?: string;
}

function loadSecret(): Uint8Array {
  const fromEnv = process.env.JWT_SECRET;
  if (fromEnv) return new TextEncoder().encode(fromEnv);
  try {
    return new TextEncoder().encode(fs.readFileSync(SECRET_FILE, 'utf8').trim());
  } catch {
    // chưa có file → sinh mới
  }
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const generated = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(SECRET_FILE, generated, { mode: 0o600 });
  return new TextEncoder().encode(generated);
}

const SECRET = loadSecret();

export function readAuthSettings(): AuthSettings {
  try {
    const raw = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')) as AuthSettings;
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

export function writeAuthSettings(settings: AuthSettings): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(AUTH_FILE, JSON.stringify(settings, null, 2) + '\n', { mode: 0o600 });
}

/** Mật khẩu hiện tại: hash trong file, hoặc mặc định/env nếu chưa đặt. */
export function currentPassword(): string {
  return readAuthSettings().password || process.env.INITIAL_PASSWORD || DEFAULT_PASSWORD;
}

/**
 * Kiểm tra mật khẩu.
 * - Nếu đã đặt mật khẩu (bcrypt hash trong file) → so bằng bcrypt.
 * - Nếu chưa đặt → so với env INITIAL_PASSWORD hoặc mặc định "123456".
 */
export async function verifyPassword(password: string): Promise<boolean> {
  if (typeof password !== 'string' || !password) return false;
  const storedHash = readAuthSettings().password;
  if (storedHash) return bcrypt.compare(password, storedHash);
  return password === currentPassword();
}

/** Đặt mật khẩu mới (hash bcrypt). */
export async function setPassword(password: string): Promise<void> {
  const hash = await bcrypt.hash(password, 10);
  writeAuthSettings({ ...readAuthSettings(), password: hash });
}

/** Đã đặt mật khẩu riêng (không phải mặc định) hay chưa. */
export function hasCustomPassword(): boolean {
  return Boolean(readAuthSettings().password);
}

export async function createAuthToken(): Promise<string> {
  return new SignJWT({ authenticated: true })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(TOKEN_TTL)
    .sign(SECRET);
}

export async function verifyAuthToken(token: string | undefined | null): Promise<boolean> {
  if (!token) return false;
  try {
    await jwtVerify(token, SECRET);
    return true;
  } catch {
    return false;
  }
}

/** Cookie phải secure khi request đi qua HTTPS (proxy/tunnel). */
export function shouldUseSecureCookie(request: Request): boolean {
  if (process.env.AUTH_COOKIE_SECURE === 'true') return true;
  return request.headers.get('x-forwarded-proto') === 'https';
}

export const AUTH_COOKIE_NAME = 'auth_token';
export const AUTH_COOKIE_MAX_AGE = 60 * 60 * 24;

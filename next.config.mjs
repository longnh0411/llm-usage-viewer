/** @type {import('next').NextConfig} */
const nextConfig = {
  serverExternalPackages: ['better-sqlite3'],
  // Tránh Next suy ra tracing root lên tận $HOME (có package-lock.json lạc ở đó).
  outputFileTracingRoot: import.meta.dirname,
  // dev server truy cập qua 127.0.0.1 không bị chặn HMR (hydration chết lặng nếu thiếu)
  allowedDevOrigins: ['127.0.0.1', 'localhost', '*.local'],
};

export default nextConfig;

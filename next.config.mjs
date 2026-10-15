/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  serverExternalPackages: ['better-sqlite3'],
  // dev server truy cập qua 127.0.0.1 không bị chặn HMR (hydration chết lặng nếu thiếu)
  allowedDevOrigins: ['127.0.0.1', 'localhost', '*.local'],
};

export default nextConfig;

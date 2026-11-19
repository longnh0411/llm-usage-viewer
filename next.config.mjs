/** @type {import('next').NextConfig} */
const nextConfig = {
  // Tránh Next suy ra tracing root lên tận $HOME (có lockfile lạc ở đó).
  outputFileTracingRoot: import.meta.dirname,
  // dev server truy cập qua 127.0.0.1 không bị chặn HMR (hydration chết lặng nếu thiếu)
  allowedDevOrigins: ['127.0.0.1', 'localhost', '*.local'],
};

export default nextConfig;

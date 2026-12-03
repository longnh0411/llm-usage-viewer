import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const root = dirname(fileURLToPath(import.meta.url));
const r = (p: string) => resolve(root, p);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      // giữ nguyên import `@/app/_components/...` của code gốc → src/_components
      { find: '@/app/_components', replacement: r('src/_components') },
      // `@/lib/...` (types, format, router/model-catalog — thuần TS) → lib/ ở repo root
      { find: '@/lib', replacement: r('../lib') },
      // mặc định `@` → ./src
      { find: '@', replacement: r('src') },
    ],
  },
  build: {
    outDir: 'dist',
  },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:3112',
    },
    fs: {
      // cho phép dev server serve ../lib qua alias
      allow: ['..'],
    },
  },
});

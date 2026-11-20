import type { Metadata, Viewport } from 'next';
import { Geist, Geist_Mono } from 'next/font/google';
import '../app/_assets/styles/globals.css';
import { PwaRegister } from '@/app/_components/PwaRegister';

const geistSans = Geist({ subsets: ['latin'], variable: '--font-geist-sans' });
const geistMono = Geist_Mono({ subsets: ['latin'], variable: '--font-geist-mono' });

export const metadata: Metadata = {
  title: 'LLM Usage Viewer',
  description:
    'Thống kê token input/output/cache theo session, turn, tool, agent từ lịch sử ZCode & Claude Code — chỉ đọc, không ghi vào DB nguồn',
  icons: {
    icon: [
      { url: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: '/icons/apple-touch-icon.png',
  },
  applicationName: 'LLM Usage Viewer',
};

export const viewport: Viewport = {
  themeColor: '#07090e',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" className={`dark ${geistSans.variable} ${geistMono.variable}`}>
      <head>
      {/* theme init: đặt class dark trước paint để không nháy sáng */}
      <script
        dangerouslySetInnerHTML={{
          __html: `(function(){try{var t=localStorage.getItem('zuv-theme');if(t==='light'){document.documentElement.classList.remove('dark')}else{document.documentElement.classList.add('dark')}}catch(e){document.documentElement.classList.add('dark')}})()`,
        }}
      />
      </head>
      <body className="bg-obsidian-950 text-obsidian-text font-sans antialiased min-h-screen selection:bg-accent-violet selection:text-white">
        {children}
        <PwaRegister />
      </body>
    </html>
  );
}

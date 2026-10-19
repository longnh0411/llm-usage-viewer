'use client';

import { Moon, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';

/**
 * Nút chuyển dark ↔ light:
 * - html class "dark" do script init trong layout đặt trước hydration (localStorage: zuv-theme)
 * - render icon sau mounted để tránh hydration mismatch
 */
export function ThemeToggle() {
  const [dark, setDark] = useState<boolean | null>(null);

  useEffect(() => {
    setDark(document.documentElement.classList.contains('dark'));
  }, []);

  const toggle = () => {
    const next = !(dark ?? true);
    document.documentElement.classList.toggle('dark', next);
    try {
      localStorage.setItem('zuv-theme', next ? 'dark' : 'light');
    } catch {
      /* private mode — bỏ qua */
    }
    setDark(next);
  };

  return (
    <button
      onClick={toggle}
      title={dark === false ? 'Chuyển sang dark mode' : 'Chuyển sang light mode'}
      aria-label="Chuyển dark/light mode"
      className="h-8 w-8 flex items-center justify-center rounded-lg bg-obsidian-850 hover:bg-obsidian-800 border border-obsidian-border text-obsidian-muted hover:text-obsidian-text transition-colors"
    >
      {dark === null ? <Moon className="w-4 h-4 opacity-40" /> : dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
    </button>
  );
}

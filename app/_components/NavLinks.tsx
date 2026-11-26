'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { FolderClock, LayoutDashboard, Route } from 'lucide-react';

const LINKS = [
  { href: '/', label: 'Thống kê', icon: LayoutDashboard },
  { href: '/sessions', label: 'Phiên', icon: FolderClock },
  { href: '/router', label: 'Router', icon: Route },
];

/** Link điều hướng giữa các trang — trang hiện tại được tô đậm. */
export function NavLinks() {
  const pathname = usePathname();

  return (
    <nav className="glass-thin flex shrink-0 items-center gap-0.5 rounded-full p-0.5">
      {LINKS.map(({ href, label, icon: Icon }) => {
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            title={label}
            aria-current={active ? 'page' : undefined}
            className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1.5 text-xs transition-colors ${
              active
                ? 'bg-accent-violet text-white shadow-sm'
                : 'text-obsidian-muted hover:text-obsidian-text hover:bg-white/5'
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            <span className="hidden md:inline">{label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

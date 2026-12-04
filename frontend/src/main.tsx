import { createRoot } from 'react-dom/client';
import { usePathname } from './nav';
import DashboardPage from './page';
import SessionsPage from './sessions/page';
import './styles.css';

/* SPA routing theo pathname — Rust server fallback mọi path lạ về index.html này */
function pick(pathname: string) {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/sessions') return <SessionsPage />;
  return <DashboardPage />;
}

function App() {
  return pick(usePathname());
}

createRoot(document.getElementById('root')!).render(<App />);

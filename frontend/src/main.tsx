import { createRoot } from 'react-dom/client';
import { usePathname } from './nav';
import DashboardPage from './page';
import SessionsPage from './sessions/page';
import RouterPage from './router/page';
import LoginPage from './login/page';
import './styles.css';

/* SPA routing theo pathname — Rust server fallback mọi path lạ về index.html này */
function pick(pathname: string) {
  const p = pathname.replace(/\/+$/, '') || '/';
  if (p === '/login') return <LoginPage />;
  if (p === '/sessions') return <SessionsPage />;
  if (p === '/router') return <RouterPage />;
  return <DashboardPage />;
}

function App() {
  return pick(usePathname());
}

createRoot(document.getElementById('root')!).render(<App />);

import { createRoot } from 'react-dom/client';
import { usePathname } from './nav';
import DashboardPage from './page';
import SessionsPage from './sessions/page';
import RouterPage from './router/page';
import LoginPage from './login/page';
import { isAuthenticated, toLogin } from './guard';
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

/* Chưa đăng nhập mà không ở /login → sang trang login (thay proxy.ts của Next.js). */
void isAuthenticated().then((ok) => {
  if (!ok && window.location.pathname !== '/login') toLogin();
});

import { useState } from 'react';
import { Link, Outlet, useLocation } from 'react-router-dom';
import { LogOut, Settings } from 'lucide-react';
import { motion } from 'motion/react';
import { useAuth } from '../context/AuthContext';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import ChatbotWidget from './ChatbotWidget';
import { PAGE_META } from './navConfig';
import { useLocalStorage, useReducedMotion } from '../hooks';
import ThemeToggle from './ThemeToggle';
import { MlritMark } from './brand/Brand';

export default function DashboardLayout() {
  const { user } = useAuth();
  const [collapsed, setCollapsed] = useLocalStorage('inventbot_sidebar_collapsed', false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const location = useLocation();
  const reduced = useReducedMotion();

  const chatbotAllowed = user && ['Admin', 'Department User', 'Accountant'].includes(user.role);
  const meta = PAGE_META[location.pathname] || { title: 'MLRIT Procurement' };

  // Security staff use a phone at the gate: no sidebar, big targets, one job.
  if (user?.role === 'Watchman') return <GateShell />;

  return (
    <div className="flex min-h-screen bg-canvas">
      <Sidebar collapsed={collapsed} setCollapsed={setCollapsed} mobileOpen={mobileOpen} setMobileOpen={setMobileOpen} />

      <div className="flex-1 flex flex-col min-w-0">
        <Topbar title={meta.title} onMenu={() => setMobileOpen(true)} />

        <main className="flex-1 px-3 sm:px-6 lg:px-8 pb-8 pt-4">
          {/* Enter-only fade: no exit animation, so a click shows the next page
              at once instead of waiting for the old one to fade out. */}
          <motion.div
            key={location.pathname}
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
            className="mx-auto w-full max-w-[1440px]"
          >
            <Outlet />
          </motion.div>
        </main>
      </div>

      {chatbotAllowed && !location.pathname.startsWith('/vendor-portal') && !location.pathname.startsWith('/chatbot') ? <ChatbotWidget /> : null}
    </div>
  );
}

// Minimal frame for the Watchman: logo, theme switch, settings and sign-out only.
function GateShell() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const atGate = location.pathname.startsWith('/gate-entry');
  return (
    <div className="min-h-screen bg-canvas">
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-surface/90 backdrop-blur">
        <div className="mx-auto max-w-xl flex items-center gap-3 px-4 h-16">
          <Link to="/gate-entry" className="flex items-center gap-2.5 min-w-0 flex-1">
            <MlritMark className="w-9 h-9 shrink-0" />
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 leading-tight">Gate</p>
              <p className="text-xs text-slate-500 truncate">{user?.name}</p>
            </div>
          </Link>
          <ThemeToggle />
          {atGate ? (
            <Link to="/settings" className="w-10 h-10 rounded-full grid place-items-center border border-slate-200 text-slate-600" aria-label="Account settings">
              <Settings className="w-[18px] h-[18px]" />
            </Link>
          ) : null}
          <button type="button" onClick={logout} className="w-10 h-10 rounded-full grid place-items-center border border-slate-200 text-red-600" aria-label="Sign out">
            <LogOut className="w-[18px] h-[18px]" />
          </button>
        </div>
      </header>
      <main className="px-4 py-5">
        {!atGate && (
          <div className="mx-auto max-w-xl mb-4">
            <Link to="/gate-entry" className="text-sm font-medium text-brand-600">&larr; Back to gate</Link>
          </div>
        )}
        <Outlet />
      </main>
    </div>
  );
}

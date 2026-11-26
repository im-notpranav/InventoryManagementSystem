import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { Clock } from 'lucide-react';
import api from '../api/axios';
import Modal from '../components/ui/Modal';
import Button from '../components/ui/Button';

const AuthContext = createContext(null);

const ROLE_HOMES = {
  Admin: '/dashboard',
  'Department User': '/dashboard',
  Vendor: '/vendor-portal',
  Watchman: '/gate-entry',
  Accountant: '/dashboard',
};

// The session is an httpOnly cookie (see backend utils/session.js). The browser keeps it;
// this context only knows who is signed in and the session limits, for the idle timer.
const WARN_MS = 60 * 1000;          // show "you will be signed out" this long before
const KEEPALIVE_MS = 5 * 60 * 1000; // typing for a long time still counts on the server
const ACTIVITY_KEY = 'last_activity'; // shared between tabs (a timestamp, nothing secret)
const LEGACY_KEYS = ['inventbot_token', 'inventbot_user', 'token', 'user'];

const remember = (reason) => {
  try { sessionStorage.setItem('session_end_reason', reason); } catch { /* private mode */ }
};

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [session, setSession] = useState(null); // { idle_ms, expires_at }
  const [loading, setLoading] = useState(true);
  const [warning, setWarning] = useState(null); // null | { kind: 'idle' | 'absolute', left }
  const navigate = useNavigate();
  const lastActivity = useRef(Date.now());
  const lastKeepalive = useRef(Date.now());

  // Boot: ask the API who the cookie belongs to. Old builds kept a token in
  // localStorage; remove it, it is no longer used.
  useEffect(() => {
    LEGACY_KEYS.forEach((k) => { try { localStorage.removeItem(k); } catch { /* ignore */ } });
    api.get('/auth/me')
      .then((r) => {
        const d = r.data?.data;
        if (d) {
          const { session: s, ...profile } = d;
          setUser(profile);
          setSession(s || null);
        }
      })
      .catch(() => { /* not signed in */ })
      .finally(() => setLoading(false));
  }, []);

  const login = useCallback(
    (userData, sessionInfo, redirectTo) => {
      setUser(userData);
      setSession(sessionInfo || null);
      lastActivity.current = Date.now();
      lastKeepalive.current = Date.now();
      const home = ROLE_HOMES[userData?.role] || '/login';
      // redirectTo: the page that sent the user to login (e.g. a scanned gate-pass link).
      // Role guards on that page still bounce users who may not open it.
      navigate(redirectTo && redirectTo.startsWith('/') && !redirectTo.startsWith('//') ? redirectTo : home, { replace: true });
    },
    [navigate]
  );

  const logout = useCallback((reason) => {
    api.post('/auth/logout').catch(() => {});
    if (typeof reason === 'string') remember(reason);
    setUser(null);
    setSession(null);
    setWarning(null);
    navigate('/login', { replace: true });
  }, [navigate]);

  // ── Idle timer ─────────────────────────────────────────────
  // Activity in any tab counts for all tabs. A minute before the limit a dialog offers
  // to stay signed in; at the limit the session ends here too (the server already
  // refuses an idle cookie, this just keeps the screen honest).
  useEffect(() => {
    if (!user || !session) return undefined;
    const mark = () => {
      const now = Date.now();
      if (now - lastActivity.current < 5000) return;
      lastActivity.current = now;
      try { localStorage.setItem(ACTIVITY_KEY, String(now)); } catch { /* ignore */ }
    };
    const onStorage = (e) => {
      if (e.key === ACTIVITY_KEY && e.newValue) lastActivity.current = Math.max(lastActivity.current, Number(e.newValue));
    };
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, mark, { passive: true }));
    window.addEventListener('storage', onStorage);

    const tick = () => {
      const now = Date.now();
      const idleLeft = session.idle_ms - (now - lastActivity.current);
      const absLeft = new Date(session.expires_at).getTime() - now;
      if (absLeft <= 0) return logout('Your session reached its 12-hour limit. Please log in again.');
      if (idleLeft <= 0) return logout('You were signed out after a period of inactivity. Please log in again.');
      if (absLeft <= WARN_MS) setWarning({ kind: 'absolute', left: absLeft });
      else if (idleLeft <= WARN_MS) setWarning({ kind: 'idle', left: idleLeft });
      else setWarning(null);
      // The user is busy on this page without calling the API (a long form): tell the server.
      if (now - lastActivity.current < KEEPALIVE_MS && now - lastKeepalive.current > KEEPALIVE_MS) {
        lastKeepalive.current = now;
        api.get('/auth/me').catch(() => {});
      }
      return undefined;
    };
    const id = setInterval(tick, 5000);
    return () => {
      clearInterval(id);
      events.forEach((ev) => window.removeEventListener(ev, mark));
      window.removeEventListener('storage', onStorage);
    };
  }, [user, session, logout]);

  const stay = useCallback(async () => {
    lastActivity.current = Date.now();
    lastKeepalive.current = Date.now();
    try { localStorage.setItem(ACTIVITY_KEY, String(Date.now())); } catch { /* ignore */ }
    setWarning(null);
    try { await api.get('/auth/me'); } catch { /* the interceptor sends the user to login */ }
  }, []);

  const value = {
    user,
    session,
    loading,
    login,
    logout,
    isAdmin: user?.role === 'Admin',
    isDeptUser: user?.role === 'Department User',
    isVendor: user?.role === 'Vendor',
    isWatchman: user?.role === 'Watchman',
    isAccountant: user?.role === 'Accountant',
    // Faculty never see prices; the API strips them too (hidePrices.middleware.js).
    canSeePrices: Boolean(user) && user.role !== 'Department User',
    user_id: user?.user_id ?? null,
    vendor_id: user?.vendor_id ?? null,
  };

  const secs = warning ? Math.max(1, Math.ceil(warning.left / 1000)) : 0;
  return (
    <AuthContext.Provider value={value}>
      {children}
      <Modal
        open={Boolean(warning)}
        onClose={warning?.kind === 'idle' ? stay : () => setWarning(null)}
        title={warning?.kind === 'absolute' ? 'Your session ends soon' : 'Are you still there?'}
        icon={Clock}
        size="sm"
        footer={warning?.kind === 'absolute' ? (
          <Button onClick={() => setWarning(null)}>OK</Button>
        ) : (
          <>
            <Button variant="secondary" onClick={() => logout('You signed out.')}>Sign out</Button>
            <Button onClick={stay}>Stay signed in</Button>
          </>
        )}
      >
        <p className="text-sm text-slate-600">
          {warning?.kind === 'absolute'
            ? `Sessions last 12 hours. You will be signed out in about ${secs} seconds. Save what you are working on, then log in again.`
            : `You will be signed out in ${secs} seconds because nothing happened for a while.`}
        </p>
      </Modal>
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}

export { ROLE_HOMES };
export default AuthContext;

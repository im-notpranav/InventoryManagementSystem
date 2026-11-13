import { create } from 'zustand';

const KEY = 'mlrit_theme';
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

const stored = () => {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'dark' || v === 'light' ? v : null;
  } catch {
    return null;
  }
};

const systemTheme = () => (media?.matches ? 'dark' : 'light');

const applyClass = (theme) => {
  const root = document.documentElement;
  root.classList.toggle('dark', theme === 'dark');
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b0b0d' : '#f7f6f3');
};

export const useTheme = create((set, get) => ({
  theme: stored() || systemTheme(),
  setTheme: (theme, { persist = true } = {}) => {
    if (persist) {
      try {
        localStorage.setItem(KEY, theme);
      } catch {
        /* storage blocked: theme still applies for this visit */
      }
    }
    applyClass(theme);
    set({ theme });
  },
  toggle: (origin) => {
    const next = get().theme === 'dark' ? 'light' : 'dark';
    circleSwitch(() => get().setTheme(next), origin);
  },
}));

// Follow the OS until the user picks a theme themselves.
media?.addEventListener('change', (e) => {
  if (!stored()) useTheme.getState().setTheme(e.matches ? 'dark' : 'light', { persist: false });
});

/*
 * Circular reveal. The new theme is captured by the View Transitions API and revealed
 * through a circle that grows from the toggle button until it covers the screen.
 * Falls back to an instant switch without the API or with reduced motion.
 */
function circleSwitch(apply, origin) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!document.startViewTransition || reduced) {
    apply();
    return;
  }
  const x = origin?.x ?? window.innerWidth - 40;
  const y = origin?.y ?? 40;
  // Radius that reaches the farthest corner from the click point.
  const r = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));

  const root = document.documentElement;
  root.classList.add('theme-switching');
  const transition = document.startViewTransition(apply);
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${r}px at ${x}px ${y}px)`] },
        { duration: 550, easing: 'cubic-bezier(0.4, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
      );
    })
    .catch(() => {});
  transition.finished.finally(() => root.classList.remove('theme-switching'));
}

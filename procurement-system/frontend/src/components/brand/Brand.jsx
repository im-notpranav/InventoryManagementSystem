import { useLayoutEffect, useRef } from 'react';
import { MARK_ARROW, MARK_GEAR, MLRIT_GREEN, MLRIT_LEAF } from './markPaths';
import { cn } from '../../lib/utils';

/** The MLRIT gear-and-arrow mark in its official colours. */
export function MlritMark({ className, title = 'MLRIT' }) {
  return (
    <svg viewBox="0 0 100 100" className={className} role="img" aria-label={title}>
      <path fill={MLRIT_GREEN} fillRule="evenodd" d={MARK_GEAR} />
      <path fill={MLRIT_LEAF} fillRule="evenodd" d={MARK_ARROW} />
    </svg>
  );
}

/** "MLR INSTITUTE OF TECHNOLOGY" set in the logo's rounded bold face and orange. */
export function MlritWordmark({ className, full = false }) {
  if (!full) {
    return <span className={cn('font-wordmark font-black uppercase tracking-[0.02em] text-mlrit-orange', className)}>MLR Institute of Technology</span>;
  }
  return (
    <div className={cn('font-wordmark leading-none', className)}>
      <p className="font-black text-mlrit-orange text-[1em] tracking-[0.01em]">MLRIT</p>
      <p className="mt-[0.18em] font-extrabold text-[0.22em] text-current opacity-80 normal-case">Raising Engineers</p>
      <div className="my-[0.16em] h-px bg-current opacity-25" />
      <p className="font-black uppercase text-mlrit-orange text-[0.26em] tracking-[0.02em]">MLR Institute of Technology</p>
    </div>
  );
}

/** Put a loader's looping animations on the boot splash's clock (set in src/main.jsx). */
function syncToLoaderClock(el) {
  try {
    const epoch = window.__mlritLoaderEpoch ?? 0;
    for (const a of el?.getAnimations?.({ subtree: true }) ?? []) {
      if (String(a.animationName).startsWith('mlrit-loop')) a.startTime = epoch;
    }
  } catch {
    /* Web Animations API missing: the loader just starts from its first frame. */
  }
}

/**
 * Loading animation built from the mark alone: the gear swings into place while
 * the green arrow sweeps up along its path, a ring pulses out as the arrow lands,
 * then the arrow flies off and it repeats.
 * Styles and keyframes live in index.html (shared with the boot splash). Every
 * layer is an HTML element animated with transform/opacity only, so the loop runs
 * on the compositor and keeps moving while the main thread is busy.
 */
export function LogoLoader({ size = 64, label = 'Loading', className }) {
  const ref = useRef(null);
  // Before paint, so a loader that replaces another never shows a restarted frame.
  useLayoutEffect(() => syncToLoaderClock(ref.current), []);
  return (
    <div ref={ref} role="status" aria-label={label} className={cn('mlrit-loader', className)} style={{ width: size, height: size }}>
      <div className="mlrit-loader-ring" />
      <div className="mlrit-loader-layer mlrit-loader-gear">
        <svg viewBox="0 0 100 100" aria-hidden>
          <path fill={MLRIT_GREEN} fillRule="evenodd" d={MARK_GEAR} />
        </svg>
      </div>
      <div className="mlrit-loader-layer mlrit-loader-sweep">
        <div className="mlrit-loader-layer mlrit-loader-unsweep">
          <div className="mlrit-loader-layer mlrit-loader-arrow">
            <svg viewBox="0 0 100 100" aria-hidden>
              <path fill={MLRIT_LEAF} fillRule="evenodd" d={MARK_ARROW} />
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
}

// data-app-loader: while one of these is on screen at startup, the boot splash
// stays up (src/main.jsx), so first load shows one loader instead of a chain of them.

/** Full-screen variant, visually identical to the boot splash in index.html. */
export function FullScreenLoader({ label = 'Loading' }) {
  return (
    <div data-app-loader className="fixed inset-0 z-[2000] grid place-items-center bg-canvas">
      {/* Logo waits 150 ms like RouteLoader, so a quick check never flashes it. */}
      <LogoLoader size={84} label={label} className="route-loader-in" />
    </div>
  );
}

/** Centered loader for lazy-loaded pages. */
export function RouteLoader() {
  return (
    // route-loader-in: invisible for the first 150 ms, so pages that load
    // quickly (prefetched chunks) never flash a spinner.
    <div data-app-loader className="grid place-items-center min-h-[55vh] route-loader-in">
      <LogoLoader size={56} label="Loading page" />
    </div>
  );
}

// Full-screen camera QR scanner for the gate. Uses the browser's BarcodeDetector when it
// exists (Chrome on Android) and falls back to jsQR on canvas frames elsewhere.
// The camera only works on https:// or http://localhost (browser rule).
import { useEffect, useRef, useState } from 'react';
import { X, CameraOff } from 'lucide-react';
import { Button } from './ui';

// A gate pass QR holds ".../gate-entry?code=123456"; also accept a bare 6-digit code.
export function codeFromQr(text) {
  const raw = String(text || '');
  try {
    const c = new URL(raw).searchParams.get('code');
    if (c && /^\d{6}$/.test(c)) return c;
  } catch {
    /* not a URL */
  }
  const m = raw.match(/\b(\d{6})\b/);
  return m ? m[1] : null;
}

export default function QrScanner({ open, onClose, onCode }) {
  const videoRef = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return undefined;
    let stream = null;
    let raf = 0;
    let stopped = false;
    let detector = null;
    let jsQR = null;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    setError('');

    const stop = () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
    };

    const found = (text) => {
      const code = codeFromQr(text);
      if (!code) return false;
      stop();
      navigator.vibrate?.(80);
      onCode(code);
      return true;
    };

    const tick = async () => {
      if (stopped) return;
      const v = videoRef.current;
      if (v && v.readyState >= 2 && v.videoWidth) {
        try {
          if (detector) {
            const codes = await detector.detect(v);
            if (codes.some((c) => found(c.rawValue))) return;
          } else if (jsQR) {
            const w = Math.min(640, v.videoWidth);
            const h = Math.round((v.videoHeight / v.videoWidth) * w);
            canvas.width = w;
            canvas.height = h;
            ctx.drawImage(v, 0, 0, w, h);
            const img = ctx.getImageData(0, 0, w, h);
            const hit = jsQR(img.data, w, h, { inversionAttempts: 'dontInvert' });
            if (hit && found(hit.data)) return;
          }
        } catch {
          /* a bad frame: try the next one */
        }
      }
      raf = requestAnimationFrame(tick);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('This browser cannot open the camera here. Use https, or type the 6-digit code.');
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        if (stopped) { stream.getTracks().forEach((t) => t.stop()); return; }
        const v = videoRef.current;
        v.srcObject = stream;
        await v.play().catch(() => {});
        if ('BarcodeDetector' in window) {
          try {
            const formats = await window.BarcodeDetector.getSupportedFormats?.();
            if (!formats || formats.includes('qr_code')) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          } catch {
            detector = null;
          }
        }
        if (!detector) jsQR = (await import('jsqr')).default;
        raf = requestAnimationFrame(tick);
      } catch (e) {
        setError(e?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow the camera in the browser settings, or type the code.'
          : 'Could not open the camera. Type the 6-digit code instead.');
      }
    })();

    return stop;
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[80] bg-black flex flex-col" role="dialog" aria-modal="true" aria-label="Scan gate pass">
      <div className="flex items-center justify-between px-4 py-3 text-white">
        <p className="font-semibold">Scan the gate pass QR</p>
        <button type="button" onClick={onClose} className="w-11 h-11 grid place-items-center rounded-full bg-white/10" aria-label="Close scanner">
          <X className="w-5 h-5" />
        </button>
      </div>
      <div className="relative flex-1 overflow-hidden">
        <video ref={videoRef} playsInline muted className="absolute inset-0 w-full h-full object-cover" />
        {!error && (
          <div className="absolute inset-0 grid place-items-center pointer-events-none">
            <div className="w-64 h-64 max-w-[75vw] max-h-[75vw] rounded-3xl border-4 border-white/90 shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
          </div>
        )}
        {error && (
          <div className="absolute inset-0 grid place-items-center p-6">
            <div className="max-w-sm text-center text-white space-y-4">
              <CameraOff className="w-10 h-10 mx-auto opacity-80" />
              <p className="text-sm">{error}</p>
              <Button variant="secondary" onClick={onClose}>Type the code</Button>
            </div>
          </div>
        )}
      </div>
      <p className="px-4 py-4 text-center text-sm text-white/70">Hold the phone steady over the QR on the driver's pass.</p>
    </div>
  );
}

// Self-service password reset (public pages).
//   /forgot-password        → enter email; the same answer is shown whether or not it exists
//   /reset-password/:token  → choose a new password from the emailed one-time link (30 min)
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AlertCircle, ArrowLeft, CheckCircle2, KeyRound, Mail } from 'lucide-react';
import * as authApi from '../../api/auth.api';
import { MlritMark } from '../../components/brand/Brand';
import { Field, Input, PasswordInput, Button } from '../../components/ui';
import { dataOf, errMsg } from '../../lib/utils';

function Shell({ eyebrow, title, children }) {
  return (
    <div className="min-h-screen grid place-items-center bg-slate-50 px-4 py-10">
      <div className="w-full max-w-md surface p-6 sm:p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="w-12 h-12 rounded-full bg-white grid place-items-center border border-slate-200 shrink-0">
            <MlritMark className="w-[72%] h-[72%]" title="MLRIT logo" />
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.1em] text-slate-400">{eyebrow}</p>
            <h1 className="text-lg font-bold text-slate-900">{title}</h1>
          </div>
        </div>
        {children}
        <Link to="/login" className="inline-flex items-center gap-1.5 text-sm text-slate-600 hover:text-slate-900">
          <ArrowLeft className="w-4 h-4" /> Back to sign in
        </Link>
      </div>
    </div>
  );
}

const Note = ({ tone, icon: Icon, children }) => (
  <div
    role={tone === 'red' ? 'alert' : 'status'}
    className={tone === 'red'
      ? 'flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700'
      : 'flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-3 text-sm text-emerald-800'}
  >
    <Icon className="w-4 h-4 mt-0.5 shrink-0" /> <span>{children}</span>
  </div>
);

export function ForgotPassword() {
  const initial = useLocation().state?.email || '';
  const [email, setEmail] = useState(initial);
  const [sent, setSent] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return setError('Enter the email you sign in with.');
    setBusy(true);
    try {
      const r = await authApi.forgotPassword(email.trim());
      setSent(r.data?.message || 'If an account exists for this email, a reset link is on its way.');
    } catch (err) {
      setError(errMsg(err, 'Could not send the link. Try again in a few minutes.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Shell eyebrow="Account" title="Forgot your password?">
      {sent ? (
        <div className="space-y-3">
          <Note icon={CheckCircle2}>{sent}</Note>
          <p className="text-sm text-slate-600">Check your inbox and spam folder. The link works once. Asked twice? Only the newest link works.</p>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">Enter your email. We will send a link to choose a new password.</p>
          {error && <Note tone="red" icon={AlertCircle}>{error}</Note>}
          <Field label="Email" required>
            <Input type="email" autoComplete="email" leftIcon={Mail} value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </Field>
          <Button type="submit" loading={busy} className="w-full">Send reset link</Button>
        </form>
      )}
    </Shell>
  );
}

export function ResetPassword() {
  const { token } = useParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ loading: true, email: '', error: '' });
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    authApi.checkResetToken(token)
      .then((r) => setState({ loading: false, email: dataOf(r, {})?.email || '', error: '' }))
      .catch((e) => setState({ loading: false, email: '', error: errMsg(e, 'This reset link is invalid or has expired.') }));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    if (pw.length < 8) return setError('Use at least 8 characters.');
    if (pw !== pw2) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      await authApi.resetPassword(token, pw);
      setDone(true);
      setTimeout(() => navigate('/login', { replace: true }), 2500);
    } catch (err) {
      setError(errMsg(err, 'Could not change the password'));
      setBusy(false);
    }
  };

  return (
    <Shell eyebrow="Account" title="Choose a new password">
      {state.loading ? (
        <div className="space-y-3"><div className="skeleton h-10" /><div className="skeleton h-10" /></div>
      ) : state.error ? (
        <div className="space-y-3">
          <Note tone="red" icon={AlertCircle}>{state.error}</Note>
          <Link to="/forgot-password" className="text-sm text-brand-600 font-medium hover:underline">Ask for a new link</Link>
        </div>
      ) : done ? (
        <Note icon={CheckCircle2}>Password changed. Every other device was signed out. Opening the sign-in page…</Note>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-sm text-slate-600">
            <KeyRound className="inline w-4 h-4 mr-1 text-slate-400" />
            For <span className="font-medium text-slate-900">{state.email}</span>
          </p>
          {error && <Note tone="red" icon={AlertCircle}>{error}</Note>}
          <Field label="New password" required hint="At least 8 characters">
            <PasswordInput value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" autoFocus />
          </Field>
          <Field label="Repeat the new password" required>
            <PasswordInput value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button type="submit" loading={busy} className="w-full">Change password</Button>
        </form>
      )}
    </Shell>
  );
}

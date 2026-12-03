// Fingerprint login for the Android app. The phone keeps a random device secret behind the fingerprint
// (Android Keystore, see BioBridge.java); the server only stores its hash and trades it for a one-time login token.
import { tr } from '@/lib/tr';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';

interface Bridge {
  isAvailable(): string;
  hasLogin(): boolean;
  enable(secret: string, id: string): void;
  unlock(id: string): void;
  authenticate(title: string, id: string): void;
  clear(): void;
}
interface BioResult { ok: boolean; secret?: string; error?: string }

function bridge(): Bridge | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { AttendoBio?: Bridge }).AttendoBio) ?? null;
}

/** Temporary diagnostics line for the fingerprint card: what the app shell reports about itself. */
export function bioDebug(): string {
  if (typeof window === 'undefined') return '';
  const w = window as unknown as {
    AttendoNative?: { debugInfo?: () => string };
    AttendoBio?: { debugState?: () => string };
  };
  const parts: string[] = [];
  try { const i = w.AttendoNative?.debugInfo?.(); if (i) parts.push(i); } catch { /* ignore */ }
  try { const s = w.AttendoBio?.debugState?.(); if (s) parts.push(s); } catch { /* ignore */ }
  return parts.join(' ');
}

/** True only inside the app, on a phone with an enrolled fingerprint. */
export function bioSupported(): boolean {
  try { return bridge()?.isAvailable() === 'yes'; } catch { return false; }
}
/** True inside the app (the native bridge exists), whether or not a fingerprint is set up yet. */
export function bioInApp(): boolean {
  return bridge() !== null;
}
export function bioHasLogin(): boolean {
  try { return !!bridge()?.hasLogin(); } catch { return false; }
}

function call(start: (b: Bridge, id: string) => void, timeoutMs = 25000): Promise<BioResult> {
  const b = bridge();
  if (!b) return Promise.resolve({ ok: false, error: 'none' });
  const id = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const done = (r: BioResult) => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('attendo-bio', h);
      resolve(r);
    };
    const h = (e: Event) => {
      const d = (e as CustomEvent<BioResult & { id: string }>).detail;
      if (!d || d.id !== id) return;
      done(d);
    };
    window.addEventListener('attendo-bio', h);
    // The phone must always answer; if it never does, the caller must not wait forever
    // (a stuck promise leaves the button disabled with no message).
    timer = setTimeout(() => done({ ok: false, error: 'timeout' }), timeoutMs);
    try { start(b, id); } catch { done({ ok: false, error: 'fail' }); }
  });
}

/** Attendance/exam proof: asks for the fingerprint and returns the device secret, or null (no fingerprint set up, cancelled, failed). */
export async function bioProof(): Promise<string | null> {
  if (!bioSupported() || !bioHasLogin()) return null;
  const r = await call((b, id) => b.unlock(id));
  return r.ok && r.secret ? r.secret : null;
}

/** Synchronous, instant: erases the phone-side fingerprint secret. Call this first on logout, before any await. */
export function bioClearLocal(): void {
  try { bridge()?.clear(); } catch { /* ignore */ }
}

/** Turns fingerprint login off on this phone: erases the stored secret and revokes this device on the server. */
export async function bioDisable(token?: string | null): Promise<void> {
  try { bridge()?.clear(); } catch { /* ignore */ }
  let t = token ?? null;
  if (!t) { try { t = (await supabase.auth.getSession()).data.session?.access_token ?? null; } catch { /* ignore */ } }
  if (t) await fetch('/api/auth/bio/revoke', { method: 'POST', headers: { Authorization: `Bearer ${t}` }, keepalive: true }).catch(() => {});
}

/** Signed-in user turns fingerprint login on for this phone. */
export async function bioEnable(): Promise<{ ok: boolean; error?: string }> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return { ok: false, error: tr('سجّل الدخول أولاً', 'Sign in first') };
  const res = await fetch('/api/auth/bio/enroll', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.secret) return { ok: false, error: j.error || tr('تعذر تفعيل البصمة', 'Could not enable fingerprint') };
  const r = await call((b, id) => b.enable(j.secret, id));
  if (!r.ok) {
    await fetch('/api/auth/bio/revoke', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
    if (r.error === 'cancel') return { ok: false, error: tr('تم إلغاء الطلب. يمكنك المحاولة في أي وقت.', 'Cancelled. You can try again any time.') };
    if (r.error === 'invalidated') return { ok: false, error: tr('تغيّرت بصمات هذا الهاتف. أعد المحاولة.', 'This phone\'s fingerprints changed. Please try again.') };
    if (r.error === 'timeout') return { ok: false, error: tr('لم يستجب الهاتف لطلب البصمة. أغلق التطبيق وافتحه ثم أعد المحاولة.', 'The phone did not answer the fingerprint request. Reopen the app and try again.') };
    return { ok: false, error: tr('تعذر إتمام التحقق بالبصمة. حاول مرة أخرى.', 'The fingerprint check did not complete. Please try again.') };
  }
  return { ok: true };
}

/** Asks for the fingerprint, then signs in. error is null when the user simply cancelled. */
export async function bioLogin(
  signIn: (email: string, password: string, opts?: { tokenHash?: string }) => Promise<{ error: string | null }>,
): Promise<{ ok: boolean; error: string | null }> {
  const r = await call((b, id) => b.unlock(id));
  if (!r.ok || !r.secret) {
    if (r.error === 'cancel') return { ok: false, error: null };
    if (r.error === 'invalidated') return { ok: false, error: tr('تغيّرت البصمة. سجّل الدخول بكلمة المرور وفعّل البصمة من جديد', 'Your fingerprints changed. Sign in with your password and enable fingerprint again') };
    return { ok: false, error: tr('فشل التحقق بالبصمة', 'Fingerprint check failed') };
  }
  const res = await fetch('/api/auth/bio/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ secret: r.secret }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.tokenHash || !j.email) {
    if (res.status === 401) bridge()?.clear();
    return { ok: false, error: tr('البصمة لم تعد صالحة. سجّل الدخول بكلمة المرور وفعّلها من جديد', 'Fingerprint login is no longer valid. Sign in with your password and enable it again') };
  }
  const out = await signIn(j.email, '', { tokenHash: j.tokenHash });
  return out.error ? { ok: false, error: out.error } : { ok: true, error: null };
}

/** After a password login inside the app: offer to turn fingerprint login on. */
export function bioOffer() {
  if (!bioSupported() || bioHasLogin()) return;
  // Shown as a dialog by BioOfferDialog (mounted in the root layout).
  window.dispatchEvent(new Event('attendo-bio-offer'));
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Copy, KeyRound, Loader2, RefreshCw, Share2, ShieldOff, ShieldCheck, Users } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

/**
 * «ولي الأمر» card in the student's settings.
 *
 * The code is not a secret: it is always on screen. The password is shown once,
 * only when there was no Telegram/email to deliver it on, and never again.
 */
interface GuardianState {
  login_code: string;
  status: string;
  credentials_issued: boolean;
  credentials_issued_at: string | null;
  delivered_at: string | null;
  delivered_channel: string | null;
  last_login_at: string | null;
  login_count: number;
}

export default function GuardianCard({ studentId }: { studentId?: string }) {
  const { t, direction } = useTranslations();
  const [state, setState] = useState<GuardianState | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<'rotate' | 'disable' | 'enable' | null>(null);
  const [once, setOnce] = useState<{ code: string; password: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const headers = await getCachedAuthHeaders();
      const qs = studentId ? `?studentId=${encodeURIComponent(studentId)}` : '';
      const res = await fetch(`/api/guardian/credentials${qs}`, { headers, cache: 'no-store' });
      const json = await res.json();
      if (json.success) setState(json as GuardianState);
    } catch {
      /* the card simply stays hidden */
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    void load();
  }, [load]);

  const rotate = async () => {
    setBusy('rotate');
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/guardian/credentials/rotate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ studentId, mode: state?.credentials_issued ? 'rotate' : 'initial' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('settings.guardian.failed'));
        return;
      }
      if (json.password) {
        setOnce({ code: json.login_code, password: json.password });
      } else {
        toast.success(
          json.channel === 'telegram' ? t('settings.guardian.sentTelegram') : t('settings.guardian.sentEmail'),
        );
      }
      await load();
    } catch {
      toast.error(t('settings.guardian.failed'));
    } finally {
      setBusy(null);
    }
  };

  const toggle = async () => {
    const next = state?.status === 'disabled' ? 'active' : 'disabled';
    setBusy(next === 'active' ? 'enable' : 'disable');
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/guardian/credentials/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify({ studentId, status: next }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('settings.guardian.failed'));
        return;
      }
      toast.success(next === 'active' ? t('settings.guardian.enabled') : t('settings.guardian.disabled'));
      await load();
    } catch {
      toast.error(t('settings.guardian.failed'));
    } finally {
      setBusy(null);
    }
  };

  if (loading) return null;
  if (!state) return null;

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('settings.guardian.copied'));
    } catch {
      toast.error(t('settings.guardian.copyFailed'));
    }
  };

  const share = async () => {
    if (!once) return;
    const text = `${t('settings.guardian.code')}: ${once.code}\n${t('settings.guardian.password')}: ${once.password}`;
    try {
      if (navigator.share) await navigator.share({ text });
      else await copy(text);
    } catch {
      /* user cancelled */
    }
  };

  const channelLabel =
    state.delivered_channel === 'telegram'
      ? t('settings.guardian.channelTelegram')
      : state.delivered_channel === 'email'
        ? t('settings.guardian.channelEmail')
        : state.delivered_channel === 'manual'
          ? t('settings.guardian.channelManual')
          : '—';

  return (
    <div dir={direction} className="rounded-xl border bg-card shadow-sm overflow-hidden">
      <div className="flex items-center gap-2 border-b px-4 py-2.5 bg-muted/30">
        <div className="flex h-5 w-5 items-center justify-center rounded-md bg-sky-100 dark:bg-white/15 dark:border dark:border-border">
          <Users className="h-3 w-3 text-sky-700 dark:text-foreground" />
        </div>
        <h3 className="font-semibold text-foreground text-sm">{t('settings.guardian.title')}</h3>
      </div>

      <div className="p-4 space-y-3">
        <p className="text-[11px] text-muted-foreground">{t('settings.guardian.desc')}</p>

        <div className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2.5">
          <div className="min-w-0">
            <p className="text-[10px] text-muted-foreground">{t('settings.guardian.code')}</p>
            <p className="font-mono text-sm font-semibold text-foreground" dir="ltr">{state.login_code}</p>
          </div>
          <button
            type="button"
            onClick={() => copy(state.login_code)}
            className="shrink-0 rounded-lg border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted"
          >
            <Copy className="h-3 w-3" />
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2 text-[11px]">
          <div className="rounded-lg border px-3 py-2">
            <p className="text-muted-foreground">{t('settings.guardian.status')}</p>
            <p className="font-medium text-foreground">
              {state.status === 'active' ? t('settings.guardian.active') : t('settings.guardian.inactive')}
            </p>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <p className="text-muted-foreground">{t('settings.guardian.lastLogin')}</p>
            <p className="font-medium text-foreground">
              {state.last_login_at ? new Date(state.last_login_at).toLocaleDateString() : t('settings.guardian.never')}
            </p>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <p className="text-muted-foreground">{t('settings.guardian.channel')}</p>
            <p className="font-medium text-foreground">{channelLabel}</p>
          </div>
          <div className="rounded-lg border px-3 py-2">
            <p className="text-muted-foreground">{t('settings.guardian.issuedAt')}</p>
            <p className="font-medium text-foreground">
              {state.credentials_issued_at ? new Date(state.credentials_issued_at).toLocaleDateString() : '—'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={rotate}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-60"
          >
            {busy === 'rotate' ? <Loader2 className="h-3 w-3 animate-spin" /> : state.credentials_issued ? <RefreshCw className="h-3 w-3" /> : <KeyRound className="h-3 w-3" />}
            {state.credentials_issued ? t('settings.guardian.rotate') : t('settings.guardian.issue')}
          </button>
          <button
            type="button"
            onClick={toggle}
            disabled={busy !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px] font-medium text-muted-foreground disabled:opacity-60"
          >
            {state.status === 'disabled' ? <ShieldCheck className="h-3 w-3" /> : <ShieldOff className="h-3 w-3" />}
            {state.status === 'disabled' ? t('settings.guardian.enable') : t('settings.guardian.disable')}
          </button>
        </div>
      </div>

      {once && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div dir={direction} className="w-full max-w-sm rounded-2xl bg-card p-4 shadow-xl">
            <h4 className="mb-1 text-sm font-bold text-foreground">{t('settings.guardian.onceTitle')}</h4>
            <p className="mb-3 text-[11px] text-muted-foreground">{t('settings.guardian.onceDesc')}</p>
            <div className="mb-2 rounded-lg border px-3 py-2">
              <p className="text-[10px] text-muted-foreground">{t('settings.guardian.code')}</p>
              <p className="font-mono text-sm font-semibold" dir="ltr">{once.code}</p>
            </div>
            <div className="mb-3 rounded-lg border px-3 py-2">
              <p className="text-[10px] text-muted-foreground">{t('settings.guardian.password')}</p>
              <p className="font-mono text-sm font-semibold" dir="ltr">{once.password}</p>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => copy(`${once.code} / ${once.password}`)}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px]"
              >
                <Copy className="h-3 w-3" /> {t('settings.guardian.copy')}
              </button>
              <button
                type="button"
                onClick={share}
                className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[11px]"
              >
                <Share2 className="h-3 w-3" /> {t('settings.guardian.share')}
              </button>
              <button
                type="button"
                onClick={() => setOnce(null)}
                className="inline-flex items-center justify-center rounded-lg bg-sky-600 px-3 py-1.5 text-[11px] font-medium text-white"
              >
                {t('settings.guardian.done')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

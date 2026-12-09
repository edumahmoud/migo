'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, RefreshCw, Search, ShieldCheck, ShieldOff } from 'lucide-react';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

/**
 * Admin «أولياء الأمور» tab: the guardian login of each student.
 *
 * A password can never appear here — only its hash is stored. The admin can
 * search by student name or code, see the delivery channel and last sign-in,
 * and rotate or disable the login.
 */
interface Row {
  student_id: string;
  student_name: string | null;
  student_code: string | null;
  login_code: string | null;
  status: string | null;
  delivered_channel: string | null;
  credentials_issued: boolean;
  last_login_at: string | null;
  login_count: number;
}

export default function AdminGuardiansSection() {
  const { t, direction } = useTranslations();
  const [rows, setRows] = useState<Row[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async (q: string) => {
    setLoading(true);
    try {
      const headers = await getCachedAuthHeaders();
      const res = await fetch(`/api/admin/guardians?q=${encodeURIComponent(q)}&limit=50`, { headers, cache: 'no-store' });
      const json = await res.json();
      if (json.success) setRows(json.guardians as Row[]);
      else toast.error(json.error || t('admin.guardians.loadFailed'));
    } catch {
      toast.error(t('admin.guardians.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load('');
  }, []);

  const act = async (row: Row, action: 'rotate' | 'toggle') => {
    setBusy(row.student_id);
    try {
      const headers = await getCachedAuthHeaders();
      const url = action === 'rotate' ? '/api/guardian/credentials/rotate' : '/api/guardian/credentials/disable';
      const body = action === 'rotate'
        ? { studentId: row.student_id, mode: row.credentials_issued ? 'rotate' : 'initial' }
        : { studentId: row.student_id, status: row.status === 'disabled' ? 'active' : 'disabled' };
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        toast.error(json.error || t('admin.guardians.actionFailed'));
        return;
      }
      toast.success(action === 'rotate' ? t('admin.guardians.rotated') : t('admin.guardians.statusChanged'));
      await load(query);
    } catch {
      toast.error(t('admin.guardians.actionFailed'));
    } finally {
      setBusy(null);
    }
  };

  const channelLabel = (c: string | null) =>
    c === 'telegram' ? t('settings.guardian.channelTelegram')
      : c === 'email' ? t('settings.guardian.channelEmail')
        : c === 'manual' ? t('settings.guardian.channelManual')
          : '—';

  return (
    <div dir={direction} className="space-y-4">
      <div>
        <h2 className="text-lg font-bold text-foreground">{t('admin.guardians.title')}</h2>
        <p className="text-xs text-muted-foreground">{t('admin.guardians.desc')}</p>
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load(query.trim());
        }}
        className="flex items-center gap-2"
      >
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground ltr:left-3 rtl:right-3" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('admin.guardians.searchPlaceholder')}
            className="w-full rounded-lg border bg-card py-2 text-sm ltr:pl-9 ltr:pr-3 rtl:pr-9 rtl:pl-3"
          />
        </div>
        <button type="submit" className="rounded-lg bg-sky-600 px-3 py-2 text-sm font-medium text-white">
          {t('common.search')}
        </button>
      </form>

      {loading ? (
        <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {t('common.loading')}
        </p>
      ) : rows.length === 0 ? (
        <p className="py-6 text-sm text-muted-foreground">{t('admin.guardians.empty')}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-2 text-start">{t('admin.guardians.student')}</th>
                <th className="px-3 py-2 text-start">{t('settings.guardian.code')}</th>
                <th className="px-3 py-2 text-start">{t('settings.guardian.status')}</th>
                <th className="px-3 py-2 text-start">{t('settings.guardian.channel')}</th>
                <th className="px-3 py-2 text-start">{t('settings.guardian.lastLogin')}</th>
                <th className="px-3 py-2 text-start">{t('admin.guardians.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.student_id} className="border-t">
                  <td className="px-3 py-2">
                    <p className="font-medium text-foreground">{r.student_name || '—'}</p>
                    <p className="font-mono text-[10px] text-muted-foreground">{r.student_code || '—'}</p>
                  </td>
                  <td className="px-3 py-2 font-mono" dir="ltr">{r.login_code || '—'}</td>
                  <td className="px-3 py-2">
                    {r.status === 'active' ? t('settings.guardian.active') : r.status === 'disabled' ? t('settings.guardian.inactive') : '—'}
                  </td>
                  <td className="px-3 py-2">{channelLabel(r.delivered_channel)}</td>
                  <td className="px-3 py-2">
                    {r.last_login_at ? new Date(r.last_login_at).toLocaleString() : t('settings.guardian.never')}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => act(r, 'rotate')}
                        disabled={busy === r.student_id}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-60"
                      >
                        <RefreshCw className="h-3 w-3" /> {t('settings.guardian.rotate')}
                      </button>
                      <button
                        type="button"
                        onClick={() => act(r, 'toggle')}
                        disabled={busy === r.student_id}
                        className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] disabled:opacity-60"
                      >
                        {r.status === 'disabled' ? <ShieldCheck className="h-3 w-3" /> : <ShieldOff className="h-3 w-3" />}
                        {r.status === 'disabled' ? t('settings.guardian.enable') : t('settings.guardian.disable')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { Loader2, MonitorSmartphone, ShieldCheck, LogOut } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { toast } from 'sonner';

/**
 * "أجهزتي" card: the student's signed-in devices.
 *
 * Talks to three routes, all of which skip the session-registry check so a
 * device can always see and drop its own sessions:
 *   GET  /api/auth/sessions                  list
 *   POST /api/auth/sessions/[id]/revoke      drop one (scope: local, this device stays)
 *   POST /api/auth/sessions/revoke-others    drop every other device
 */

interface SessionRow {
  id: string;
  label: string | null;
  deviceId: string | null;
  ip: string | null;
  lastActivity: string | null;
  isActive: boolean;
  current: boolean;
}

/** "قبل ٣ ساعات" — plain Arabic, no library. */
function since(iso: string | null): string {
  if (!iso) return 'غير معروف';
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 0) return 'الآن';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return 'الآن';
  if (minutes < 60) return `قبل ${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `قبل ${hours} ساعة`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'قبل يوم';
  if (days === 2) return 'قبل يومين';
  if (days < 11) return `قبل ${days} أيام`;
  return `قبل ${days} يومًا`;
}

/**
 * «أجهزتي» — where the account is open, and the way to close the other places.
 *
 * Simple on purpose: a list, which one is this device, and two buttons. Every action
 * ends a session on the server; nothing here trusts the browser's own state.
 */
export default function MyDevicesCard() {
  const [rows, setRows] = useState<SessionRow[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/auth/sessions', { headers });
      if (!res.ok) {
        setRows([]);
        return;
      }
      const body = await res.json();
      setRows(Array.isArray(body?.sessions) ? body.sessions : []);
    } catch {
      setRows([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const endOne = async (id: string) => {
    setBusy(id);
    try {
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const res = await fetch(`/api/auth/sessions/${encodeURIComponent(id)}/revoke`, {
        method: 'POST',
        headers,
      });
      if (res.ok) {
        toast.success('تم إنهاء الجلسة');
        await load();
      } else {
        toast.error('تعذّر إنهاء الجلسة، حاول مرة أخرى');
      }
    } catch {
      toast.error('تعذّر إنهاء الجلسة، حاول مرة أخرى');
    } finally {
      setBusy(null);
    }
  };

  const endOthers = async () => {
    setBusy('others');
    try {
      const { getCachedAuthHeaders } = await import('@/lib/client-auth');
      const headers = await getCachedAuthHeaders();
      const res = await fetch('/api/auth/sessions/revoke-others', { method: 'POST', headers });
      if (res.ok) {
        const body = await res.json().catch(() => ({}));
        toast.success(
          Number(body?.ended) > 0
            ? `تم إنهاء ${body.ended} جلسة أخرى`
            : 'لا توجد جلسات أخرى مفتوحة',
        );
        await load();
      } else {
        toast.error('تعذّر إنهاء الجلسات، حاول مرة أخرى');
      }
    } catch {
      toast.error('تعذّر إنهاء الجلسات، حاول مرة أخرى');
    } finally {
      setBusy(null);
    }
  };

  const active = (rows ?? []).filter((r) => r.isActive);
  const others = active.filter((r) => !r.current);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <MonitorSmartphone className="h-5 w-5 text-primary" />
          أجهزتي
        </CardTitle>
        <CardDescription>
          الأماكن المفتوح عليها حسابك الآن. لو شفت جهازًا لا تعرفه، أنهِ جلسته وغيّر كلمة المرور.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows === null ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            جارٍ التحميل…
          </div>
        ) : active.length === 0 ? (
          <p className="text-sm text-muted-foreground">لا توجد جلسات مفتوحة الآن.</p>
        ) : (
          <ul className="space-y-2">
            {active.map((row) => (
              <li
                key={row.id}
                className="flex items-center justify-between gap-3 rounded-lg border p-3"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-medium">
                      {row.label || 'جهاز غير معروف'}
                    </span>
                    {row.current && (
                      <Badge variant="secondary" className="shrink-0 text-xs">
                        هذا الجهاز
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    آخر نشاط {since(row.lastActivity)}
                  </p>
                </div>
                {!row.current && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => endOne(row.id)}
                  >
                    {busy === row.id ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <>
                        <LogOut className="ml-1 h-4 w-4" />
                        إنهاء
                      </>
                    )}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}

        {others.length > 0 && (
          <Button variant="outline" className="w-full" disabled={busy !== null} onClick={endOthers}>
            {busy === 'others' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <>
                <ShieldCheck className="ml-1 h-4 w-4" />
                إنهاء كل الجلسات الأخرى
              </>
            )}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

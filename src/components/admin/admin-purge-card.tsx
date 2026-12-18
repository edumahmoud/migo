'use client';

/**
 * AdminPurgeCard — the governed purge of the financial records.
 *
 * One screen for the chain that has to go together: payment attempts, refunds, requests,
 * order fees, payments, orders, financial events, the ledger, the gateway fee rows and the
 * audit events. The order is not chosen here: the database computes it from the live
 * foreign-key graph, and the whole delete runs in one transaction with the append-only
 * triggers off and back on.
 *
 * What the admin sees before anything happens: the delete order, the rows per table, the
 * total, and any table outside the set that would block the delete. Then the backup is
 * written, then the delete runs.
 */

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, Database, Download, Loader2, Play, ShieldAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';

interface DryRun {
  dry_run: boolean;
  order: string[];
  counts: Record<string, number>;
  total_rows: number;
  outside_tables: string[];
}

const L = {
  ar: {
    title: 'حذف السجلات المالية',
    desc: 'حذف الطلبات والمدفوعات والسجل المالي والأحداث والتدقيق في عملية واحدة. الترتيب يُحسب من قاعدة البيانات، والحذف لا يتم إلا إذا نجح كله.',
    pick: 'اختر ما سيُحذف',
    dryRun: 'معاينة (بدون حذف)',
    order: 'ترتيب الحذف',
    counts: 'عدد الصفوف',
    total: 'الإجمالي',
    outside: 'جداول خارج المجموعة تمنع الحذف',
    outsideNone: 'لا شيء يمنع الحذف',
    confirmHint: 'اكتب DELETE للتأكيد ثم اضغط تنفيذ الحذف.',
    execute: 'تنفيذ الحذف',
    backup: 'تنزيل النسخة الاحتياطية',
    done: 'تم الحذف وسُجّل في سجل الحذف',
    nothing: 'اختر جدولاً واحداً على الأقل',
    rows: 'صف',
  },
  en: {
    title: 'Purge the financial records',
    desc: 'Orders, payments, the ledger, the events and the audit trail, in one operation. The order comes from the database, and nothing is deleted unless all of it succeeds.',
    pick: 'What will be deleted',
    dryRun: 'Preview (deletes nothing)',
    order: 'Delete order',
    counts: 'Rows per table',
    total: 'Total',
    outside: 'Tables outside the set that would block it',
    outsideNone: 'Nothing blocks it',
    confirmHint: 'Type DELETE to confirm, then run the purge.',
    execute: 'Run the purge',
    backup: 'Download the backup',
    done: 'Deleted, and the purge was recorded',
    nothing: 'Select at least one table',
    rows: 'rows',
  },
} as const;

export default function AdminPurgeCard({ token }: { token: string }) {
  const { locale } = useTranslations();
  const l = L[locale === 'ar' ? 'ar' : 'en'];

  const [allowed, setAllowed] = useState<string[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [dry, setDry] = useState<DryRun | null>(null);
  const [busy, setBusy] = useState<'preview' | 'run' | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [backupId, setBackupId] = useState<string | null>(null);

  const headers = useCallback(async () => ({ ...await getCachedAuthHeaders(), 'x-destruct-token': token }), [token]);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/admin/data-management/purge', { headers: await headers() });
        const json = await res.json();
        if (json.success) setAllowed(json.allowed ?? []);
      } catch {
        /* the card simply stays empty */
      }
    })();
  }, [headers, token]);

  const toggle = (t: string) => {
    setDry(null);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t); else next.add(t);
      return next;
    });
  };

  const preview = async () => {
    if (selected.size === 0) { toast.error(l.nothing); return; }
    setBusy('preview');
    try {
      const res = await fetch(`/api/admin/data-management/purge?tables=${[...selected].join(',')}`, { headers: await headers() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || l.nothing); return; }
      setDry(json.dry_run as DryRun);
    } catch {
      toast.error(l.nothing);
    } finally {
      setBusy(null);
    }
  };

  const run = async () => {
    if (!dry) { toast.error(l.dryRun); return; }
    setBusy('run');
    try {
      const res = await fetch('/api/admin/data-management/purge', {
        method: 'POST',
        headers: await headers(),
        body: JSON.stringify({ tables: [...selected], confirmation, expected_total: dry.total_rows }),
      });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || l.nothing); return; }
      setBackupId(json.backup_id ?? null);
      setDry(json.result as DryRun);
      setConfirmation('');
      toast.success(l.done);
    } catch {
      toast.error(l.nothing);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card className="border-rose-200 dark:border-rose-900/40">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <ShieldAlert className="h-4 w-4 text-rose-600" />
          {l.title}
        </CardTitle>
        <p className="text-xs text-muted-foreground">{l.desc}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">{l.pick}</p>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {allowed.map((t) => (
              <label key={t} className="flex items-center gap-2 text-xs">
                <Checkbox checked={selected.has(t)} onCheckedChange={() => toggle(t)} />
                <span className="font-mono" dir="ltr">{t}</span>
              </label>
            ))}
          </div>
        </div>

        <Button size="sm" variant="outline" className="h-8 text-xs" onClick={preview} disabled={busy !== null}>
          {busy === 'preview' ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : <Play className="h-3.5 w-3.5 me-1" />}
          {l.dryRun}
        </Button>

        {dry && (
          <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-semibold">{l.order}</p>
              <Badge variant="secondary" className="text-[10px]">
                {l.total}: {dry.total_rows} {l.rows}
              </Badge>
            </div>
            <ol className="space-y-0.5">
              {dry.order.map((t, i) => (
                <li key={t} className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="text-muted-foreground">{i + 1}.</span>
                  <span className="flex-1 font-mono" dir="ltr">{t}</span>
                  <span className="tabular-nums">{dry.counts[t] ?? 0}</span>
                </li>
              ))}
            </ol>
            <div className="flex items-start gap-1.5 border-t pt-2 text-[11px]">
              <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0 text-amber-600" />
              <span>
                {l.outside}:{' '}
                {dry.outside_tables.length === 0
                  ? l.outsideNone
                  : <span className="font-mono" dir="ltr">{dry.outside_tables.join(', ')}</span>}
              </span>
            </div>
          </div>
        )}

        {backupId && (
          <Button size="sm" variant="outline" className="h-8 text-xs" asChild>
            <a href={`/api/admin/data-management/purge/backup/${backupId}`}>
              <Download className="h-3.5 w-3.5 me-1" />
              {l.backup}
            </a>
          </Button>
        )}

        {dry && !dry.dry_run && (
          <p className="text-xs text-emerald-700 dark:text-emerald-300">
            {l.done} — {dry.total_rows} {l.rows}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2 border-t pt-2">
          <Input
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            placeholder="DELETE"
            className="h-8 w-32 text-xs font-mono"
            dir="ltr"
          />
          <Button
            size="sm"
            variant="destructive"
            className="h-8 text-xs"
            onClick={run}
            disabled={busy !== null || confirmation !== 'DELETE' || !dry || dry.total_rows < 0}
          >
            {busy === 'run' ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : <Database className="h-3.5 w-3.5 me-1" />}
            {l.execute}
          </Button>
          <span className="text-[11px] text-muted-foreground">{l.confirmHint}</span>
        </div>
      </CardContent>
    </Card>
  );
}

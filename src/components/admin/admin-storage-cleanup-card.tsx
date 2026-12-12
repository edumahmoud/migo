'use client';

/**
 * AdminStorageCleanupCard — the storage half of إدارة البيانات.
 *
 * Deleting database rows leaves the files themselves in their storage buckets,
 * where they still count against the plan. This card lists every bucket with
 * what it holds and its size, and lets the superadmin clear a bucket or the
 * whole storage so the space goes back to zero.
 *
 * It sits behind the same lock as the row wipe: a valid destruct token from the
 * parent section, the destruct password re-entered here, and the typed DELETE
 * confirmation. Files only — database rows are untouched.
 */

import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, HardDrive, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useConfirmDialog } from '@/hooks/use-confirm-dialog';
import { useTranslations } from '@/i18n/use-translations';

interface StorageObjectInfo {
  bucket: string;
  path: string;
  size: number;
  updatedAt: string | null;
  mimeType: string | null;
}

interface StorageBucketInfo {
  name: string;
  isPublic: boolean;
  count: number;
  bytes: number;
  objects: StorageObjectInfo[];
  truncated: boolean;
  error?: string;
}

interface StorageInventory {
  buckets: StorageBucketInfo[];
  totalBytes: number;
  totalCount: number;
  truncated: boolean;
}

function formatSize(bytes: number): string {
  if (!bytes) return '0 KB';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  const digits = unit === 0 ? 0 : value >= 100 ? 0 : value >= 10 ? 1 : 2;
  return `${value.toFixed(digits)} ${units[unit]}`;
}

function formatCount(count: number): string {
  return count.toLocaleString('en-US');
}

export default function AdminStorageCleanupCard({ token }: { token: string }) {
  const { t, direction } = useTranslations();
  const { confirmDialog, confirm } = useConfirmDialog();
  const [inventory, setInventory] = useState<StorageInventory | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [openBucket, setOpenBucket] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch('/api/admin/destruct/storage', {
        headers: { ...(await getCachedAuthHeaders()), 'x-destruct-token': token },
      });
      const json = await res.json();
      if (json.success) {
        setInventory({
          buckets: json.buckets ?? [],
          totalBytes: json.totalBytes ?? 0,
          totalCount: json.totalCount ?? 0,
          truncated: !!json.truncated,
        });
      } else {
        setLoadError(json.error || t('dataManagement.storage.loadFailed'));
      }
    } catch {
      setLoadError(t('dataManagement.storage.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [token, t]);

  useEffect(() => { load(); }, [load]);

  const runDelete = async (scope: 'objects' | 'bucket' | 'all', bucket?: string) => {
    if (!password) {
      toast.error(t('dataManagement.storage.passwordRequired'));
      return;
    }
    const target = bucket ? inventory?.buckets.find((b) => b.name === bucket) : null;
    const count = scope === 'all' ? inventory?.totalCount ?? 0 : target?.count ?? 0;
    const size = formatSize(scope === 'all' ? inventory?.totalBytes ?? 0 : target?.bytes ?? 0);

    const ok = await confirm({
      title: scope === 'all'
        ? t('dataManagement.storage.deleteAllTitle')
        : t('dataManagement.storage.deleteBucketTitle', { bucket: bucket ?? '' }),
      description: scope === 'all'
        ? t('dataManagement.storage.deleteAllDesc', { count, size })
        : t('dataManagement.storage.deleteBucketDesc', { bucket: bucket ?? '', count, size }),
      requireText: 'DELETE',
      confirmLabel: t('dataManagement.storage.delete'),
      cancelLabel: t('common.cancel'),
      variant: 'destructive',
    });
    if (!ok) return;

    setBusyKey(scope === 'all' ? '__all__' : bucket ?? '__all__');
    try {
      const res = await fetch('/api/admin/destruct/storage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(await getCachedAuthHeaders()),
          'x-destruct-token': token,
        },
        body: JSON.stringify({ password, token, confirmation: 'DELETE', scope, bucket }),
      });
      const json = await res.json();
      if (json.success) {
        toast.success(t('dataManagement.storage.deleted', {
          count: formatCount(json.deleted ?? 0),
          size: formatSize(json.freedBytes ?? 0),
        }));
        const failures: string[] = Array.isArray(json.errors) ? json.errors : [];
        if (failures.length > 0) toast.error(failures[0]);
        await load();
      } else {
        toast.error(json.error || t('dataManagement.storage.deleteFailed'));
      }
    } catch {
      toast.error(t('dataManagement.storage.deleteFailed'));
    } finally {
      setBusyKey(null);
    }
  };

  const isEmpty = !!inventory && inventory.totalCount === 0;

  return (
    <Card dir={direction}>
      {confirmDialog}
      <CardHeader>
        <CardTitle className="text-sm flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-sky-600 dark:text-foreground" />
          {t('dataManagement.storage.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">{t('dataManagement.storage.subtitle')}</p>

        {loading ? (
          <div className="flex items-center justify-center py-6">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
          </div>
        ) : loadError ? (
          <div className="rounded-md border border-rose-200 bg-rose-50 p-3 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4" />
              <span>{loadError}</span>
            </div>
            <Button size="sm" variant="outline" className="mt-2" onClick={load}>
              <RefreshCw className="h-3 w-3 me-1" />
              {t('dataManagement.storage.refresh')}
            </Button>
          </div>
        ) : inventory ? (
          <>
            <div className="flex items-center justify-between gap-2 rounded-lg border p-3">
              <div className="min-w-0">
                <div className="text-sm font-medium">
                  {t('dataManagement.storage.usedSpace', {
                    size: formatSize(inventory.totalBytes),
                    count: formatCount(inventory.totalCount),
                  })}
                </div>
                <div className="text-[11px] text-muted-foreground mt-0.5">
                  {t('dataManagement.storage.filesOnlyNote')}
                </div>
              </div>
              <Button size="sm" variant="outline" onClick={load} disabled={loading}>
                <RefreshCw className="h-3.5 w-3.5 me-1" />
                {t('dataManagement.storage.refresh')}
              </Button>
            </div>

            {isEmpty ? (
              <div className="rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground">
                {t('dataManagement.storage.empty')}
              </div>
            ) : (
              <div className="space-y-2">
                {inventory.buckets.map((bucket) => {
                  const open = openBucket === bucket.name;
                  return (
                    <div key={bucket.name} className="rounded-lg border">
                      <div className="flex flex-wrap items-center gap-2 p-3">
                        <button
                          type="button"
                          onClick={() => setOpenBucket(open ? null : bucket.name)}
                          className="flex flex-1 items-center gap-2 text-start min-w-0"
                        >
                          {open ? <ChevronUp className="h-4 w-4 shrink-0" /> : <ChevronDown className="h-4 w-4 shrink-0" />}
                          <span className="font-mono text-xs truncate">{bucket.name}</span>
                          <Badge variant="secondary" className="text-[10px] shrink-0">
                            {t('dataManagement.storage.fileCount', { count: formatCount(bucket.count) })}
                          </Badge>
                          <Badge variant="outline" className="text-[10px] shrink-0">{formatSize(bucket.bytes)}</Badge>
                          <Badge variant="outline" className="text-[10px] shrink-0">
                            {bucket.isPublic ? t('dataManagement.storage.publicBucket') : t('dataManagement.storage.privateBucket')}
                          </Badge>
                        </button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="text-rose-600 border-rose-200 hover:bg-rose-50 dark:text-rose-300 dark:border-rose-500/30"
                          disabled={busyKey !== null || bucket.count === 0 || !password}
                          onClick={() => runDelete('bucket', bucket.name)}
                        >
                          {busyKey === bucket.name ? <Loader2 className="h-3.5 w-3.5 me-1 animate-spin" /> : <Trash2 className="h-3.5 w-3.5 me-1" />}
                          {t('dataManagement.storage.deleteBucket')}
                        </Button>
                      </div>
                      {open && (
                        <div className="border-t p-3 space-y-1">
                          {bucket.error && (
                            <p className="text-[11px] text-rose-600 dark:text-rose-300">{bucket.error}</p>
                          )}
                          {bucket.objects.length === 0 ? (
                            <p className="text-[11px] text-muted-foreground">{t('dataManagement.storage.empty')}</p>
                          ) : (
                            bucket.objects.map((object) => (
                              <div key={object.path} className="flex items-center justify-between gap-2 text-[11px]">
                                <span className="font-mono truncate" dir="ltr">{object.path}</span>
                                <span className="text-muted-foreground shrink-0">{formatSize(object.size)}</span>
                              </div>
                            ))
                          )}
                          {bucket.truncated && (
                            <p className="text-[11px] text-muted-foreground pt-1">
                              {t('dataManagement.storage.truncated', { count: formatCount(bucket.objects.length) })}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {!isEmpty && (
              <div className="border-t pt-3 space-y-3">
                <div className="space-y-1.5">
                  <Label className="text-sm">{t('dataManagement.storage.passwordLabel')}</Label>
                  <Input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t('dataManagement.passwordPlaceholder')}
                    dir="ltr"
                  />
                </div>
                <Button
                  onClick={() => runDelete('all')}
                  disabled={busyKey !== null || !password}
                  className="w-full bg-rose-600 hover:bg-rose-700 text-white dark:bg-rose-500/20 dark:backdrop-blur-md dark:border dark:border-rose-500/30 dark:text-rose-300"
                >
                  {busyKey === '__all__' ? <Loader2 className="h-4 w-4 me-1 animate-spin" /> : <Trash2 className="h-4 w-4 me-1" />}
                  {t('dataManagement.storage.deleteAll')}
                </Button>
              </div>
            )}
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

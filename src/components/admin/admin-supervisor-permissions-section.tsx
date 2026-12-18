'use client';

/**
 * AdminSupervisorPermissionsSection — the superadmin decides, per admin («مشرف»), what that
 * person may see and do. One checkbox per capability, grouped, saved per admin.
 *
 * An admin with no rows at all holds everything: that is the default, and this screen says so
 * instead of showing an empty list. The moment a set is saved those rows are the whole answer,
 * and the same capability names are what the server routes ask for, so unticking a box removes
 * the ability, not just the button.
 */

import { useCallback, useEffect, useState } from 'react';
import { Loader2, Save, ShieldCheck, UserCog } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { getCachedAuthHeaders } from '@/lib/client-auth';
import { useTranslations } from '@/i18n/use-translations';
import { CAPABILITIES, GROUP_LABELS, type CapabilityGroup } from '@/lib/permissions/capabilities';

interface SupervisorRow {
  id: string;
  name: string | null;
  email: string | null;
  account_status: string | null;
  student_code: string | null;
  admin_code?: string | null;
  capabilities: string[];
  full_access?: boolean;
}

const L = {
  ar: {
    title: 'صلاحيات المشرفين',
    desc: 'كل ما يفعله المشرف يجب أن يُمنح له هنا أولًا. ما لا تختاره غير مسموح به، ويُرفض على الخادم أيضًا.',
    none: 'لا يوجد مشرفون بعد. أنشئ حسابًا بدور «مشرف» من صفحة المستخدمين ليظهر هنا.',
    save: 'حفظ الصلاحيات',
    saved: 'تم حفظ الصلاحيات',
    pick: 'اختر المشرف',
    count: 'صلاحية',
    pick_hint: 'اختر مشرفًا لعرض صلاحياته',
    list_title: 'المشرفون وصلاحياتهم',
    col_supervisor: 'المشرف',
    col_caps: 'الصلاحيات الممنوحة',
    col_edit: 'تعديل',
    edit: 'تعديل الصلاحيات',
    none_granted: 'لا شيء ممنوح',
    full_access: 'كل الصلاحيات (افتراضي)',
    full_access_hint: 'هذا المشرف بلا صفوف صلاحيات، فيملك كل شيء كما كان قبل هذه الشاشة. أول حفظ يقصره على ما تختاره.',
    code: 'كود الدخول',
    code_hint: 'كود الحساب الحالي ببادئة دوره (A- للمشرف، T- للمعلم، S- للطالب). الكود القديم يظل مقبولًا عند الدخول.',
    select_all: 'اختيار الكل',
    clear_all: 'إلغاء الكل',
    group_all: 'الكل',
    group_none: 'لا شيء',
  },
  en: {
    title: 'Supervisor permissions',
    desc: 'Everything a supervisor does has to be granted here first. Anything you do not tick is refused, including on the server.',
    none: 'No supervisors yet. Create an account with the supervisor role from the users screen and it appears here.',
    save: 'Save permissions',
    saved: 'Permissions saved',
    pick: 'Choose a supervisor',
    count: 'granted',
    pick_hint: 'Choose a supervisor to see their permissions',
    list_title: 'Supervisors and what each holds',
    col_supervisor: 'Supervisor',
    col_caps: 'Granted capabilities',
    col_edit: 'Edit',
    edit: 'Edit permissions',
    none_granted: 'Nothing granted',
    full_access: 'All capabilities (default)',
    full_access_hint: 'This admin has no capability rows, so they hold everything, as before this screen. The first save narrows them to what you tick.',
    code: 'Login code',
    code_hint: 'The account code for the current role (A- supervisor, T- teacher, S- student). The old code still signs in.',
    select_all: 'Select all',
    clear_all: 'Clear all',
    group_all: 'All',
    group_none: 'None',
  },
} as const;

const GROUPS: CapabilityGroup[] = ['oversight', 'people', 'teaching', 'money', 'platform'];

export default function AdminSupervisorPermissionsSection() {
  const { locale } = useTranslations();
  const l = L[locale === 'ar' ? 'ar' : 'en'];

  const [rows, setRows] = useState<SupervisorRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const headers = useCallback(async () => getCachedAuthHeaders(), []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/admin/supervisor-capabilities', { headers: await headers() });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || l.desc); return; }
      const list = (json.supervisors ?? []) as SupervisorRow[];
      setRows(list);
      if (list.length > 0) {
        const first = list[0];
        setSelectedId((prev) => prev ?? first.id);
        setDraft(new Set((list.find((r) => r.id === (selectedId ?? first.id)) ?? first).capabilities));
      }
    } catch {
      toast.error(l.desc);
    } finally {
      setLoading(false);
    }
  }, [headers, l.desc, selectedId]);

  useEffect(() => { void load(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const pick = (row: SupervisorRow) => {
    setSelectedId(row.id);
    setDraft(new Set(row.capabilities));
  };

  const toggle = (key: string) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  const save = async () => {
    if (!selectedId) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/supervisor-capabilities', {
        method: 'PUT',
        headers: await headers(),
        body: JSON.stringify({ userId: selectedId, capabilities: [...draft] }),
      });
      const json = await res.json();
      if (!json.success) { toast.error(json.error || l.save); return; }
      setRows((prev) => prev.map((r) => (r.id === selectedId ? { ...r, capabilities: json.capabilities as string[] } : r)));
      toast.success(l.saved);
    } catch {
      toast.error(l.save);
    } finally {
      setSaving(false);
    }
  };

  const current = rows.find((r) => r.id === selectedId) ?? null;

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm font-semibold">
          <UserCog className="h-4 w-4 text-sky-700 dark:text-foreground" />
          {l.title}
        </CardTitle>
        <p className="text-xs text-muted-foreground">{l.desc}</p>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <div className="flex items-center justify-center py-6"><Loader2 className="h-5 w-5 animate-spin" /></div>
        ) : rows.length === 0 ? (
          <p className="text-xs text-muted-foreground">{l.none}</p>
        ) : (
          <>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-[11px] text-muted-foreground">
                  <tr>
                    <th className="p-2 text-start font-semibold">{l.col_supervisor}</th>
                    <th className="p-2 text-start font-semibold">{l.col_caps}</th>
                    <th className="p-2 text-start font-semibold">{l.col_edit}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const held = CAPABILITIES.filter((c) => r.capabilities.includes(c.key));
                    return (
                      <tr key={r.id} className={`border-t align-top ${r.id === selectedId ? 'bg-sky-50/60 dark:bg-muted/20' : ''}`}>
                        <td className="p-2">
                          <span className="block font-medium">{r.name ?? r.email ?? r.id}</span>
                          <span className="block text-[10px] text-muted-foreground">{r.email}</span>
                          {(r.admin_code ?? r.student_code) ? (
                            <span className="block text-[10px] text-muted-foreground" title={l.code_hint}>
                              {l.code}: <span className="font-mono">{r.admin_code ?? r.student_code}</span>
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">
                          {r.full_access ? (
                            <Badge variant="secondary" className="text-[10px]">{l.full_access}</Badge>
                          ) : held.length === 0 ? (
                            <span className="text-[11px] text-muted-foreground">{l.none_granted}</span>
                          ) : (
                            <span className="flex flex-wrap gap-1">
                              {held.map((c) => (
                                <Badge key={c.key} variant="secondary" className="text-[10px]">
                                  {locale === 'ar' ? c.labelAr : c.labelEn}
                                </Badge>
                              ))}
                              <span className="text-[10px] text-muted-foreground">({held.length} {l.count})</span>
                            </span>
                          )}
                        </td>
                        <td className="p-2">
                          <Button
                            size="sm"
                            variant={r.id === selectedId ? 'default' : 'outline'}
                            className="h-7 text-[11px]"
                            onClick={() => pick(r)}
                          >
                            {l.edit}
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {current && (
              <div className="space-y-3 rounded-md border bg-muted/30 p-2.5">
                {current.full_access ? (
                  <p className="rounded border border-sky-200 bg-sky-50 p-2 text-[11px] text-sky-900 dark:border-sky-900 dark:bg-muted/40 dark:text-foreground">
                    {l.full_access_hint}
                  </p>
                ) : null}
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => setDraft(new Set(CAPABILITIES.map((c) => c.key)))}
                  >
                    {l.select_all}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => setDraft(new Set())}
                  >
                    {l.clear_all}
                  </Button>
                </div>
                {GROUPS.map((group) => {
                  const items = CAPABILITIES.filter((c) => c.group === group);
                  if (items.length === 0) return null;
                  return (
                    <div key={group}>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <p className="text-[11px] font-semibold text-muted-foreground">
                          {GROUP_LABELS[group][locale === 'ar' ? 'ar' : 'en']}
                        </p>
                        <span className="flex items-center gap-1">
                          <button
                            type="button"
                            className="text-[10px] font-medium text-sky-700 hover:underline dark:text-foreground/80"
                            onClick={() =>
                              setDraft((prev) => {
                                const next = new Set(prev);
                                for (const cap of items) next.add(cap.key);
                                return next;
                              })
                            }
                          >
                            {l.group_all}
                          </button>
                          <span className="text-[10px] text-muted-foreground">·</span>
                          <button
                            type="button"
                            className="text-[10px] font-medium text-muted-foreground hover:underline"
                            onClick={() =>
                              setDraft((prev) => {
                                const next = new Set(prev);
                                for (const cap of items) next.delete(cap.key);
                                return next;
                              })
                            }
                          >
                            {l.group_none}
                          </button>
                        </span>
                      </div>
                      <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                        {items.map((cap) => (
                          <label key={cap.key} className="flex items-start gap-2 text-xs">
                            <Checkbox
                              checked={draft.has(cap.key)}
                              onCheckedChange={() => toggle(cap.key)}
                              className="mt-0.5"
                            />
                            <span className="min-w-0">
                              <span className="block">{locale === 'ar' ? cap.labelAr : cap.labelEn}</span>
                              {cap.hintAr && locale === 'ar' ? (
                                <span className="block text-[10px] text-muted-foreground">{cap.hintAr}</span>
                              ) : null}
                            </span>
                          </label>
                        ))}
                      </div>
                    </div>
                  );
                })}

                <div className="flex items-center gap-2 border-t pt-2">
                  <Button size="sm" className="h-8 text-xs" onClick={save} disabled={saving}>
                    {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1" /> : <Save className="h-3.5 w-3.5 me-1" />}
                    {l.save}
                  </Button>
                  <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <ShieldCheck className="h-3 w-3" />
                    {draft.size} {l.count}
                  </span>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

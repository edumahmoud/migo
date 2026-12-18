import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireSuperAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { recordAuditEvent, resolveAuditActor } from '@/lib/audit/record';
import {
  CAPABILITIES,
  DEFAULT_ADMIN_CAPABILITIES,
  isKnownCapability,
  resolveAdminCapabilities,
} from '@/lib/permissions/capabilities';

/**
 * GET  /api/admin/supervisor-capabilities        → the admins («المشرفون») and what each holds
 * GET  ?userId=…                                  → one admin's granted capabilities
 * PUT  { userId, capabilities: string[] }         → replace that admin's set
 *
 * A «مشرف» is an admin, so the people this screen governs are the users whose role is admin.
 * An admin with no rows holds everything (full_access); once rows exist they are the whole
 * answer. Superadmin only: an admin cannot widen their own permissions, and the superadmin is
 * never gated, so they are not a target here. Every save writes one audit event.
 */

const listAdmins = async () => {
  const { data, error } = await supabaseServer
    .from('users')
    .select('id, name, email, role, account_status, student_code, admin_code')
    .eq('role', 'admin')
    .order('name', { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []) as Array<{ id: string; name: string | null; email: string | null; role: string; account_status: string | null; student_code: string | null; admin_code: string | null }>;
};

const grantsFor = async (userIds: string[]) => {
  const out = new Map<string, string[]>();
  if (userIds.length === 0) return out;
  const { data } = await supabaseServer
    .from('supervisor_capabilities')
    .select('user_id, capability')
    .in('user_id', userIds);
  for (const row of (data ?? []) as Array<{ user_id: string; capability: string }>) {
    const list = out.get(row.user_id) ?? [];
    list.push(row.capability);
    out.set(row.user_id, list);
  }
  return out;
};

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  try {
    const userId = new URL(request.url).searchParams.get('userId');
    if (userId) {
      const { data } = await supabaseServer
        .from('supervisor_capabilities')
        .select('capability')
        .eq('user_id', userId);
      return NextResponse.json({
        success: true,
        capabilities: ((data ?? []) as { capability: string }[]).map((r) => r.capability),
      });
    }

    const admins = await listAdmins();
    const grants = await grantsFor(admins.map((a) => a.id));
    return NextResponse.json({
      success: true,
      capabilities: CAPABILITIES,
      default_capabilities: DEFAULT_ADMIN_CAPABILITIES,
      supervisors: admins.map((a) => {
        const rows = grants.get(a.id) ?? [];
        const held = resolveAdminCapabilities(rows);
        return { ...a, capabilities: held.capabilities, full_access: held.full_access, narrowed: !held.full_access };
      }),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'تعذّر تحميل الصلاحيات' },
      { status: 500 },
    );
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const { userId, capabilities } = body as { userId?: string; capabilities?: unknown };

  if (!userId || typeof userId !== 'string') {
    return NextResponse.json({ success: false, error: 'معرّف المستخدم مطلوب' }, { status: 400 });
  }
  if (!Array.isArray(capabilities)) {
    return NextResponse.json({ success: false, error: 'قائمة الصلاحيات مطلوبة' }, { status: 400 });
  }

  const { data: target } = await supabaseServer
    .from('users')
    .select('id, role, name, email')
    .eq('id', userId)
    .maybeSingle();
  const supervisor = target as { id: string; role: string; name: string | null; email: string | null } | null;
  if (!supervisor) return NextResponse.json({ success: false, error: 'المستخدم غير موجود' }, { status: 404 });
  if (supervisor.role !== 'admin') {
    // A superadmin is never gated, so narrowing one would be a lie; everyone else is not on
    // this screen at all.
    return NextResponse.json(
      { success: false, error: supervisor.role === 'superadmin' ? 'المدير الأعلى غير محدود بالصلاحيات' : 'هذا الحساب ليس مشرفًا' },
      { status: 400 },
    );
  }

  // Only known names are stored: a typo can never become a permission.
  const wanted = Array.from(new Set(capabilities.filter((c): c is string => typeof c === 'string' && isKnownCapability(c))));

  // What the supervisor holds now, so the audit entry can show the change, not just the result.
  const { data: beforeRows } = await supabaseServer
    .from('supervisor_capabilities')
    .select('capability')
    .eq('user_id', userId);
  const before = ((beforeRows ?? []) as { capability: string }[]).map((r) => r.capability).sort();
  const granted = wanted.filter((c) => !before.includes(c)).sort();
  const revoked = before.filter((c) => !wanted.includes(c)).sort();

  const { error: delErr } = await supabaseServer
    .from('supervisor_capabilities')
    .delete()
    .eq('user_id', userId);
  if (delErr) return NextResponse.json({ success: false, error: 'تعذّر حفظ الصلاحيات' }, { status: 500 });

  if (wanted.length > 0) {
    const { error: insErr } = await supabaseServer
      .from('supervisor_capabilities')
      .insert(wanted.map((capability) => ({ user_id: userId, capability, granted_by: auth.user.id })));
    if (insErr) return NextResponse.json({ success: false, error: 'تعذّر حفظ الصلاحيات' }, { status: 500 });
  }

  // One entry per save through the shared helper: who changed what, for whom, old and new side
  // by side. A failed log write never undoes the save.
  await recordAuditEvent({
    request,
    category: 'permissions',
    action: 'admin_capabilities.updated',
    actor: await resolveAuditActor(auth),
    target: { type: 'user', id: userId, label: supervisor.name ?? supervisor.email ?? userId },
    before: { capabilities: before },
    after: { capabilities: wanted },
    changedFields: ['capabilities'],
    reason: granted.length > 0 || revoked.length > 0 ? `granted ${granted.length}, revoked ${revoked.length}` : 'no change',
    metadata: { granted, revoked, admin_email: supervisor.email },
  });

  return NextResponse.json({ success: true, capabilities: wanted });
}

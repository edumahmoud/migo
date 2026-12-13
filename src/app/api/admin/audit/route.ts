import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireSuperAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { describeRequestDevice } from '@/lib/audit-context';
import { AUDIT_CATEGORIES, CATEGORY_ACTION_PATTERNS, categoryForAction, eventCategory, isAuditCategory, type AuditCategory } from '@/lib/audit/categories';

// Super-admin only. Lists, filters, exports and integrity-checks the audit log.
// Nothing here can change or delete an event: the table is append-only in the database.

const MAX_PAGE_SIZE = 100;
const EXPORT_LIMIT = 5000;

const clean = (s: string | null, max = 100): string => (s || '').replace(/[^\p{L}\p{N}@._+\- :]/gu, '').slice(0, max).trim();
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

// CSV cells that start with a formula character are prefixed so spreadsheets do not run them.
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return '"' + s.replace(/"/g, '""') + '"';
}

async function recordAdminAction(request: NextRequest, actor: { id: string; email?: string }, action: string, metadata: Record<string, unknown>) {
  await recordAuditEvent({
    request,
    category: 'system',
    action,
    actor: { id: actor.id, email: actor.email ?? null },
    target: { type: 'audit_events' },
    metadata,
  });
}

// A category matches the stored value, or an action code that belongs to it. Rows written before
// v313 carry a domain category, so filtering by "permissions" has to reach them too.
function applyCategoryFilter<T extends { eq: unknown }>(q: T, category: AuditCategory): T {
  const patterns = CATEGORY_ACTION_PATTERNS[category];
  const parts = [`category.eq.${category}`];
  for (const p of patterns) {
    parts.push(p.includes('%') ? `action.ilike.${p}` : `action.eq.${p}`);
  }
  return (q as unknown as { or: (expr: string) => T }).or(parts.join(','));
}

// The actor box takes a name, a login code or an email. Names and codes live on users, so they are
// resolved to ids first; the log itself only keeps the actor's id and the email as it was then.
async function actorIdMatches(value: string): Promise<string[]> {
  const term = value.replace(/[%_]/g, '');
  if (!term) return [];
  const { data } = await supabaseServer
    .from('users')
    .select('id')
    .or(`name.ilike.%${term}%,student_code.ilike.%${term}%,email.ilike.%${term}%`)
    .limit(50);
  return ((data ?? []) as { id: string }[]).map((r) => r.id);
}

/** The filter expression for the actor box: id, resolved ids, or the recorded email. */
async function actorFilter(value: string): Promise<string> {
  const parts = [`actor_email.ilike.%${value}%`];
  if (isUuid(value)) parts.push(`actor_id.eq.${value}`);
  const ids = await actorIdMatches(value);
  if (ids.length > 0) parts.push(`actor_id.in.(${ids.join(',')})`);
  return parts.join(',');
}

export async function GET(request: NextRequest) {
  const auth = await requireSuperAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const sp = request.nextUrl.searchParams;

  try {
    // ── integrity check ──
    if (sp.get('verify') === '1') {
      const { data, error } = await supabaseServer.rpc('audit_verify_chain');
      if (error) return NextResponse.json({ success: false, error: 'تعذر فحص السلامة' }, { status: 500 });
      const row = Array.isArray(data) ? data[0] : data;
      await recordAdminAction(request, auth.user, 'audit.integrity_checked', { ok: row?.ok, checked: row?.checked });
      return NextResponse.json({ success: true, integrity: row });
    }

    // ── summary cards ──
    if (sp.get('stats') === '1') {
      const since = new Date(Date.now() - 24 * 3600_000).toISOString();
      const c = (q: { count: number | null }) => q.count ?? 0;
      const [total, last24, crit24, failed24, newDev24] = await Promise.all([
        supabaseServer.from('audit_events').select('id', { count: 'exact', head: true }),
        supabaseServer.from('audit_events').select('id', { count: 'exact', head: true }).gte('occurred_at', since),
        supabaseServer.from('audit_events').select('id', { count: 'exact', head: true }).gte('occurred_at', since).eq('severity', 'critical'),
        supabaseServer.from('audit_events').select('id', { count: 'exact', head: true }).gte('occurred_at', since).eq('action', 'auth.login_failed'),
        supabaseServer.from('audit_events').select('id', { count: 'exact', head: true }).gte('occurred_at', since).eq('action', 'auth.login_success').eq('severity', 'notice'),
      ]);
      return NextResponse.json({
        success: true,
        stats: { total: c(total), last24h: c(last24), critical24h: c(crit24), failedLogins24h: c(failed24), newDeviceLogins24h: c(newDev24) },
      });
    }

    // ── counts per category, under the same filters the list uses ──
    if (sp.get('categories') === '1') {
      const filters = {
        outcome: clean(sp.get('outcome'), 20),
        severity: clean(sp.get('severity'), 20),
        action: clean(sp.get('action'), 60),
        actor: clean(sp.get('actor'), 120),
        target: clean(sp.get('target'), 120),
        ip: clean(sp.get('ip'), 64),
        deviceId: clean(sp.get('deviceId'), 80),
        text: clean(sp.get('q'), 120),
        from: sp.get('from'),
        to: sp.get('to'),
      };
      const base = async () => {
        let b = supabaseServer.from('audit_events').select('id', { count: 'exact', head: true });
        if (filters.outcome) b = b.eq('outcome', filters.outcome);
        if (filters.severity) b = b.eq('severity', filters.severity);
        if (filters.action) b = b.ilike('action', `%${filters.action}%`);
        if (filters.actor) b = b.or(await actorFilter(filters.actor));
        if (filters.target) b = b.or(`target_label.ilike.%${filters.target}%,target_id.ilike.%${filters.target}%`);
        if (filters.ip) b = b.ilike('ip_address', `${filters.ip}%`);
        if (filters.deviceId) b = b.eq('device_id', filters.deviceId);
        if (filters.text) b = b.or(`target_label.ilike.%${filters.text}%,action.ilike.%${filters.text}%,target_id.ilike.%${filters.text}%`);
        if (filters.from && !Number.isNaN(Date.parse(filters.from))) b = b.gte('occurred_at', new Date(filters.from).toISOString());
        if (filters.to && !Number.isNaN(Date.parse(filters.to))) b = b.lte('occurred_at', new Date(filters.to).toISOString());
        return b;
      };
      const results = await Promise.all(
        AUDIT_CATEGORIES.map(async (c) => {
          const { count } = await applyCategoryFilter(await base(), c.key);
          return { category: c.key, count: count ?? 0 };
        }),
      );
      const total = results.reduce((sum, r) => sum + r.count, 0);
      return NextResponse.json({ success: true, categories: results, total });
    }

    // ── list / export ──
    const isCsv = sp.get('format') === 'csv';
    const page = Math.max(1, parseInt(sp.get('page') || '1', 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(sp.get('pageSize') || '25', 10) || 25));

    let q = supabaseServer.from('audit_events').select('*', { count: 'exact' }).order('seq', { ascending: false });
    const category = clean(sp.get('category'), 30);
    const outcome = clean(sp.get('outcome'), 20);
    const severity = clean(sp.get('severity'), 20);
    const action = clean(sp.get('action'), 60);
    const actor = clean(sp.get('actor'), 120);
    const target = clean(sp.get('target'), 120);
    const ip = clean(sp.get('ip'), 64);
    const deviceId = clean(sp.get('deviceId'), 80);
    const text = clean(sp.get('q'), 120);
    const from = sp.get('from');
    const to = sp.get('to');
    if (category && isAuditCategory(category)) q = applyCategoryFilter(q, category);
    else if (category) q = q.eq('category', category);
    if (outcome) q = q.eq('outcome', outcome);
    if (severity) q = q.eq('severity', severity);
    if (action) q = q.ilike('action', `%${action}%`);
    if (actor) q = q.or(await actorFilter(actor));
    if (target) q = q.or(`target_label.ilike.%${target}%,target_id.ilike.%${target}%`);
    if (ip) q = q.ilike('ip_address', `${ip}%`);
    if (deviceId) q = q.eq('device_id', deviceId);
    if (text) q = q.or(`target_label.ilike.%${text}%,action.ilike.%${text}%,target_id.ilike.%${text}%`);
    if (from && !Number.isNaN(Date.parse(from))) q = q.gte('occurred_at', new Date(from).toISOString());
    if (to && !Number.isNaN(Date.parse(to))) q = q.lte('occurred_at', new Date(to).toISOString());

    q = isCsv ? q.range(0, EXPORT_LIMIT - 1) : q.range((page - 1) * pageSize, page * pageSize - 1);
    const { data, count, error } = await q;
    if (error) {
      console.error('[audit] list error:', error.message);
      return NextResponse.json({ success: false, error: 'تعذر تحميل السجل' }, { status: 500 });
    }
    const rows = data || [];

    // Add the actor's current name and role (the log itself keeps only id and email as they were).
    const ids = Array.from(new Set(rows.map((r) => r.actor_id).filter(Boolean))) as string[];
    const actors: Record<string, { name?: string; role?: string }> = {};
    if (ids.length) {
      const { data: us } = await supabaseServer.from('users').select('id,name,role').in('id', ids);
      for (const u of us || []) actors[u.id] = { name: u.name, role: u.role };
    }

    if (isCsv) {
      await recordAdminAction(request, auth.user, 'audit.exported', { rows: rows.length, filters: { category, outcome, severity, action, actor, ip, deviceId, text, from, to } });
      const cols = ['seq', 'occurred_at', 'severity', 'outcome', 'category', 'action', 'actor_id', 'actor_email', 'target_type', 'target_id', 'target_label', 'reason', 'ip_address', 'device_type', 'os_name', 'browser_name', 'device_id', 'client_type', 'mac_address', 'user_agent', 'changed_fields', 'before_data', 'after_data', 'metadata', 'row_hash'];
      const csvRows = rows.map((r) => ({ ...r, category: categoryForAction(r.action, r.category) }));
      const lines = [cols.join(',')].concat(csvRows.map((r) => cols.map((c) => csvCell((r as Record<string, unknown>)[c])).join(',')));
      return new NextResponse('\uFEFF' + lines.join('\r\n'), {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="audit-log-${new Date().toISOString().slice(0, 10)}.csv"`,
          'Cache-Control': 'no-store',
        },
      });
    }

    return NextResponse.json({
      success: true,
      events: rows.map((r) => ({
        ...r,
        category: eventCategory({ action: r.action, category: r.category }),
        stored_category: r.category,
        actor_name: r.actor_id ? actors[r.actor_id]?.name ?? null : null,
        actor_current_role: r.actor_id ? actors[r.actor_id]?.role ?? null : null,
      })),
      total: count ?? 0,
      page,
      pageSize,
    });
  } catch (e) {
    console.error('[audit] admin route error:', e);
    return NextResponse.json({ success: false, error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { recordAuditEvent } from '@/lib/audit/record';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

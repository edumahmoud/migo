import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireCapability, requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { verifyToken } from '../../destruct/verify/route';
import { recordAuditEvent, resolveAuditActor } from '@/lib/audit/record';

/**
 * The governed purge: emptying the financial chain from the admin screen instead of by hand.
 *
 * GET  ?tables=a,b,c   → dry run: the delete order, the rows per table, and any table
 *                        outside the set that would block it. Deletes nothing.
 * POST { tables, confirmation: 'DELETE', expected_total }
 *                      → writes the backup first, then runs the purge in one transaction,
 *                        then reports the counts and the purge record id.
 *
 * The order and the all-or-nothing behaviour come from the database function
 * (v311_governed_purge.sql); this route only holds the authority checks and the backup.
 */

const MAX_ROWS_PER_TABLE = 20000;

const allowedTables = async (): Promise<string[]> => {
  const { data, error } = await supabaseServer.rpc('purge_allowed_tables');
  if (error) return [];
  return ((data as string[] | null) ?? []).slice();
};


/** The destruct password unlocks this section; without its token nothing here answers. */
function lockedOut(request: NextRequest, userId: string) {
  const token = request.headers.get('x-destruct-token');
  if (!token || !verifyToken(token, userId)) {
    return NextResponse.json({ success: false, error: 'صلاحية الحذف منتهية أو غير صالحة' }, { status: 403 });
  }
  return null;
}

export async function GET(request: NextRequest) {
  const auth = await requireCapability(request, 'data.purge');
  if (!auth.success) return authErrorResponse(auth);
  const locked = lockedOut(request, auth.user.id);
  if (locked) return locked;

  const allowed = await allowedTables();
  if (allowed.length === 0) {
    return NextResponse.json({ success: false, error: 'تعذّر قراءة قائمة الجداول المسموح حذفها' }, { status: 500 });
  }

  const requested = (new URL(request.url).searchParams.get('tables') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (requested.length === 0) return NextResponse.json({ success: true, allowed, dry_run: null });

  const unknown = requested.filter((t) => !allowed.includes(t));
  if (unknown.length > 0) {
    return NextResponse.json({ success: false, error: `جداول غير مسموح حذفها: ${unknown.join(', ')}` }, { status: 400 });
  }

  const { data, error } = await supabaseServer.rpc('purge_tables', { p_tables: requested, p_dry_run: true });
  if (error) return NextResponse.json({ success: false, error: error.message }, { status: 500 });

  return NextResponse.json({ success: true, allowed, dry_run: data });
}

export async function POST(request: NextRequest) {
  const auth = await requireCapability(request, 'data.purge');
  if (!auth.success) return authErrorResponse(auth);
  const locked = lockedOut(request, auth.user.id);
  if (locked) return locked;

  let body: unknown;
  try { body = await request.json(); } catch {
    return NextResponse.json({ success: false, error: 'صيغة JSON غير صالحة' }, { status: 400 });
  }
  const { tables, confirmation, expected_total } = body as {
    tables?: string[]; confirmation?: string; expected_total?: number;
  };

  if (confirmation !== 'DELETE') {
    return NextResponse.json({ success: false, error: 'اكتب DELETE للتأكيد' }, { status: 400 });
  }
  if (!Array.isArray(tables) || tables.length === 0) {
    return NextResponse.json({ success: false, error: 'اختر جدولاً واحداً على الأقل' }, { status: 400 });
  }

  const allowed = await allowedTables();
  const unknown = tables.filter((t) => !allowed.includes(t));
  if (unknown.length > 0) {
    return NextResponse.json({ success: false, error: `جداول غير مسموح حذفها: ${unknown.join(', ')}` }, { status: 400 });
  }

  // Re-count right before deleting: what the admin confirmed must be what gets deleted.
  const { data: dry, error: dryErr } = await supabaseServer.rpc('purge_tables', { p_tables: tables, p_dry_run: true });
  if (dryErr) return NextResponse.json({ success: false, error: dryErr.message }, { status: 500 });
  const dryRun = dry as { order: string[]; counts: Record<string, number>; total_rows: number };
  if (expected_total != null && Number(expected_total) !== Number(dryRun.total_rows)) {
    return NextResponse.json({
      success: false,
      error: `الأرقام تغيّرت منذ المعاينة (كان ${expected_total} وأصبح ${dryRun.total_rows}). أعد المعاينة قبل الحذف.`,
    }, { status: 409 });
  }

  // ── The backup, written before anything is deleted ──
  const payload: Record<string, { rows: unknown[]; truncated: boolean }> = {};
  for (const table of dryRun.order) {
    const { data: rows, error } = await supabaseServer.from(table).select('*').limit(MAX_ROWS_PER_TABLE);
    if (error) {
      return NextResponse.json({ success: false, error: `تعذّر تجهيز نسخة احتياطية من ${table}: ${error.message}. لم يُحذف شيء.` }, { status: 500 });
    }
    payload[table] = { rows: rows ?? [], truncated: (rows ?? []).length >= MAX_ROWS_PER_TABLE };
  }
  const byteSize = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  const { data: backupRow, error: backupErr } = await supabaseServer
    .from('data_purge_backups')
    .insert({ actor_id: auth.user.id, tables: dryRun.order, payload, byte_size: byteSize })
    .select('id')
    .single();
  if (backupErr || !backupRow) {
    return NextResponse.json({ success: false, error: 'تعذّر حفظ النسخة الاحتياطية. لم يُحذف شيء.' }, { status: 500 });
  }
  const backupId = (backupRow as { id: string }).id;

  const { data: run, error: runErr } = await supabaseServer.rpc('purge_tables', {
    p_tables: tables,
    p_dry_run: false,
    p_actor: auth.user.id,
    p_actor_email: auth.user.email ?? null,
    p_backup_id: backupId,
  });
  if (runErr) {
    // The function is one transaction: nothing was deleted and every trigger is back on.
    return NextResponse.json({ success: false, error: `فشل الحذف ولم يتغيّر شيء: ${runErr.message}`, backup_id: backupId }, { status: 500 });
  }

  // A purge is the most destructive action in the product: it gets an entry like everything else,
  // naming the admin, the tables and the row count, and pointing at the backup it took first.
  await recordAuditEvent({
    request,
    category: 'deletion',
    action: 'data_purge.executed',
    severity: 'critical',
    actor: await resolveAuditActor(auth),
    target: { type: 'data_purge', id: backupId, label: tables.join(', ') },
    before: { tables, expected_total: expected_total ?? null },
    after: { result: run, backup_bytes: byteSize },
    changedFields: tables,
    reason: 'governed purge from data management',
  });

  return NextResponse.json({ success: true, result: run, backup_id: backupId, backup_bytes: byteSize });
}

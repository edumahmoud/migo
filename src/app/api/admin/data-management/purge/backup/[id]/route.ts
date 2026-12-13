import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

/**
 * GET /api/admin/data-management/purge/backup/[id]
 *
 * The rows a purge was about to delete, as a JSON file. Kept in the database so it
 * survives the purge itself.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  const { id } = await ctx.params;
  const { data, error } = await supabaseServer
    .from('data_purge_backups')
    .select('id, created_at, tables, payload, byte_size')
    .eq('id', id)
    .maybeSingle();

  if (error || !data) return NextResponse.json({ success: false, error: 'النسخة الاحتياطية غير موجودة' }, { status: 404 });

  const row = data as { id: string; created_at: string; tables: string[]; payload: unknown; byte_size: number };
  const body = JSON.stringify({ backup_id: row.id, created_at: row.created_at, tables: row.tables, data: row.payload }, null, 2);
  return new NextResponse(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="purge-backup-${row.id}.json"`,
    },
  });
}

import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';
import { adminAdjust, getBalance } from '@/lib/coins/service';

/**
 * Admin: grant (or correct) coins on one account by email or by any of the account codes.
 * Every grant writes one ledger row with the admin's id and a reason — it is money-adjacent,
 * so it is never silent.
 */
export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { identifier?: string; delta?: number; note?: string } = {};
  try { body = (await request.json()) as typeof body; } catch { /* handled below */ }

  const identifier = String(body.identifier ?? '').trim();
  const delta = Number(body.delta ?? 0);
  const note = String(body.note ?? '').trim();

  if (!identifier) return NextResponse.json({ success: false, error: 'اكتب الإيميل أو الكود' }, { status: 400 });
  if (!Number.isFinite(delta) || delta === 0) return NextResponse.json({ success: false, error: 'عدد الكوينز غير صالح' }, { status: 400 });
  if (note.length < 3) return NextResponse.json({ success: false, error: 'السبب مطلوب' }, { status: 400 });

  const isEmail = identifier.includes('@');
  const { data: userRow } = isEmail
    ? await supabaseServer.from('users').select('id, role').eq('email', identifier.toLowerCase()).maybeSingle()
    : await supabaseServer
        .from('users')
        .select('id, role')
        .or(`student_code.eq.${identifier},teacher_code.eq.${identifier},registration_code.eq.${identifier}`)
        .maybeSingle();

  const target = userRow as { id: string; role: string } | null;
  if (!target) return NextResponse.json({ success: false, error: 'الحساب غير موجود' }, { status: 404 });

  const result = await adminAdjust({
    userId: target.id,
    delta: Math.round(delta),
    adminId: auth.user.id,
    note,
    refKey: `admin:${randomUUID()}`,
  });
  if (!result.ok) return NextResponse.json({ success: false, error: result.error ?? 'تعذّر المنح' }, { status: 400 });

  return NextResponse.json({ success: true, balance: result.balance, user_id: target.id, balance_after: await getBalance(target.id) });
}

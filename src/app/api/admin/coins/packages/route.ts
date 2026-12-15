import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/** Admin: the coin package catalogue. GET lists every package; POST creates or updates one. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  const { data } = await supabaseServer
    .from('coin_packages')
    .select('id, name, coins, price_egp, currency, audience, is_active, sort_order, created_at')
    .order('sort_order', { ascending: true });
  return NextResponse.json({ success: true, packages: data ?? [] });
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: Record<string, unknown>;
  try { body = (await request.json()) as Record<string, unknown>; } catch {
    return NextResponse.json({ success: false, error: 'طلب غير صالح' }, { status: 400 });
  }

  const name = String(body.name ?? '').trim();
  const coins = Number(body.coins ?? 0);
  const price = Number(body.price_egp ?? 0);
  const audience = String(body.audience ?? 'both');
  if (name.length < 2) return NextResponse.json({ success: false, error: 'اسم الباقة مطلوب' }, { status: 400 });
  if (!Number.isFinite(coins) || coins <= 0) return NextResponse.json({ success: false, error: 'عدد الكوينز غير صالح' }, { status: 400 });
  if (!Number.isFinite(price) || price <= 0) return NextResponse.json({ success: false, error: 'السعر غير صالح' }, { status: 400 });
  if (!['teacher', 'student', 'both'].includes(audience)) return NextResponse.json({ success: false, error: 'الجمهور غير صالح' }, { status: 400 });

  const payload = {
    name,
    coins: Math.round(coins),
    price_egp: price,
    audience,
    is_active: body.is_active === true,
    sort_order: Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : 0,
    updated_at: new Date().toISOString(),
  };

  const id = typeof body.id === 'string' && body.id ? body.id : null;
  const query = id
    ? supabaseServer.from('coin_packages').update(payload).eq('id', id)
    : supabaseServer.from('coin_packages').insert(payload);
  const { data, error } = await query.select('id').single();
  if (error) return NextResponse.json({ success: false, error: 'تعذّر حفظ الباقة' }, { status: 500 });
  return NextResponse.json({ success: true, id: (data as { id: string }).id });
}

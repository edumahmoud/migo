import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';

// ─── POST: Delete the currently authenticated user's account ───
// This is a self-service endpoint — the user deletes their own account.
// The request must include a valid Authorization header (Bearer token).
export async function POST(request: NextRequest) {
  {
    const rl = await checkRateLimitDistributed(request, { maxRequests: 5, windowMs: 60 * 60_000, scope: 'auth-delete-account' });
    if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429, headers: { 'Retry-After': String(Math.ceil(rl.retryAfterMs / 1000) || 60) } });
  }
  try {
    // Verify the user is authenticated
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح — يرجى تسجيل الدخول' },
        { status: 401 }
      );
    }

    const token = authHeader.replace('Bearer ', '');

    // Verify the token with Supabase to get the user ID
    const {
      data: { user: authUser },
      error: authError,
    } = await supabaseServer.auth.getUser(token);

    if (authError || !authUser) {
      return NextResponse.json(
        { success: false, error: 'جلسة غير صالحة — يرجى تسجيل الدخول مرة أخرى' },
        { status: 401 }
      );
    }

    const userId = authUser.id;

    const { data: me } = await supabaseServer.from('users').select('role').eq('id', userId).maybeSingle();
    if (me?.role === 'superadmin') {
      // Never let the platform owner lock the platform out of its last super admin by accident.
      return NextResponse.json(
        { success: false, error: 'لا يمكن حذف حساب المدير العام من هنا. تواصل مع الدعم الفني.' },
        { status: 403 }
      );
    }

    // ─── Financial records must be kept (accounting), but without identity ───
    // If the user has orders / payouts / ledger rows the profile row is ANONYMISED (all personal
    // fields wiped, login removed). Otherwise the profile is deleted outright as before.
    const [ord, pay, led] = await Promise.all([
      supabaseServer.from('orders').select('id', { count: 'exact', head: true }).eq('student_id', userId),
      supabaseServer.from('teacher_payouts').select('id', { count: 'exact', head: true }).eq('teacher_id', userId),
      supabaseServer.from('financial_ledger').select('id', { count: 'exact', head: true }).or(`student_id.eq.${userId},teacher_id.eq.${userId}`),
    ]);
    const hasFinancialRecords = (ord.count || 0) + (pay.count || 0) + (led.count || 0) > 0;

    // Personal rows that carry no accounting value are removed in both cases.
    await supabaseServer.from('notifications').delete().eq('user_id', userId);
    await supabaseServer.from('push_subscriptions').delete().eq('user_id', userId);
    // v227: verification sessions hold the phone number too — drop them so a
    // deleted account never keeps its number reserved anywhere.
    await supabaseServer.from('otp_codes').delete().eq('user_id', userId);

    if (hasFinancialRecords) {
      const { error: anonError } = await supabaseServer
        .from('users')
        .update({
          name: 'مستخدم محذوف',
          email: `deleted-${userId}@deleted.invalid`,
          username: null,
          phone: null,
          phone_verified: false,
          avatar_url: null,
          account_status: 'suspended',
        })
        .eq('id', userId);
      if (anonError) {
        console.error('[delete-account] anonymise failed:', anonError.message);
        return NextResponse.json({ success: false, error: 'حدث خطأ أثناء حذف بيانات المستخدم' }, { status: 500 });
      }
    } else {
      const { error: profileDeleteError } = await supabaseServer.from('users').delete().eq('id', userId);
      if (profileDeleteError) {
        // The login still goes: a profile that would not delete must never leave a
        // login behind that keeps the address registered and blocks a new signup.
        console.error('[delete-account] Error deleting user profile:', profileDeleteError);
        const { error: authDeleteOnFail } = await supabaseServer.auth.admin.deleteUser(userId);
        if (authDeleteOnFail) console.error('[delete-account] Error deleting auth user:', authDeleteOnFail);
        return NextResponse.json({ success: false, error: 'حدث خطأ أثناء حذف بيانات المستخدم' }, { status: 500 });
      }
    }

    // ─── Remove the login (auth.users) so the account can no longer sign in ───
    const { error: authDeleteError } = await supabaseServer.auth.admin.deleteUser(userId);
    if (authDeleteError) {
      console.error('[delete-account] Error deleting auth user:', authDeleteError);
      return NextResponse.json({ success: false, error: 'تعذّر إغلاق الحساب. يرجى المحاولة مرة أخرى أو التواصل مع الدعم.' }, { status: 500 });
    }

    // ─── Step 3: Note — we do NOT add the email to banned_users ───
    // Self-service account deletion should NOT prevent the user from
    // re-registering in the future. Only admin-deleted users should be banned.
    // The Supabase auth.users record is already deleted, so the user cannot
    // log in with the same auth account. If they want to re-register with
    // the same email, they should be allowed to do so.

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('[delete-account] Unexpected error:', error);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع' },
      { status: 500 }
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

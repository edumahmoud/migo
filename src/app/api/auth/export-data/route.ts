import { NextRequest, NextResponse } from 'next/server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';
import { supabaseServer } from '@/lib/supabase-server';
import { buildZip } from '@/lib/export-zip';
import { buildExportHtml } from '@/lib/export-html';

// GET: the signed-in user downloads a copy of their own data (JSON). Own rows only.
export async function GET(request: NextRequest) {
  const rl = await checkRateLimitDistributed(request, { maxRequests: 5, windowMs: 60 * 60_000, scope: 'auth-export-data' });
  if (!rl.allowed) return NextResponse.json({ success: false, error: 'محاولات كثيرة، حاول بعد قليل' }, { status: 429 });

  const authHeader = request.headers.get('Authorization');
  if (!authHeader?.startsWith('Bearer ')) return NextResponse.json({ success: false, error: 'غير مصرح' }, { status: 401 });
  const { data: { user }, error } = await supabaseServer.auth.getUser(authHeader.replace('Bearer ', ''));
  if (error || !user) return NextResponse.json({ success: false, error: 'جلسة غير صالحة' }, { status: 401 });
  const uid = user.id;

  const rows = async (q: PromiseLike<{ data: unknown[] | null }>) => (await q).data || [];
  const [profile, enrollments, orders, scores, notifications, reports, messages] = await Promise.all([
    supabaseServer.from('users').select('id, email, name, username, role, gender, locale, phone, student_code, teacher_code, created_at').eq('id', uid).maybeSingle(),
    rows(supabaseServer.from('subject_students').select('*').eq('student_id', uid).limit(2000)),
    rows(supabaseServer.from('orders').select('*').eq('student_id', uid).limit(2000)),
    rows(supabaseServer.from('scores').select('*').eq('student_id', uid).limit(5000)),
    rows(supabaseServer.from('notifications').select('*').eq('user_id', uid).order('created_at', { ascending: false }).limit(500)),
    rows(supabaseServer.from('reports').select('id, report_number, target_type, reason, description, status, attachments, reopen_count, created_at, updated_at').eq('reporter_id', uid).limit(500)),
    rows(supabaseServer.from('chat_messages').select('*').eq('sender_id', uid).order('created_at', { ascending: false }).limit(2000)),
  ]);

  const body = {
    exported_at: new Date().toISOString(),
    note: 'نسخة من بياناتك الشخصية على المنصة',
    profile: profile.data,
    enrollments,
    orders,
    scores,
    notifications,
    reports,
    chat_messages_sent: messages,
  };
  const json = JSON.stringify(body, null, 2);
  if (new URL(request.url).searchParams.get('format') === 'json') {
    return new NextResponse(json, {
      status: 200,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="my-data.json"', 'Cache-Control': 'no-store' },
    });
  }
  // Default: ZIP with data.json + a standalone viewer (index.html, opens offline, no libraries)
  const zip = buildZip([
    { name: 'data.json', data: json },
    { name: 'index.html', data: buildExportHtml(body) },
  ]);
  return new NextResponse(new Uint8Array(zip), {
    status: 200,
    headers: { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="my-data.zip"', 'Cache-Control': 'no-store' },
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

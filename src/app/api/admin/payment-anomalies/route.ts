// ============================================================
// GET  /api/admin/payment-anomalies  — open anomalies, newest first
// PATCH /api/admin/payment-anomalies — resolve or ignore one by id
// ============================================================
// A mismatch recorded by the webhook is a work item: an order that was paid at
// the provider and never activated, or activated for the wrong amount. This is
// where an admin sees them and closes them with a note.
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { listOpenAnomalies, resolvePaymentAnomaly } from '@/lib/payment/anomalies';

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  try {
    const anomalies = await listOpenAnomalies(100);
    return NextResponse.json({ success: true, count: anomalies.length, anomalies });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'unknown error';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);

  let body: { id?: string; status?: string; note?: string };
  try {
    body = (await request.json()) as { id?: string; status?: string; note?: string };
  } catch {
    return NextResponse.json({ success: false, error: 'invalid_body' }, { status: 400 });
  }

  const id = (body.id ?? '').trim();
  const status = body.status === 'ignored' ? 'ignored' : body.status === 'resolved' ? 'resolved' : null;
  if (!id || !status) {
    return NextResponse.json({ success: false, error: 'invalid_body' }, { status: 400 });
  }

  const result = await resolvePaymentAnomaly(id, {
    status,
    note: body.note ?? null,
    resolvedBy: auth.user?.id ?? null,
  });
  if (!result.ok) {
    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  }
  return NextResponse.json({ success: true, id, status });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as DELETE, apiNotFound as OPTIONS };

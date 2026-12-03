import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { checkRateLimitDistributed } from '@/lib/rate-limit-server';

// Receives Content-Security-Policy-Report-Only reports and stores them de-duplicated
// (directive + blocked host + page path, with a hit counter) so the admin can review what an
// enforced policy would break before enforcement is switched on.
export async function POST(req: NextRequest) {
  try {
    const rl = await checkRateLimitDistributed(req, { maxRequests: 60, windowMs: 60_000, scope: 'csp-report' });
    if (!rl.allowed) return new NextResponse(null, { status: 204 });
    const text = (await req.text()).slice(0, 4000);
    const json = JSON.parse(text);
    const r = (json['csp-report'] ?? (Array.isArray(json) ? json[0]?.body : json?.body) ?? {}) as Record<string, unknown>;
    const directive = String(r['effective-directive'] ?? r['effectiveDirective'] ?? r['violated-directive'] ?? 'unknown');
    let blocked = String(r['blocked-uri'] ?? r['blockedURL'] ?? r['blocked'] ?? 'unknown');
    try { const u = new URL(blocked); blocked = u.protocol === 'data:' || u.protocol === 'blob:' ? u.protocol : u.origin; } catch { /* keep keyword such as inline / eval */ }
    let path = '';
    try { path = new URL(String(r['document-uri'] ?? r['documentURL'] ?? '')).pathname; } catch { /* ignore */ }
    await supabaseServer.rpc('record_csp_violation', { p_directive: directive, p_blocked: blocked, p_path: path });
  } catch { /* never fail a report */ }
  return new NextResponse(null, { status: 204 });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

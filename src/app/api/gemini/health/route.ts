import { NextRequest, NextResponse } from 'next/server';
import { checkAllProvidersHealth } from '@/lib/ai';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

// Quick health check — must complete fast
export const maxDuration = 15;
export const runtime = 'nodejs';

/**
 * GET /api/gemini/health
 *
 * Quick health check for the AI service.
 * Tests all providers and reports their status.
 * Returns immediately (under 15s) with diagnostic information.
 */
export async function GET(request: NextRequest) {
  // Admin only: provider diagnostics leak infrastructure details and each call
  // pokes upstream AI providers.
  const auth = await requireAdmin(request);
  if (!auth.success) return authErrorResponse(auth);
  try {
    const health = await checkAllProvidersHealth();

    const isOk = health.status === 'ok';
    return NextResponse.json(health, { status: isOk ? 200 : 503 });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    return NextResponse.json({
      status: 'error',
      provider: 'multi',
      providers: {},
      summary: `Health check failed: ${msg}`,
    }, { status: 503 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

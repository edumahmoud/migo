// ============================================================
// Google Forms List API Route
// ============================================================
// GET /api/google/forms/list
//
// Lists the user's Google Forms for the "Append to Existing" feature.
// Returns a list of forms the user owns or can edit.
//
// Query params:
//   pageToken?: string — for pagination
//
// Response:
// { success: true, forms: GoogleFormListItem[], nextPageToken?: string }
// OR
// { success: false, error: string, authRequired?: boolean, authUrl?: string }
// ============================================================

import { API_ERRORS } from '@/lib/api-errors';
import { NextRequest, NextResponse } from 'next/server';
import { requireTeacher, authErrorResponse } from '@/lib/auth-helpers';
import { listUserGoogleForms } from '@/lib/google/forms';
import { checkAuthStatus, isGoogleOAuthConfigured } from '@/lib/google/oauth';
import { gateSection } from '@/lib/section-gate';
import type { ListGoogleFormsResponse } from '@/types/googleForms';

export async function GET(request: NextRequest) {
  // ── Authenticate and verify teacher role ──
  const authResult = await requireTeacher(request);
  if (!authResult.success) return authErrorResponse(authResult);

  const userId = authResult.user.id;

  // Server-side lock check (same rule as the export route).
  const gate = await gateSection(userId, 'googleForms');
  if (gate.block) return gate.block;

  try {
    // ── Check if Google OAuth is configured ──
    if (!isGoogleOAuthConfigured()) {
      return NextResponse.json<ListGoogleFormsResponse>({
        success: false,
        error: API_ERRORS.GOOGLE_FORMS_NOT_CONFIGURED, code: 'GOOGLE_FORMS_NOT_CONFIGURED',
      }, { status: 500 });
    }

    // ── Check authorization status ──
    const authStatus = await checkAuthStatus(userId);

    if (!authStatus.isAuthorized || authStatus.needsIncrementalAuth) {
      return NextResponse.json<ListGoogleFormsResponse>({
        success: false,
        error: API_ERRORS.GOOGLE_FORMS_AUTH_REQUIRED, code: 'GOOGLE_FORMS_AUTH_REQUIRED',
        authRequired: true,
        authUrl: authStatus.authUrl,
      }, { status: 401 });
    }

    // ── Get page token from query params ──
    const { searchParams } = new URL(request.url);
    const pageToken = searchParams.get('pageToken') || undefined;

    // ── List user's Google Forms ──
    const result = await listUserGoogleForms(userId, pageToken);

    return NextResponse.json<ListGoogleFormsResponse>({
      success: true,
      forms: result.forms,
      nextPageToken: result.nextPageToken,
    });

  } catch (error) {
    console.error('[Google Forms List] Error:', error);
    const message = error instanceof Error ? error.message : 'An unexpected error occurred';

    if (message.includes('GOOGLE_AUTH_REQUIRED')) {
      const authStatus = await checkAuthStatus(userId);
      return NextResponse.json<ListGoogleFormsResponse>({
        success: false,
        error: API_ERRORS.GOOGLE_FORMS_AUTH_REQUIRED, code: 'GOOGLE_FORMS_AUTH_REQUIRED',
        authRequired: true,
        authUrl: authStatus.authUrl,
      }, { status: 401 });
    }

    return NextResponse.json<ListGoogleFormsResponse>({
      success: false,
      error: message,
    }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

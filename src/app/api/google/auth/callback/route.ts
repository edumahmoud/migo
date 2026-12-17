// ============================================================
// Google Auth Callback API Route
// ============================================================
// GET /api/google/auth/callback
//
// Handles the OAuth callback after incremental authorization.
// Google redirects here after the user grants Forms API scope.
//
// Query params (from Google OAuth):
//   code: string — Authorization code to exchange for tokens
//   state: string — Signed, single-use, session-bound token (v333)
//   error?: string — Error if authorization failed
//
// After successful token exchange:
// 0. Requires an authenticated session and consumes the state nonce once
// 1. Stores tokens in google_oauth_tokens table
// 2. Redirects to the question bank page with success message
//
// If authorization fails:
// Redirects to question bank page with error message
// ============================================================

import { NextRequest, NextResponse } from 'next/server';
import { handleAuthCallback, isGoogleOAuthConfigured } from '@/lib/google/oauth';
import { consumeOAuthState } from '@/lib/google/oauth-state';
import { supabaseOAuthStateStore } from '@/lib/google/oauth-state-store';
import { getSupabaseServerClient } from '@/lib/supabase-server';

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);

    // ── Check for OAuth error (user denied access) ──
    const oauthError = searchParams.get('error');
    if (oauthError) {
      console.error('[Google Auth Callback] OAuth error:', oauthError);
      // Redirect back to the app with error message
      return NextResponse.redirect(
        new URL(`/?google_auth_error=${encodeURIComponent(oauthError)}`, request.url)
      );
    }

    // ── Get authorization code and signed state ──
    const authCode = searchParams.get('code');
    const stateToken = searchParams.get('state');

    if (!authCode || !stateToken) {
      console.error('[Google Auth Callback] Missing code or state parameter');
      return NextResponse.redirect(
        new URL('/?google_auth_error=missing_params', request.url)
      );
    }

    // v333: the callback is only valid for an authenticated session, and the
    // state must be a signed, unexpired, unused token issued to that same
    // user. Tokens are never stored for an id taken from the query string.
    const sessionClient = await getSupabaseServerClient();
    const { data: sessionData } = await sessionClient.auth.getUser();
    const authenticatedUserId = sessionData?.user?.id;

    if (!authenticatedUserId) {
      console.error('[Google Auth Callback] No authenticated session for callback');
      return NextResponse.redirect(
        new URL('/?google_auth_error=not_authenticated', request.url)
      );
    }

    const stateResult = await consumeOAuthState(stateToken, authenticatedUserId, supabaseOAuthStateStore);
    if (!stateResult.ok) {
      console.error('[Google Auth Callback] State rejected:', stateResult.reason);
      // v341: a burned state is the legitimate retry case — the user came back
      // twice, or the exchange failed after the nonce was claimed. The app can
      // recognise this code and offer "start the linking again" instead of
      // showing a security error to someone who did nothing wrong.
      const reason = stateResult.reason === 'already_used' ? 'state_expired_restart' : `state_${stateResult.reason}`;
      return NextResponse.redirect(
        new URL(`/?google_auth_error=${encodeURIComponent(reason)}`, request.url)
      );
    }
    const userId = stateResult.userId;

    // ── Check if Google OAuth is configured ──
    if (!isGoogleOAuthConfigured()) {
      console.error('[Google Auth Callback] Google OAuth not configured');
      return NextResponse.redirect(
        new URL('/?google_auth_error=not_configured', request.url)
      );
    }

    // ── Exchange authorization code for tokens ──
    const tokenRecord = await handleAuthCallback(authCode, userId);

    console.info('[Google Auth Callback] Tokens stored successfully for user:', userId);

    // ── Redirect back to the app with success ──
    return NextResponse.redirect(
      new URL('/?google_auth_success=true', request.url)
    );

  } catch (error) {
    console.error('[Google Auth Callback] Error:', error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return NextResponse.redirect(
      new URL(`/?google_auth_error=${encodeURIComponent(message)}`, request.url)
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

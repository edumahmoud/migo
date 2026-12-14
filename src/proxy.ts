import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { canUseAdminSide } from '@/lib/auth/admin-side-role';

/**
 * Polled by the app on a timer and readable without a session. Kept here so a background
 * poll never pays for a Supabase client it does not use.
 */
const PUBLIC_POLLED_PATHS = new Set<string>([
  '/api/version',
  '/api/platform-announcements',
  '/api/announcements',
]);


// Routes that require authentication
const protectedApiRoutes = ['/api/gemini', '/api/admin', '/api/files'];

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // A person who opens a raw API URL in the browser address bar (a document
  // navigation, never a fetch) gets the friendly error page instead of JSON.
  // Only signed-out visitors are redirected, and callbacks, payments, webhooks and
  // other legitimate top-level navigations are left alone.
  if (
    request.method === 'GET' &&
    pathname.startsWith('/api/') &&
    request.headers.get('sec-fetch-dest') === 'document' &&
    !/^\/api\/(health|manifest|icon|google|auth|payment|payments|paymob|fawry|telegram|setup|cron|files|socket\.io|guardian)/.test(pathname) &&
    !request.cookies.getAll().some((c) => c.name.startsWith('sb-'))
  ) {
    const url = request.nextUrl.clone();
    url.pathname = '/status/401';
    url.search = '';
    return NextResponse.rewrite(url, { status: 401 });
  }

  // Skip static files, Next.js internals, auth callback, and socket.io
  if (
    pathname === '/api/health' ||
    pathname.startsWith('/_next') ||
    pathname.startsWith('/static') ||
    pathname.startsWith('/auth/callback') ||
    pathname.startsWith('/socket.io') ||  // Socket.IO — proxied by Next.js rewrites, no auth needed
    pathname.includes('.') // static files
  ) {
    return NextResponse.next();
  }

  // Read env vars at request time (not module load time) for reliability
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  
  if (!supabaseUrl || !supabaseAnonKey) {
    console.error('Proxy: Missing Supabase env vars');
    return NextResponse.next();
  }

  // Endpoints every open tab asks for on a timer, and that answer without a session: hand
  // them back before building a Supabase client, so a poll costs no client construction and
  // no cookie refresh. Their routes do their own work (and their own auth, if any).
  if (PUBLIC_POLLED_PATHS.has(pathname)) {
    return NextResponse.next({ request });
  }

  // ── ALWAYS create a Supabase server client to refresh auth cookies ──
  // This ensures the access token is refreshed on every page load / navigation,
  // preventing stale tokens that cause RLS policy failures on client-side queries.
  let response = NextResponse.next({ request });

  const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        cookiesToSet.forEach(({ name, value }) => {
          request.cookies.set(name, value);
        });
        response = NextResponse.next({ request });
        cookiesToSet.forEach(({ name, value, options }) => {
          response.cookies.set(name, value, options);
        });
      },
    },
  });

  // ── Protected API route checks ──
  // Institution branding (the logo in the header, landing and login pages) is
  // shown to signed-out visitors, so it must reach the serve route without a
  // session. The route itself only signs user-files/institution/* this way.
  const brandingPath = request.nextUrl.searchParams.get('path') ?? '';
  const brandingLegacy = request.nextUrl.searchParams.get('u') ?? '';
  const isPublicBranding =
    pathname === '/api/files/serve' &&
    ((request.nextUrl.searchParams.get('bucket') === 'user-files' && brandingPath.startsWith('institution/')) ||
      brandingLegacy.includes('/object/public/user-files/institution/'));

  const isProtectedApi = !isPublicBranding && protectedApiRoutes.some(route => pathname.startsWith(route));

  if (!isProtectedApi) {
    // Pages and ordinary API routes: only keep the auth cookies fresh. getSession()
    // reads the cookie and calls Supabase Auth ONLY when the access token has
    // expired (refresh, which calls setAll()). It makes no network round-trip on
    // the common path, unlike getUser() which cost a full Supabase Auth call on
    // every navigation. Routes that need a verified identity (admin, payments,
    // gemini, files) still do the full getUser() check below or in the route.
    try {
      await supabase.auth.getSession();
    } catch {
      // Refresh failures must never block page loads
    }
    return response;
  }

  // Verify the user using the session from cookies
  try {
    // Single full verification (also refreshes cookies via setAll when needed)
    const {
      data: { user },
      error,
    } = await supabase.auth.getUser();

    if (error || !user) {
      // Also try to get token from Authorization header as fallback
      const authHeader = request.headers.get('authorization');
      if (authHeader?.startsWith('Bearer ')) {
        const token = authHeader.substring(7);
        // Use service role to verify the token (more reliable than anon key)
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (supabaseServiceKey) {
          const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
            auth: { autoRefreshToken: false, persistSession: false },
          });
          const { data: { user: headerUser }, error: headerError } = await supabaseAdmin.auth.getUser(token);

          if (headerError || !headerUser) {
            return NextResponse.json(
              { success: false, error: 'جلسة غير صالحة. يرجى تسجيل الدخول مرة أخرى' },
              { status: 401 }
            );
          }

          // For admin routes, verify the user is an admin
          if (pathname.startsWith('/api/admin')) {
            // Check 1: Fast path - check role from JWT claims
            const jwtRole = headerUser.app_metadata?.role;
            if (canUseAdminSide(jwtRole)) {
              // Role confirmed from JWT - no DB query needed
            } else {
              // Check 2: Query the database using service role key (bypasses RLS)
              const { data: profile } = await supabaseAdmin
                .from('users')
                .select('role')
                .eq('id', headerUser.id)
                .single();

              const userRole = profile?.role;
              if (!canUseAdminSide(userRole)) {
                return NextResponse.json(
                  { success: false, error: 'غير مصرح بالوصول' },
                  { status: 403 }
                );
              }
            }
          }

          // Add user info to request headers for downstream use
          const requestHeaders = new Headers(request.headers);
          requestHeaders.set('x-user-id', headerUser.id);

          return NextResponse.next({
            request: { headers: requestHeaders },
          });
        } else {
          // No service key - use anon key to verify token
          const { data: { user: headerUser }, error: headerError } = await supabase.auth.getUser(token);

          if (headerError || !headerUser) {
            return NextResponse.json(
              { success: false, error: 'جلسة غير صالحة. يرجى تسجيل الدخول مرة أخرى' },
              { status: 401 }
            );
          }

          // For admin routes, verify the user is an admin
          if (pathname.startsWith('/api/admin')) {
            const jwtRole = headerUser.app_metadata?.role;
            if (!canUseAdminSide(jwtRole)) {
              return NextResponse.json(
                { success: false, error: 'غير مصرح بالوصول' },
                { status: 403 }
              );
            }
          }

          const requestHeaders = new Headers(request.headers);
          requestHeaders.set('x-user-id', headerUser.id);
          return NextResponse.next({
            request: { headers: requestHeaders },
          });
        }
      }

      return NextResponse.json(
        { success: false, error: 'يرجى تسجيل الدخول أولاً' },
        { status: 401 }
      );
    }

    // For admin routes, verify the user is an admin
    if (pathname.startsWith('/api/admin')) {
      // Check 1: Fast path - check role from app_metadata only (never trust user_metadata - users can modify it)
      const jwtRole = user.app_metadata?.role;
      if (canUseAdminSide(jwtRole)) {
        // Role confirmed from JWT - no DB query needed
      } else {
        // Check 2: Query the database using service role key (bypasses RLS)
        const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
        if (!supabaseServiceKey) {
          return NextResponse.json(
            { success: false, error: 'خطأ في إعدادات الخادم' },
            { status: 500 }
          );
        }

        const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
          auth: { autoRefreshToken: false, persistSession: false },
        });
        const { data: profile } = await supabaseAdmin
          .from('users')
          .select('role')
          .eq('id', user.id)
          .single();

        const userRole = profile?.role;
        if (!canUseAdminSide(userRole)) {
          return NextResponse.json(
            { success: false, error: 'غير مصرح بالوصول' },
            { status: 403 }
          );
        }
      }
    }

    // Add user info to request headers for downstream use
    const requestHeaders = new Headers(request.headers);
    requestHeaders.set('x-user-id', user.id);

    return NextResponse.next({
      request: { headers: requestHeaders },
    });
  } catch {
    return NextResponse.json(
      { success: false, error: 'خطأ في التحقق من الهوية' },
      { status: 401 }
    );
  }
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
};

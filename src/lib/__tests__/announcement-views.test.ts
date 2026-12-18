import { beforeEach, describe, expect, mock, test } from 'bun:test';
import { readFileSync } from 'fs';
import * as __realAuthHelpers from '@/lib/auth-helpers';

/**
 * views_count must mean distinct signed-in viewers, not opens.
 *
 * The route inserts one view row per user per announcement (the unique index on
 * (announcement_id, user_id) enforces it) and only then bumps the counter through
 * an atomic RPC. A repeat view, an anonymous view, or a failed increment must
 * leave the number alone.
 */

let insertError: { message: string } | null = null;
let rpcError: { message: string } | null = null;
let inserts = 0;
let rpcCalls = 0;
let signedIn = true;

mock.module('@/lib/supabase-server', () => ({
  supabaseServer: {
    auth: {
      getUser: async () => ({ data: { user: signedIn ? { id: 'user-1' } : null } }),
    },
    from: () => ({
      insert: async () => {
        inserts += 1;
        return { error: insertError };
      },
    }),
    rpc: async (name: string) => {
      if (name === 'increment_platform_announcement_views') rpcCalls += 1;
      return { error: rpcError };
    },
  },
}));
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers, getUserRole: async () => 'student' }));
mock.module('@/lib/platform-announcements-cache', () => ({
  getCache: () => null,
  setCache: () => {},
  isCacheValid: () => false,
}));

const { POST } = await import('@/app/api/platform-announcements/route');

function request(withAuth = true) {
  return {
    json: async () => ({ announcement_id: 'ann-1' }),
    headers: new Headers(withAuth ? { authorization: 'Bearer token' } : {}),
  } as unknown as Parameters<typeof POST>[0];
}

beforeEach(() => {
  insertError = null;
  rpcError = null;
  inserts = 0;
  rpcCalls = 0;
  signedIn = true;
});

describe('a view counts once per signed-in user', () => {
  test('the first view inserts a row and bumps the counter once', async () => {
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, counted: true });
    expect(inserts).toBe(1);
    expect(rpcCalls).toBe(1);
  });

  test('a repeat view is not counted again', async () => {
    insertError = { message: 'duplicate key value violates unique constraint' };
    const res = await POST(request());
    expect(await res.json()).toMatchObject({ success: true, counted: false });
    expect(rpcCalls).toBe(0);
  });

  test('an anonymous view is neither recorded nor counted', async () => {
    signedIn = false;
    const res = await POST(request(false));
    expect(await res.json()).toMatchObject({ success: true, counted: false });
    expect(inserts).toBe(0);
    expect(rpcCalls).toBe(0);
  });

  test('a failed increment does not throw and does not claim a count', async () => {
    rpcError = { message: 'function does not exist' };
    const res = await POST(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ success: true, counted: false });
  });
});

describe('the dashboard popup asks as the signed-in user', () => {
  const popup = readFileSync('src/components/shared/platform-announcement-popup.tsx', 'utf8');

  test('it sends auth headers so the route can resolve the role', () => {
    expect(popup).toContain("headers: await getCachedAuthHeaders()");
  });
});

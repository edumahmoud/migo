// ============================================================
// Explicit superadmin bootstrap (v334)
// ============================================================
// The auth callback used to make the first profile that ever logged in a
// superadmin. A login path must never grant a role: on a fresh or reset
// database the first stranger to sign in became the platform owner.
// Promotion is now an explicit call that needs a server-held secret and is
// refused the moment a superadmin already exists.
// ============================================================

import { timingSafeEqual } from 'node:crypto';

export type BootstrapResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; status: number; error: string };

type BootstrapClient = {
  from: (table: string) => any;
  auth: { admin: { updateUserById: (id: string, attrs: Record<string, unknown>) => Promise<unknown> } };
};

export interface BootstrapDeps {
  client: BootstrapClient;
  secret: string | undefined;
  providedSecret: string | null;
}

const MIN_SECRET_LENGTH = 32;

function secretsMatch(expected: string, provided: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** Promotes one existing user to superadmin, but only when no superadmin exists. */
export async function bootstrapSuperadmin(
  { client, secret, providedSecret }: BootstrapDeps,
  email: string
): Promise<BootstrapResult> {
  if (!secret || secret.length < MIN_SECRET_LENGTH) {
    return { ok: false, status: 503, error: 'bootstrap_disabled' };
  }
  if (!providedSecret || !secretsMatch(secret, providedSecret)) {
    return { ok: false, status: 403, error: 'invalid_secret' };
  }
  if (!email || !email.includes('@')) {
    return { ok: false, status: 400, error: 'invalid_email' };
  }

  const { count, error: countError } = await client
    .from('users')
    .select('id', { count: 'exact', head: true })
    .eq('role', 'superadmin');
  if (countError) {
    return { ok: false, status: 500, error: `lookup_failed: ${countError.message}` };
  }
  if ((count ?? 0) > 0) {
    return { ok: false, status: 409, error: 'superadmin_exists' };
  }

  const { data: target, error: targetError } = await client
    .from('users')
    .select('id, email, role')
    .eq('email', email)
    .maybeSingle();
  if (targetError) {
    return { ok: false, status: 500, error: `lookup_failed: ${targetError.message}` };
  }
  const row = target as { id: string; email: string; role: string } | null;
  if (!row) {
    return { ok: false, status: 404, error: 'user_not_found' };
  }

  const { error: updateError } = await client
    .from('users')
    .update({ role: 'superadmin' })
    .eq('id', row.id);
  if (updateError) {
    return { ok: false, status: 500, error: `update_failed: ${updateError.message}` };
  }

  try {
    await client.auth.admin.updateUserById(row.id, { app_metadata: { role: 'superadmin' } });
  } catch {
    // DB role is authoritative; app_metadata is a mirror.
  }

  return { ok: true, userId: row.id, email: row.email };
}

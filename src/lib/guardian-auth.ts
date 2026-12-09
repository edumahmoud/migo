/**
 * Guardian authentication (wave 1).
 *
 * A guardian is not a platform user: no auth.users row, no users row, no role.
 * They log in with a code + password held in public.guardian_accounts and carry
 * an HMAC-signed cookie instead of a Supabase session, so every guardian request
 * is verified here and then read with the service role.
 */
import { createHmac, randomInt, timingSafeEqual } from 'crypto';
import bcrypt from 'bcryptjs';
import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';

export const GUARDIAN_COOKIE = 'attendo_guardian';
export const GUARDIAN_SESSION_DAYS = 30;
export const GUARDIAN_PASSWORD_LENGTH = 12;

/** Read aloud and typed on a phone: no O/0, no I/1/l. */
const PASSWORD_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';

const BCRYPT_ROUNDS = 12;

/** The secret that signs guardian sessions. */
function sessionSecret(): string {
  const secret = process.env.GUARDIAN_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!secret) throw new Error('GUARDIAN_SESSION_SECRET is not configured');
  return secret;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

export interface GuardianSession { guardianId: string; epoch: number; exp: number }

/** A 12-character password from the readable alphabet. */
export function generateGuardianPassword(length = GUARDIAN_PASSWORD_LENGTH): string {
  let out = '';
  for (let i = 0; i < length; i += 1) out += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
  return out;
}

export async function hashGuardianPassword(plain: string): Promise<string> {
  const salt = await bcrypt.genSalt(BCRYPT_ROUNDS);
  return bcrypt.hash(plain, salt);
}

export async function verifyGuardianPassword(plain: string, hash: string): Promise<boolean> {
  try {
    return await bcrypt.compare(plain, hash);
  } catch {
    return false;
  }
}

/** A bcrypt hash of a random string, compared against when the code is unknown. */
let dummyHash: string | null = null;
export async function guardianDummyHash(): Promise<string> {
  if (!dummyHash) dummyHash = await hashGuardianPassword('not-a-real-guardian-password');
  return dummyHash;
}

/** {guardianId, epoch, exp} signed with HMAC-SHA256. */
export function signGuardianSession(guardianId: string, epoch: number, now = Date.now()): string {
  const payload: GuardianSession = {
    guardianId,
    epoch,
    exp: now + GUARDIAN_SESSION_DAYS * 24 * 60 * 60 * 1000,
  };
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyGuardianSessionToken(token: string | null | undefined, now = Date.now()): GuardianSession | null {
  if (!token || !token.includes('.')) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', sessionSecret()).update(body).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as GuardianSession;
    if (!payload?.guardianId || typeof payload.epoch !== 'number' || typeof payload.exp !== 'number') return null;
    if (payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function guardianCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: GUARDIAN_SESSION_DAYS * 24 * 60 * 60,
  };
}

export function setGuardianSessionCookie(response: NextResponse, token: string): void {
  response.cookies.set(GUARDIAN_COOKIE, token, guardianCookieOptions());
}

export function clearGuardianSessionCookie(response: NextResponse): void {
  response.cookies.set(GUARDIAN_COOKIE, '', { ...guardianCookieOptions(), maxAge: 0 });
}

export interface GuardianAccount {
  id: string;
  student_id: string;
  login_code: string;
  password_hash: string | null;
  status: string;
  session_epoch: number;
  failed_attempts: number;
  locked_until: string | null;
  credentials_issued_at: string | null;
  delivered_at: string | null;
  delivered_channel: string | null;
  rotated_by: string | null;
  last_login_at: string | null;
  login_count: number;
}

/**
 * The guardian behind this request, or null. A disabled account, a bumped
 * epoch (password rotated) or a tampered cookie all come back null.
 */
export async function requireGuardian(request: NextRequest): Promise<GuardianAccount | null> {
  const session = verifyGuardianSessionToken(request.cookies.get(GUARDIAN_COOKIE)?.value);
  if (!session) return null;
  const { data } = await supabaseServer
    .from('guardian_accounts')
    .select('id, student_id, login_code, password_hash, status, session_epoch, failed_attempts, locked_until, credentials_issued_at, delivered_at, delivered_channel, rotated_by, last_login_at, login_count')
    .eq('id', session.guardianId)
    .maybeSingle();
  if (!data) return null;
  const row = data as GuardianAccount;
  if (row.status !== 'active') return null;
  if (row.session_epoch !== session.epoch) return null;
  return row;
}

/** Every guardian response: no caching, this is a child's data. */
export function guardianJson(body: unknown, init?: { status?: number }): NextResponse {
  const res = NextResponse.json(body, { status: init?.status ?? 200 });
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

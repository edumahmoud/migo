import type { NextRequest } from 'next/server';
import { describeRequestDevice } from '@/lib/audit-context';
import { categoryForAction, isAuditCategory, type AuditCategory } from '@/lib/audit/categories';

/**
 * One shape for every privileged action in the platform.
 *
 * Any route that changes something goes through this, so an investigation always finds the same
 * fields: who (id, name, role, email and login code), what (action code and category), on what
 * (target type, id and a readable label), what changed (before, after, changed fields), why
 * (reason) and when. The platform admin is recorded like everyone else: no silent actions.
 *
 * Writing the log never fails the action. If the insert fails we log the failure and move on,
 * because a broken audit row must not turn a completed refund into an error for the user.
 */

export interface AuditActor {
  id: string;
  email?: string | null;
  name?: string | null;
  role?: string | null;
  code?: string | null;
}

export interface AuditTarget {
  type: string;
  id?: string | null;
  label?: string | null;
}

export interface AuditEventInput {
  action: string;
  /** Omit to let the action code decide, using the same rules the database uses. */
  category?: AuditCategory;
  actor: AuditActor;
  target?: AuditTarget;
  before?: unknown;
  after?: unknown;
  changedFields?: string[];
  reason?: string | null;
  severity?: 'info' | 'notice' | 'warning' | 'critical';
  outcome?: 'success' | 'failure' | 'denied';
  metadata?: Record<string, unknown>;
  /** The incoming request, for ip, device, user agent and request id. */
  request?: NextRequest | null;
}

const trim = (s: string | null | undefined, max: number): string | null => {
  if (s === null || s === undefined) return null;
  const v = String(s).trim();
  return v === '' ? null : v.slice(0, max);
};

/** The row this event becomes, before it is written. Exported so it can be tested without a database. */
export function buildAuditRow(input: AuditEventInput) {
  // A request the device reader cannot parse must never cost us the entry: the actor, the action
  // and the target are what an investigation needs, the device context is a bonus.
  let device: ReturnType<typeof describeRequestDevice> | null = null;
  if (input.request) {
    try {
      device = describeRequestDevice(input.request);
    } catch {
      device = null;
    }
  }
  const category = isAuditCategory(input.category) ? input.category : categoryForAction(input.action);
  return {
    category,
    action: input.action,
    outcome: input.outcome ?? 'success',
    severity: input.severity ?? 'notice',
    actor_id: input.actor.id,
    actor_email: trim(input.actor.email, 200),
    actor_role: trim(input.actor.role, 40),
    target_type: input.target?.type ?? null,
    target_id: trim(input.target?.id, 100),
    target_label: trim(input.target?.label, 200),
    reason: trim(input.reason, 500),
    before_data: input.before === undefined ? null : input.before,
    after_data: input.after === undefined ? null : input.after,
    changed_fields: input.changedFields && input.changedFields.length > 0 ? input.changedFields : null,
    metadata: {
      ...(input.metadata ?? {}),
      // Who, in words: the log keeps the actor as they were at the time, not as they are later.
      actor_name: trim(input.actor.name, 200),
      actor_code: trim(input.actor.code, 60),
    },
    ip_address: device?.ip ?? null,
    user_agent: device?.userAgent ?? null,
    device_type: device?.deviceType ?? null,
    os_name: device?.os ?? null,
    browser_name: device?.browser ?? null,
    device_id: device?.deviceId ?? null,
    client_type: device?.client ?? null,
    request_id: device?.requestId ?? null,
    source: 'api',
  };
}

/** Write one audit event. Never throws: a failed log write must not undo the action it describes. */
export async function recordAuditEvent(input: AuditEventInput): Promise<boolean> {
  try {
    const row = buildAuditRow(input);
    // Resolved here rather than at module load: the client is a module mock in tests, and a
    // cached binding would send the row to whichever client happened to be installed first.
    const { supabaseServer } = await import('@/lib/supabase-server');
    const { error } = await supabaseServer.from('audit_events').insert(row);
    if (error) {
      console.error('[audit] write failed:', row.action, error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.error('[audit] write threw:', input.action, err instanceof Error ? err.message : err);
    return false;
  }
}

/**
 * The actor behind a request, in the shape the log wants. Auth results carry id/email/role; the
 * name and login code are read from the users table so the row is readable without a join later.
 */
export async function resolveAuditActor(auth: { user: { id: string; email?: string | null }; role?: string | null }): Promise<AuditActor> {
  const base: AuditActor = { id: auth.user.id, email: auth.user.email ?? null, role: auth.role ?? null };
  try {
    const { supabaseServer } = await import('@/lib/supabase-server');
    const { data } = await supabaseServer
      .from('users')
      .select('name, student_code, role')
      .eq('id', auth.user.id)
      .maybeSingle();
    const row = data as { name?: string | null; student_code?: string | null; role?: string | null } | null;
    if (row) {
      base.name = row.name ?? null;
      base.code = row.student_code ?? null;
      base.role = row.role ?? base.role;
    }
  } catch {
    // The id and email are enough to identify the actor; the name is a convenience.
  }
  return base;
}

import { supabaseServer } from '@/lib/supabase-server';

export type RefundTeacherState =
  | 'not_paid_yet'        // teacher had not been paid: removed from what they are owed
  | 'pending_deduction'   // teacher was paid: whole part still to be taken from next payouts
  | 'partly_deducted'
  | 'deducted';

export interface RefundRow {
  id: string;
  created_at: string;
  completed_at: string | null;
  status: 'pending' | 'completed' | 'failed';
  mode: 'gateway' | 'manual';
  amount: number;
  currency: string;
  teacher_part: number;
  platform_part: number;
  gateway_fee: number;
  teacher_was_settled: boolean;
  teacher_recovered: number;
  teacher_remaining: number;
  teacher_state: RefundTeacherState;
  reason: string | null;
  student_name: string | null;
  teacher_name: string | null;
  subject_name: string | null;
  order_code: string | null;
  error_message: string | null;
}

const COLS = 'id, created_at, completed_at, status, mode, amount, currency, teacher_part, platform_part, gateway_fee, teacher_was_settled, teacher_recovered, reason, error_message, student_id, teacher_id, subject_id, order_id';

type Raw = Record<string, unknown> & { student_id: string; teacher_id: string; subject_id: string; order_id: string | null };

function num(v: unknown): number { return Math.round(Number(v ?? 0) * 100) / 100; }

export function teacherStateOf(r: { teacher_was_settled: boolean; teacher_part: number; teacher_recovered: number }): RefundTeacherState {
  if (!r.teacher_was_settled) return 'not_paid_yet';
  if (r.teacher_recovered <= 0) return 'pending_deduction';
  return r.teacher_recovered >= r.teacher_part ? 'deducted' : 'partly_deducted';
}

/** List refunds. teacherId limits to one teacher; includeNames adds teacher_name. */
export async function listRefunds(opts: { teacherId?: string; limit?: number }): Promise<RefundRow[]> {
  let q = supabaseServer.from('refunds').select(COLS).in('status', ['completed', 'pending']).order('created_at', { ascending: false }).limit(opts.limit ?? 200);
  if (opts.teacherId) q = q.eq('teacher_id', opts.teacherId);
  const { data } = await q;
  const rows = (data ?? []) as unknown as Raw[];
  if (rows.length === 0) return [];

  const uniq = (k: 'student_id' | 'teacher_id' | 'subject_id' | 'order_id') =>
    Array.from(new Set(rows.map((r) => r[k]).filter(Boolean) as string[]));
  const userIds = Array.from(new Set([...uniq('student_id'), ...uniq('teacher_id')]));
  const [{ data: users }, { data: subjects }, { data: orders }] = await Promise.all([
    supabaseServer.from('users').select('id, name').in('id', userIds),
    supabaseServer.from('subjects').select('id, name').in('id', uniq('subject_id')),
    supabaseServer.from('orders').select('id, provider_order_ref').in('id', uniq('order_id')),
  ]);
  const uName = new Map(((users ?? []) as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const sName = new Map(((subjects ?? []) as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const oCode = new Map(((orders ?? []) as { id: string; provider_order_ref?: string | number | null }[]).map((o) => [o.id, o.provider_order_ref != null ? String(o.provider_order_ref) : null]));

  return rows.map((r) => {
    const teacher_part = num(r.teacher_part);
    const teacher_recovered = num(r.teacher_recovered);
    const teacher_was_settled = !!r.teacher_was_settled;
    return {
      id: r.id as string,
      created_at: r.created_at as string,
      completed_at: (r.completed_at as string | null) ?? null,
      status: r.status as RefundRow['status'],
      mode: r.mode as RefundRow['mode'],
      amount: num(r.amount),
      currency: (r.currency as string) ?? 'EGP',
      teacher_part,
      platform_part: num(r.platform_part),
      gateway_fee: num(r.gateway_fee),
      teacher_was_settled,
      teacher_recovered,
      teacher_remaining: teacher_was_settled ? Math.max(0, num(teacher_part - teacher_recovered)) : 0,
      teacher_state: teacherStateOf({ teacher_was_settled, teacher_part, teacher_recovered }),
      reason: (r.reason as string | null) ?? null,
      student_name: uName.get(r.student_id) ?? null,
      teacher_name: uName.get(r.teacher_id) ?? null,
      subject_name: sName.get(r.subject_id) ?? null,
      order_code: r.order_id ? oCode.get(r.order_id) ?? null : null,
      error_message: (r.error_message as string | null) ?? null,
    };
  });
}

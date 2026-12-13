/**
 * The one setting for the gateway fee: the percentage of it the teacher bears.
 *
 * `users.gateway_fee_teacher_share` wins; when it is null the deducted fee row's own
 * default applies (`fee_catalog.teacher_share_percent`, the same fallback the pricing
 * path in lib/payment/commission.ts uses). 0 = the platform carries the fee, 100 = the
 * teacher carries it, anything in between splits it on that percentage.
 */
import { supabaseServer } from '@/lib/supabase-server';

export async function effectiveGatewayFeeTeacherSharePct(teacherId: string | null): Promise<number> {
  if (teacherId) {
    const { data } = await supabaseServer
      .from('users')
      .select('gateway_fee_teacher_share')
      .eq('id', teacherId)
      .maybeSingle();
    const v = (data as { gateway_fee_teacher_share: number | string | null } | null)?.gateway_fee_teacher_share;
    if (v !== null && v !== undefined) return Math.min(Math.max(Number(v) || 0, 0), 100);
  }
  const { data } = await supabaseServer
    .from('fee_catalog')
    .select('teacher_share_percent, sort_order')
    .eq('charge_mode', 'deducted')
    .order('sort_order', { ascending: false })
    .limit(1)
    .maybeSingle();
  const fallback = (data as { teacher_share_percent: number | string | null } | null)?.teacher_share_percent;
  return Math.min(Math.max(Number(fallback ?? 0) || 0, 0), 100);
}

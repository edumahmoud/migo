import { supabaseServer } from '@/lib/supabase-server';

/** Default refund window in hours (platform setting institution_settings.refund_window_hours). */
export const DEFAULT_REFUND_WINDOW_HOURS = 48;

export async function getRefundWindowHours(): Promise<number> {
  try {
    const { data } = await supabaseServer.from('institution_settings').select('refund_window_hours').limit(1).maybeSingle();
    const h = Number((data as { refund_window_hours?: number } | null)?.refund_window_hours);
    return Number.isFinite(h) && h >= 1 ? h : DEFAULT_REFUND_WINDOW_HOURS;
  } catch {
    return DEFAULT_REFUND_WINDOW_HOURS;
  }
}

/** Sales created after this instant are still inside the refund window: their shares stay pending. */
export async function refundWindowCutoffIso(now: Date = new Date()): Promise<string> {
  const hours = await getRefundWindowHours();
  return new Date(now.getTime() - hours * 3600_000).toISOString();
}

import { supabaseServer } from '@/lib/supabase-server';

/** Default refund window in hours (platform setting institution_settings.refund_window_hours). */
export const DEFAULT_REFUND_WINDOW_HOURS = 48;
/** Accepted range for the platform setting (mirrors the DB check constraint). */
export const REFUND_WINDOW_MIN_HOURS = 1;
export const REFUND_WINDOW_MAX_HOURS = 720;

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

/**
 * Admin-only write of the platform setting. The value lives on the single
 * institution_settings row; the DB check constraint (1..720) is mirrored here
 * so a bad value never reaches the table.
 */
export async function setRefundWindowHours(hours: number): Promise<{ ok: boolean; error?: string }> {
  const h = Math.round(Number(hours));
  if (!Number.isFinite(h) || h < REFUND_WINDOW_MIN_HOURS || h > REFUND_WINDOW_MAX_HOURS) {
    return { ok: false, error: 'invalid' };
  }
  const { data: row, error: readError } = await supabaseServer
    .from('institution_settings')
    .select('id')
    .limit(1)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!row) return { ok: false, error: 'missing_row' };
  const { error } = await supabaseServer
    .from('institution_settings')
    .update({ refund_window_hours: h })
    .eq('id', (row as { id: string }).id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * How long after activation a student may still ASK for a refund. Separate
 * from the settlement hold so the two numbers can move independently.
 */
export async function getRefundRequestWindowHours(): Promise<number> {
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('refund_request_window_hours')
      .limit(1)
      .maybeSingle();
    const h = Number((data as { refund_request_window_hours?: number } | null)?.refund_request_window_hours);
    return Number.isFinite(h) && h >= 1 ? h : DEFAULT_REFUND_WINDOW_HOURS;
  } catch {
    return DEFAULT_REFUND_WINDOW_HOURS;
  }
}

/** Admin-only write of the request window (same 1..720 range as the hold). */
export async function setRefundRequestWindowHours(hours: number): Promise<{ ok: boolean; error?: string }> {
  const h = Math.round(Number(hours));
  if (!Number.isFinite(h) || h < REFUND_WINDOW_MIN_HOURS || h > REFUND_WINDOW_MAX_HOURS) {
    return { ok: false, error: 'invalid' };
  }
  const { data: row, error: readError } = await supabaseServer
    .from('institution_settings')
    .select('id')
    .limit(1)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!row) return { ok: false, error: 'missing_row' };
  const { error } = await supabaseServer
    .from('institution_settings')
    .update({ refund_request_window_hours: h })
    .eq('id', (row as { id: string }).id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

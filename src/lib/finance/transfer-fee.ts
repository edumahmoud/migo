import { supabaseServer } from '@/lib/supabase-server';

/**
 * The settlement transfer fee and its VAT.
 *
 * The fee is a percentage of the payout amount; the VAT is a percentage of the
 * fee. Both are platform settings (institution_settings), so the number the
 * settlement shows is the platform's own rule and not a guess. Neither of them
 * is the payment gateway fee on the student's payment.
 */

/** Nothing is charged until the admin sets a rate: a made-up default would be a lie. */
export const DEFAULT_TRANSFER_FEE_PERCENT = 0;
/** Egypt's standard VAT rate, applied to the fee. Editable in the settings. */
export const DEFAULT_TRANSFER_VAT_PERCENT = 14;

export interface TransferFeeSettings {
  fee_percent: number;
  vat_percent: number;
}

export interface TransferFeeAmounts {
  /** The fee itself, rounded to piastres. */
  fee: number;
  /** VAT on the fee. */
  vat: number;
  /** fee + vat — what the transfer costs on top of the payout. */
  total: number;
}

const clampPct = (v: unknown, fallback: number): number => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 100) return fallback;
  return Math.round(n * 1000) / 1000;
};

export async function getTransferFeeSettings(): Promise<TransferFeeSettings> {
  try {
    const { data } = await supabaseServer
      .from('institution_settings')
      .select('transfer_fee_percent, transfer_vat_percent')
      .limit(1)
      .maybeSingle();
    const row = data as { transfer_fee_percent?: number | string | null; transfer_vat_percent?: number | string | null } | null;
    return {
      fee_percent: clampPct(row?.transfer_fee_percent, DEFAULT_TRANSFER_FEE_PERCENT),
      vat_percent: clampPct(row?.transfer_vat_percent, DEFAULT_TRANSFER_VAT_PERCENT),
    };
  } catch {
    return { fee_percent: DEFAULT_TRANSFER_FEE_PERCENT, vat_percent: DEFAULT_TRANSFER_VAT_PERCENT };
  }
}

export async function setTransferFeeSettings(input: Partial<TransferFeeSettings>): Promise<{ ok: boolean; error?: string }> {
  const update: Record<string, number> = {};
  if (input.fee_percent !== undefined) update.transfer_fee_percent = clampPct(input.fee_percent, NaN as unknown as number);
  if (input.vat_percent !== undefined) update.transfer_vat_percent = clampPct(input.vat_percent, NaN as unknown as number);
  for (const [k, v] of Object.entries(update)) {
    if (!Number.isFinite(v)) return { ok: false, error: `invalid:${k}` };
  }
  if (Object.keys(update).length === 0) return { ok: false, error: 'nothing_to_save' };

  const { data: row, error: readError } = await supabaseServer
    .from('institution_settings')
    .select('id')
    .limit(1)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };
  if (!row) return { ok: false, error: 'missing_row' };
  const { error } = await supabaseServer
    .from('institution_settings')
    .update(update)
    .eq('id', (row as { id: string }).id);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/** fee = amount x fee%; vat = fee x vat%; total = fee + vat. Rounded to piastres. */
export function computeTransferFee(amount: number, settings: TransferFeeSettings): TransferFeeAmounts {
  const base = Math.max(Number(amount) || 0, 0);
  const fee = Math.round(base * (settings.fee_percent / 100) * 100) / 100;
  const vat = Math.round(fee * (settings.vat_percent / 100) * 100) / 100;
  return { fee, vat, total: Math.round((fee + vat) * 100) / 100 };
}

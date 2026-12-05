/**
 * Payment method shown on receipts, taken from the Paymob callback's source_data.
 * Only the type and a MASKED number are kept (last 4 digits; wallets keep the first 2
 * digits of the phone too). The full card or wallet number is never stored.
 */
export interface StoredPaymentMethod {
  kind: 'card' | 'wallet' | 'other';
  /** e.g. "•••• 2346" for a card, "01•••••5678" for a wallet. Absent when the number is not available. */
  masked?: string;
}

function digitsOf(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).replace(/\D/g, '') : '';
}

export function maskNumber(kind: StoredPaymentMethod['kind'], raw: unknown): string | undefined {
  const d = digitsOf(raw);
  if (d.length < 4) return undefined;
  const last4 = d.slice(-4);
  if (kind === 'wallet' && d.length >= 10) return `${d.slice(0, 2)}•••••${last4}`;
  return `•••• ${last4}`;
}

/** Builds the stored value from a Paymob transaction `obj.source_data`. Returns undefined when it says nothing. */
export function paymentMethodFromSourceData(sd: unknown): StoredPaymentMethod | undefined {
  if (!sd || typeof sd !== 'object') return undefined;
  const o = sd as Record<string, unknown>;
  const text = `${String(o.sub_type ?? '')} ${String(o.type ?? '')}`.toLowerCase();
  let kind: StoredPaymentMethod['kind'] | null = null;
  if (/wallet/.test(text)) kind = 'wallet';
  else if (/card/.test(text)) kind = 'card';
  else if (text.trim()) kind = 'other';
  if (!kind) return undefined;
  const masked = maskNumber(kind, o.pan);
  return masked ? { kind, masked } : { kind };
}

/** Arabic receipt rows for a stored method. Empty when nothing is stored. */
export function paymentMethodRows(m: unknown): Array<[string, string]> {
  if (!m || typeof m !== 'object') return [];
  const pm = m as StoredPaymentMethod;
  if (pm.kind !== 'card' && pm.kind !== 'wallet' && pm.kind !== 'other') return [];
  const label = pm.kind === 'card' ? 'بطاقة' : pm.kind === 'wallet' ? 'محفظة إلكترونية' : 'وسيلة أخرى';
  const rows: Array<[string, string]> = [['وسيلة الدفع', label]];
  if (typeof pm.masked === 'string' && pm.masked) rows.push([pm.kind === 'wallet' ? 'رقم المحفظة' : pm.kind === 'card' ? 'رقم البطاقة' : 'رقم الوسيلة', pm.masked]);
  return rows;
}

import { checkSettlementFee, type InquiryFeeResult, type VerifiedFee } from './gateway-fee-evidence';

const object = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

function minorUnits(value: unknown, scale: 1 | 100): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  const parts = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value));
  if (!parts || (scale === 1 && parts[2])) return undefined;
  const result = Number(parts[1]) * scale + (scale === 100 ? Number((parts[2] ?? '').padEnd(2, '0')) : 0);
  return Number.isSafeInteger(result) ? result : undefined;
}

/** Caller must bind the raw inquiry and any settlement evidence to the same verified transaction. */
export function inspectGatewayFeeInquiry(input: {
  provider: 'kashier' | 'paymob';
  environment: 'sandbox' | 'live';
  raw: unknown;
  gross: VerifiedFee;
  settlement?: VerifiedFee;
}): InquiryFeeResult {
  const root = object(input.raw);
  if (!root) return { kind: 'unavailable' };
  const { gross } = input;
  if (input.provider === 'kashier') {
    const order = object((object(root.body) ?? object(root.data) ?? root).order);
    const fee = minorUnits(order?.feeTrxAmount, 100);
    const vat = minorUnits(order?.feeVatAmount, 100);
    if (fee === undefined || vat === undefined) return { kind: 'unavailable' };
    const total = { currency: gross.currency, amountMinor: fee + vat };
    const checked = checkSettlementFee(gross, input.settlement, total);
    if (checked.kind === 'corroborated') return { kind: 'reported', fee: checked.fee };
    if (checked.kind === 'no_settlement_evidence' && total.amountMinor === 0 &&
        input.settlement?.currency === gross.currency && input.settlement.amountMinor === gross.amountMinor) {
      return { kind: 'reported', fee: total };
    }
    return { kind: 'unavailable' };
  }
  // Sandbox proved only the all-zero Paymob case. No nonzero field precedence or VAT rule is assumed.
  const paymobFee = minorUnits(root.accept_fees_cents_int, 1);
  const vat = minorUnits(root.vat_cents_int, 1);
  const grossMinor = minorUnits(root.amount_cents, 1);
  const competingFields = [root.merchant_commission, root.accept_fees, root.purchase_fees, object(root.order)?.commission_fees];
  const allAbsentOrZero = competingFields.every((v) => v == null || minorUnits(v, 1) === 0);
  const settlement = input.settlement ?? (minorUnits(root.settlement_amount_cents_int, 1) === 0 ? undefined : {
    currency: gross.currency, amountMinor: minorUnits(root.settlement_amount_cents_int, 1) ?? -1,
  });
  if (input.environment !== 'sandbox' || grossMinor !== gross.amountMinor || root.currency !== gross.currency || paymobFee !== 0 || vat !== 0 || !allAbsentOrZero ||
      (settlement && (settlement.currency !== gross.currency || settlement.amountMinor !== gross.amountMinor))) {
    return { kind: 'unavailable' };
  }
  return { kind: 'reported', fee: { amountMinor: 0, currency: gross.currency } };
}

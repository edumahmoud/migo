import { describe, expect, test } from 'bun:test';
import { hasGatewayTransaction } from '@/lib/finance/refund-service';

/**
 * The single-row refund used to decide "electronic or manual" from the ledger's own
 * provider_payment_id. A Kashier ledger row whose reference had not been posted yet
 * therefore read as a cash payment, and the admin saw «لا توجد معاملة إلكترونية» for an
 * order that had TX-… on its payments row. The decision now takes the payments row as
 * the fallback and only accepts a reference the gateway itself would recognise.
 */
const KASHIER = '099edcb8-d156-4aee-be4e-cc40ae2ef2b9';
const PAYMOB = 'c191563a-a4a1-475f-9a62-709a9d9dd9b9';

describe('a Kashier-paid order is an electronic transaction', () => {
  test('the ledger reference alone is enough', () => {
    expect(hasGatewayTransaction(KASHIER, 'TX-5565791866')).toBe(true);
  });

  test('a reference taken from the payments row is enough', () => {
    // ledger.provider_payment_id was empty; the fallback read this from payments.
    expect(hasGatewayTransaction(KASHIER, 'TX-5565791870')).toBe(true);
  });

  test('the trailing order uuid does not confuse it', () => {
    expect(hasGatewayTransaction(KASHIER, 'TX-5565791866:4a3258d5-7064-4068-88ac-3e66d9582530')).toBe(true);
  });

  test('a Paymob numeric id still counts', () => {
    expect(hasGatewayTransaction(PAYMOB, '512345678')).toBe(true);
  });

  test('our own markers are not gateway transactions', () => {
    for (const ref of ['free_a33feadc', 'manual_cash', 'order_abc', 'force_activate', '', null]) {
      expect(hasGatewayTransaction(KASHIER, ref)).toBe(false);
    }
  });

  test('no gateway on the row means manual, whatever the reference', () => {
    expect(hasGatewayTransaction(null, 'TX-5565791866')).toBe(false);
  });
});

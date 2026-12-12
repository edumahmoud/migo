import { gatewayTransactionRefFromReference } from '../utils';

describe('gatewayTransactionRefFromReference', () => {
  it('keeps the numeric Paymob transaction id', () => {
    expect(gatewayTransactionRefFromReference('paymob', '587497310')).toBe('587497310');
  });

  it('drops the order suffix of a cart payment', () => {
    expect(gatewayTransactionRefFromReference('paymob', '587497310:faa3ed74-72f2-4a2d-961f-989485f66c43')).toBe('587497310');
  });

  it('returns the Kashier transaction reference as stored', () => {
    expect(gatewayTransactionRefFromReference('kashier', 'TX-1234567-ABC')).toBe('TX-1234567-ABC');
  });

  it('never returns one of our own placeholder ids', () => {
    for (const ref of ['manual_agent_1', 'free_abc', 'force_x', 'gateway_abc', 'verify_abc', 'timefallback_abc', 'order_abc', 'refund_abc']) {
      expect(gatewayTransactionRefFromReference('paymob', ref)).toBeNull();
      expect(gatewayTransactionRefFromReference('kashier', ref)).toBeNull();
    }
  });

  it('returns null for empty values and for a non-numeric Paymob reference', () => {
    expect(gatewayTransactionRefFromReference('paymob', null)).toBeNull();
    expect(gatewayTransactionRefFromReference('paymob', '   ')).toBeNull();
    expect(gatewayTransactionRefFromReference('paymob', 'TX-1')).toBeNull();
  });

  it('splits a reference generically when the provider is unknown', () => {
    expect(gatewayTransactionRefFromReference(null, 'TX-9:order-uuid')).toBe('TX-9');
  });
});

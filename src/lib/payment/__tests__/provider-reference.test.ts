import { describe, expect, it } from 'bun:test';
import { isGatewayReferenceFor, isInternalReference, zeroGatewayFeeIsAnomaly } from '../provider-reference';

describe('provider references', () => {
  it('recognises our own placeholders', () => {
    for (const ref of ['order_123', 'free_abc', 'fallback_1', 'sess_9']) {
      expect(isInternalReference(ref)).toBe(true);
      expect(isGatewayReferenceFor('paymob', ref)).toBe(false);
      expect(isGatewayReferenceFor('kashier', ref)).toBe(false);
    }
  });

  it('accepts a Paymob numeric reference only for Paymob', () => {
    expect(isGatewayReferenceFor('paymob', '628045496')).toBe(true);
    expect(isGatewayReferenceFor('kashier', '628045496')).toBe(false);
  });

  it("accepts Kashier's TX- id and session uuid, and stops calling them anomalies", () => {
    expect(isGatewayReferenceFor('kashier', 'TX-5565791818')).toBe(true);
    expect(isGatewayReferenceFor('kashier', '9ad06b17-755b-4e21-9774-aff3e2726ac9')).toBe(true);
    expect(isGatewayReferenceFor('paymob', 'TX-5565791818')).toBe(false);
  });

  it('does not guess for a gateway it does not know', () => {
    expect(isGatewayReferenceFor('fawry', 'REF-123')).toBe(true);
    expect(isGatewayReferenceFor(null, 'REF-123')).toBe(true);
  });

  it('treats an empty reference as no reference', () => {
    expect(isGatewayReferenceFor('kashier', '')).toBe(false);
    expect(isGatewayReferenceFor('paymob', null)).toBe(false);
  });

  it('treats a zero fee as an anomaly for every gateway that has a tariff', () => {
    expect(zeroGatewayFeeIsAnomaly('paymob')).toBe(true);
    expect(zeroGatewayFeeIsAnomaly('Kashier')).toBe(true);
  });

  it('accepts a zero fee when no tariff exists to charge', () => {
    expect(zeroGatewayFeeIsAnomaly('Kashier', false)).toBe(false);
    expect(zeroGatewayFeeIsAnomaly('paymob', false)).toBe(false);
    expect(zeroGatewayFeeIsAnomaly(null, true)).toBe(false);
  });
});

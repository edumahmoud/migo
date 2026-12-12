import { expect, mock, test } from 'bun:test';
import { allocateActualGatewayFee, checkSettlementFee, decideGatewayFeePosting, planFeeJobPosting, type InquiryFeeResult } from '../gateway-fee-evidence';

const fee = { currency: 'EGP', amountMinor: 125 };
const fresh = { currency: 'EGP', hasPostedLedger: false, hasSettledPayoutOrCompletedTransfer: false };
const inquiry = (result: InquiryFeeResult) => mock(async () => result);

test('authenticated callback supplies a fee, including explicit zero, without inquiry', async () => {
  const inquire = inquiry({ kind: 'unavailable' });
  for (const amountMinor of [125, 0]) {
    const authenticatedCallbackFee = { ...fee, amountMinor };
    expect(await decideGatewayFeePosting({ ...fresh, authenticatedCallbackFee, inquire }))
      .toEqual({ kind: 'actual', source: 'callback', fee: authenticatedCallbackFee });
  }
  expect(inquire).not.toHaveBeenCalled();
});

test('uses the inquiry when there is no authenticated callback fee', async () => {
  const inquire = inquiry({ kind: 'reported', fee });
  expect(await decideGatewayFeePosting({ ...fresh, inquire })).toEqual({ kind: 'actual', source: 'inquiry', fee });
  expect(inquire).toHaveBeenCalledTimes(1);
});

test('only confirmed absence falls back; an outage or malformed fee stays pending', async () => {
  expect(await decideGatewayFeePosting({ ...fresh, inquire: inquiry({ kind: 'confirmed_absent' }) })).toEqual({ kind: 'configured_fallback' });
  expect(await decideGatewayFeePosting({ ...fresh, inquire: inquiry({ kind: 'unavailable' }) })).toEqual({ kind: 'awaiting_provider' });
  expect(await decideGatewayFeePosting({ ...fresh, inquire: inquiry({ kind: 'reported', fee: { ...fee, currency: 'USD' } }) })).toEqual({ kind: 'awaiting_provider' });
  expect(await decideGatewayFeePosting({ ...fresh, inquire: async () => { throw new Error('timeout'); } })).toEqual({ kind: 'awaiting_provider' });
});

test('posted ledger or settled payout/completed transfer is skipped even with a new fee', async () => {
  const inquire = inquiry({ kind: 'reported', fee });
  for (const lock of [{ hasPostedLedger: true }, { hasSettledPayoutOrCompletedTransfer: true }]) {
    expect(await decideGatewayFeePosting({ ...fresh, ...lock, authenticatedCallbackFee: fee, inquire })).toEqual({ kind: 'historical_untouched' });
  }
  expect(inquire).not.toHaveBeenCalled();
});

test('a multi-order transaction fee is allocated once, with the same split on replay', () => {
  const orders = [{ id: 'b', paidMinor: 100 }, { id: 'a', paidMinor: 100 }, { id: 'c', paidMinor: 100 }];
  const parts = allocateActualGatewayFee(5, orders);
  expect(parts).toEqual(new Map([['a', 2], ['b', 2], ['c', 1]]));
  expect(allocateActualGatewayFee(5, [...orders].reverse())).toEqual(parts);
  expect(allocateActualGatewayFee(5, [orders[0], orders[0]])).toBeNull();
});

test('Kashier sandbox: gross less settled agrees with the reported base fee plus VAT', () => {
  const egp = (amountMinor: number) => ({ currency: 'EGP', amountMinor });
  expect(checkSettlementFee(egp(10_000), egp(9_430), egp(500 + 70)))
    .toEqual({ kind: 'corroborated', fee: egp(570) });
});

test('missing, nonpositive, gross-or-higher, mismatched or fractional settlements do not trigger the check', () => {
  const gross = { currency: 'EGP', amountMinor: 10_000 };
  for (const settled of [undefined, ...[0, -1, 10_000, 10_001, 9430.5].map((amountMinor) => ({ ...gross, amountMinor })), { currency: 'USD', amountMinor: 9430 }]) {
    expect(checkSettlementFee(gross, settled)).toEqual({ kind: 'no_settlement_evidence' });
  }
});

test('a lower net payout without a matching confirmed fee remains unattributed', () => {
  const gross = { currency: 'EGP', amountMinor: 10_000 };
  const settled = { ...gross, amountMinor: 9_000 };
  const result = { kind: 'unattributed_deduction' as const, deducted: { ...gross, amountMinor: 1_000 } };
  expect(checkSettlementFee(gross, settled)).toEqual(result);
  expect(checkSettlementFee(gross, settled, { ...gross, amountMinor: 570 })).toEqual(result);
});

const jobGross = { currency: 'EGP', amountMinor: 10_000 };
const sibling = (id: string) => ({ id, paidMinor: 5_000, hasLedger: false, hasSettledPayoutOrCompletedTransfer: false });
const jobFee = { kind: 'actual' as const, source: 'inquiry' as const, fee: { ...jobGross, amountMinor: 571 } };

test('posting plan rejects partial sibling sets and skips the whole job if any sibling is historical', () => {
  const orders = [sibling('a'), sibling('b')];
  expect(planFeeJobPosting({ decision: jobFee, gross: jobGross, orders: orders.slice(0, 1) })).toEqual({ kind: 'allocation_mismatch' });
  for (const lock of [{ hasLedger: true }, { hasSettledPayoutOrCompletedTransfer: true }]) {
    expect(planFeeJobPosting({ decision: jobFee, gross: jobGross, orders: [orders[0], { ...orders[1], ...lock }] }))
      .toEqual({ kind: 'historical_untouched' });
  }
  expect(planFeeJobPosting({ decision: jobFee, gross: jobGross, orders }))
    .toEqual({ kind: 'ready', source: 'inquiry', allocations: new Map([['a', 286], ['b', 285]]) });
});

test('the fee job cannot fill an unanswered inquiry with configured snapshots', () => {
  const job = { gross: jobGross, orders: [sibling('a'), sibling('b')], configuredFeeMinorByOrder: new Map([['a', 150], ['b', 180]]) };
  expect(planFeeJobPosting({ ...job, decision: { kind: 'awaiting_provider' } })).toEqual({ kind: 'awaiting_provider' });
  expect(planFeeJobPosting({ ...job, decision: { kind: 'configured_fallback' } }))
    .toEqual({ kind: 'ready', source: 'configured_fallback', allocations: job.configuredFeeMinorByOrder });
});

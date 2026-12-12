/**
 * The drain's rules, pinned: it prices what is waiting, never touches a figure
 * that is already known, and never spins forever on a job the provider keeps
 * refusing.
 */
import { describe, expect, it } from 'bun:test';
import { MAX_FEE_JOB_ATTEMPTS, decideDrain } from '../gateway-fee-drain';
import { jobReasonFor } from '../gateway-fee-job-reason';

const job = (over: Partial<{ state: string; fee_minor: number | null; provider_txn_id: string; attempts: number }> = {}) => ({
  state: 'awaiting_evidence',
  fee_minor: null,
  provider_txn_id: 'TX-5565791854',
  attempts: 0,
  ...over,
});

describe('decideDrain', () => {
  it('prices a waiting job that has a provider reference', () => {
    expect(decideDrain(job())).toEqual({ action: 'fetch' });
  });

  it('never re-prices a job whose fee is already known', () => {
    expect(decideDrain(job({ fee_minor: 570 }))).toEqual({ action: 'skip', why: 'already_priced' });
    expect(decideDrain(job({ fee_minor: 0 }))).toEqual({ action: 'skip', why: 'already_priced' });
  });

  it('leaves a posted job alone', () => {
    expect(decideDrain(job({ state: 'posted', fee_minor: 570 }))).toEqual({ action: 'skip', why: 'not_waiting' });
  });

  it('refuses to look anything up without the provider reference', () => {
    expect(decideDrain(job({ provider_txn_id: '  ' }))).toEqual({ action: 'skip', why: 'no_reference' });
  });

  it('stops retrying a job the provider keeps refusing', () => {
    expect(decideDrain(job({ attempts: MAX_FEE_JOB_ATTEMPTS }))).toEqual({ action: 'skip', why: 'too_many_attempts' });
  });
});

describe('jobReasonFor', () => {
  it('separates an unreachable provider from a provider with no fee fields', () => {
    expect(jobReasonFor({ provider: 'kashier', transactionId: 'TX-1', kind: 'provider_unavailable', detail: '404' }))
      .toBe('provider_unavailable');
    expect(jobReasonFor({ provider: 'kashier', transactionId: 'TX-1', kind: 'fee_components_missing', detail: 'no order block' }))
      .toBe('fee_components_missing');
    expect(jobReasonFor({ provider: 'paymob', transactionId: '1', kind: 'provider_not_wired', detail: '' }))
      .toBe('provider_not_wired');
  });
});

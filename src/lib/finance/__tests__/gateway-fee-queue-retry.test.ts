import { describe, expect, it } from 'bun:test';
import { MAX_FEE_JOB_ATTEMPTS, decideDrain } from '../gateway-fee-drain';

const job = (over: Partial<Parameters<typeof decideDrain>[0]> = {}) => ({
  state: 'awaiting_evidence', fee_minor: null, provider_txn_id: 'TX-1', attempts: 0, ...over,
});

// The queue screen offers «إعادة المحاولة» only on the rows the drain would
// actually price, so a second click can never post twice.
describe('gateway fee queue retry', () => {
  it('a waiting job with a reference is retryable', () => {
    expect(decideDrain(job()).action).toBe('fetch');
  });

  it('a posted job is never retried', () => {
    expect(decideDrain(job({ state: 'posted', fee_minor: 570 }))).toEqual({ action: 'skip', why: 'not_waiting' });
  });

  it('a job that already carries a fee is skipped even if its state lags', () => {
    expect(decideDrain(job({ fee_minor: 570 }))).toEqual({ action: 'skip', why: 'already_priced' });
  });

  it('a job with no provider reference is skipped, not guessed at', () => {
    expect(decideDrain(job({ provider_txn_id: '   ' }))).toEqual({ action: 'skip', why: 'no_reference' });
  });

  it('a job past its attempts stops being offered', () => {
    expect(decideDrain(job({ attempts: MAX_FEE_JOB_ATTEMPTS }))).toEqual({ action: 'skip', why: 'too_many_attempts' });
  });

  it('running the same job twice: the second run finds it already priced', () => {
    const first = decideDrain(job());
    expect(first.action).toBe('fetch');
    // After a successful posting the job is `posted` and carries its fee.
    expect(decideDrain(job({ state: 'posted', fee_minor: 570, attempts: 1 })).action).toBe('skip');
  });
});

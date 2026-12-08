import { describe, expect, it } from 'bun:test';
import { webhookEventIdentity, sha256Hex } from '../webhook-event-key';

const paymob = (obj: Record<string, unknown>) => JSON.stringify({ type: 'TRANSACTION', obj });

describe('webhookEventIdentity', () => {
  it('keys a payment on the provider transaction id', () => {
    const id = webhookEventIdentity(paymob({ id: 998877, success: true }), 'paymob');
    expect(id.key).toBe('paymob:tx:998877');
    expect(id.kind).toBe('payment');
    expect(id.transactionId).toBe('998877');
  });

  it('the same transaction in a different envelope keeps one key', () => {
    const a = webhookEventIdentity(paymob({ id: 998877, success: true }), 'paymob');
    const b = webhookEventIdentity(paymob({ id: 998877, success: true, retried: true }), 'paymob');
    expect(b.key).toBe(a.key);
    // the stored hash still differs: the row keeps the exact bytes it first saw
    expect(b.payloadHash).not.toBe(a.payloadHash);
  });

  it('recognises a refund by its parent transaction', () => {
    const id = webhookEventIdentity(paymob({ id: 445566, parent_transaction: { id: 998877 }, success: true }), 'paymob');
    expect(id.kind).toBe('refund');
    expect(id.key).toBe('paymob:tx:445566');
  });

  it('falls back to a body hash when the callback carries no id', () => {
    const body = JSON.stringify({ event: 'ping' });
    const id = webhookEventIdentity(body, 'kashier');
    expect(id.transactionId).toBeNull();
    expect(id.key).toBe(`kashier:sha:${sha256Hex(body)}`);
  });

  it('is stable for a byte-identical replay without an id', () => {
    const body = '{"event":"ping"}';
    expect(webhookEventIdentity(body, 'x').key).toBe(webhookEventIdentity(body, 'x').key);
  });

  it('keeps providers apart, so one provider cannot burn another key', () => {
    const a = webhookEventIdentity(paymob({ id: 1 }), 'paymob');
    const b = webhookEventIdentity(paymob({ id: 1 }), 'fawry');
    expect(a.key).not.toBe(b.key);
  });

  it('survives a body that is not JSON', () => {
    const id = webhookEventIdentity('not json at all', 'paymob');
    expect(id.kind).toBe('unknown');
    expect(id.key.startsWith('paymob:sha:')).toBe(true);
  });
});

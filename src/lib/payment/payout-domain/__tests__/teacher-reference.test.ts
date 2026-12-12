import { describe, expect, it } from 'bun:test';
import { teacherPayoutReference } from '../teacher-reference';
import { generateTransactionCode, isGeneratedTransactionCode } from '@/lib/payment/utils';

describe('teacherPayoutReference', () => {
  it('shows exactly the number the admin typed for a manual settlement', () => {
    expect(teacherPayoutReference({ transfer_reference: '10203040', provider_reference: 'TX-20261212-7VVA' })).toBe('10203040');
  });

  it('never shows our own generated code as the reference', () => {
    expect(teacherPayoutReference({ transfer_reference: null, provider_reference: 'TX-20261212-7VVA' })).toBeNull();
  });

  it('keeps the gateway reference of an automatic settlement', () => {
    expect(teacherPayoutReference({ transfer_reference: null, provider_reference: 'PMB-8874123' })).toBe('PMB-8874123');
  });

  it('shows nothing when the row has no reference at all', () => {
    expect(teacherPayoutReference({ transfer_reference: null, provider_reference: null })).toBeNull();
    expect(teacherPayoutReference({})).toBeNull();
    expect(teacherPayoutReference({ transfer_reference: '   ', provider_reference: '  ' })).toBeNull();
  });

  it('trims a typed number without changing it', () => {
    expect(teacherPayoutReference({ transfer_reference: ' 10203040 ' })).toBe('10203040');
  });

  it('does not show our own payout id when the gateway returned no reference', () => {
    const id = '5f0e6a3c-1111-4c1d-9f6b-2c3d4e5f6a7b';
    expect(teacherPayoutReference({ id, provider_reference: id })).toBeNull();
  });

  it('still shows a real gateway reference on a row that has an id', () => {
    const id = '5f0e6a3c-1111-4c1d-9f6b-2c3d4e5f6a7b';
    expect(teacherPayoutReference({ id, provider_reference: 'PMB-8874123' })).toBe('PMB-8874123');
  });

  it('does not present a gateway reference while the payout is not completed', () => {
    expect(teacherPayoutReference({ status: 'pending', provider_reference: 'PMB-8874123' })).toBeNull();
    expect(teacherPayoutReference({ status: 'processing', provider_reference: 'PMB-8874123' })).toBeNull();
    expect(teacherPayoutReference({ status: 'failed', provider_reference: 'PMB-8874123' })).toBeNull();
    expect(teacherPayoutReference({ status: 'completed', provider_reference: 'PMB-8874123' })).toBe('PMB-8874123');
  });

  it('still shows the typed transfer number on a manual settlement', () => {
    expect(teacherPayoutReference({ status: 'completed', transfer_reference: '10203040' })).toBe('10203040');
  });

  it('keeps leading zeros in the typed number', () => {
    expect(teacherPayoutReference({ transfer_reference: '0010203040' })).toBe('0010203040');
  });

  it('recognises the generator output as internal', () => {
    const code = generateTransactionCode();
    expect(isGeneratedTransactionCode(code)).toBe(true);
    expect(teacherPayoutReference({ provider_reference: code })).toBeNull();
  });
});

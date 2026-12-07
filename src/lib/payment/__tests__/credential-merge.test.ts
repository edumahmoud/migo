import { describe, expect, test } from 'bun:test';
import {
  getProviderSchema,
  mergeCredentialUpdate,
  validateRequiredCredentialFields,
} from '@/lib/payment/provider-schemas';

const paymobSchema = getProviderSchema('paymob')!;

const storedPaymobCredentials = {
  secretKey: 'egy_sk_test_stored',
  publicKey: '',
  hmacSecret: 'stored-hmac',
  integrationIds: [6085002],
};

describe('mergeCredentialUpdate', () => {
  test('a single new field keeps every stored secret', () => {
    const merged = mergeCredentialUpdate(storedPaymobCredentials, {
      publicKey: 'egy_pk_test_new',
    });

    expect(merged.secretKey).toBe('egy_sk_test_stored');
    expect(merged.hmacSecret).toBe('stored-hmac');
    expect(merged.integrationIds).toEqual([6085002]);
    expect(merged.publicKey).toBe('egy_pk_test_new');
  });

  test('blank values mean "leave it alone", not "erase it"', () => {
    const merged = mergeCredentialUpdate(storedPaymobCredentials, {
      secretKey: '',
      hmacSecret: '   ',
      integrationIds: [],
      publicKey: undefined,
    });

    expect(merged).toEqual(storedPaymobCredentials);
  });

  test('null and undefined are ignored', () => {
    const merged = mergeCredentialUpdate({ a: '1', b: '2' }, { a: null, b: undefined });
    expect(merged).toEqual({ a: '1', b: '2' });
  });

  test('an existing value is replaced when a new one is provided', () => {
    const merged = mergeCredentialUpdate(storedPaymobCredentials, {
      secretKey: 'egy_sk_test_rotated',
      integrationIds: [7777777],
    });

    expect(merged.secretKey).toBe('egy_sk_test_rotated');
    expect(merged.integrationIds).toEqual([7777777]);
    expect(merged.hmacSecret).toBe('stored-hmac');
  });

  test('works with nothing stored yet', () => {
    expect(mergeCredentialUpdate(null, { publicKey: 'pk' })).toEqual({ publicKey: 'pk' });
    expect(mergeCredentialUpdate(undefined, undefined)).toEqual({});
  });

  test('the stored object is not mutated', () => {
    const stored = { ...storedPaymobCredentials };
    mergeCredentialUpdate(stored, { publicKey: 'egy_pk_test_new' });
    expect(stored.publicKey).toBe('');
  });
});

describe('partial credential update validation', () => {
  test('saving only the public key passes once merged with what is stored', () => {
    const merged = mergeCredentialUpdate(storedPaymobCredentials, {
      publicKey: 'egy_pk_test_new',
    });

    expect(validateRequiredCredentialFields(paymobSchema, merged)).toEqual([]);
  });

  test('the same partial payload alone would be rejected — the merge is what saves it', () => {
    const missing = validateRequiredCredentialFields(paymobSchema, {
      publicKey: 'egy_pk_test_new',
    });

    expect(missing).toContain('Secret Key');
    expect(missing).toContain('HMAC Secret');
    expect(missing).toContain('Card Integration IDs');
  });

  test('a gateway that never had the required fields still fails', () => {
    const merged = mergeCredentialUpdate({}, { publicKey: 'egy_pk_test_new' });
    expect(validateRequiredCredentialFields(paymobSchema, merged).length).toBeGreaterThan(0);
  });
});

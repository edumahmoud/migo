import { describe, it, expect } from 'bun:test';
import {
  buildRecipient,
  normalizeEgyptMobile,
  resolveBankCode,
  validateAmountForIssuer,
} from '../paymob-recipient';

describe('normalizeEgyptMobile', () => {
  it('accepts local and international forms', () => {
    expect(normalizeEgyptMobile('01012345678')).toBe('01012345678');
    expect(normalizeEgyptMobile('+201012345678')).toBe('01012345678');
    expect(normalizeEgyptMobile('00201112345678')).toBe('01112345678');
    expect(normalizeEgyptMobile('010 1234 5678')).toBe('01012345678');
    expect(normalizeEgyptMobile('1012345678')).toBe('01012345678');
  });
  it('rejects junk', () => {
    expect(normalizeEgyptMobile('12345')).toBeNull();
    expect(normalizeEgyptMobile('01312345678')).toBeNull();
    expect(normalizeEgyptMobile('')).toBeNull();
  });
});

describe('buildRecipient wallet', () => {
  const base = { holder_name: 'Ahmed Mohamed Ali' };
  it('maps prefixes to issuers', () => {
    const v = buildRecipient('wallet', { ...base, wallet_number: '01012345678' });
    const e = buildRecipient('wallet', { ...base, wallet_number: '01112345678' });
    const o = buildRecipient('wallet', { ...base, wallet_number: '01212345678' });
    expect(v.ok && v.recipient.issuer).toBe('vodafone');
    expect(e.ok && e.recipient.issuer).toBe('etisalat');
    expect(o.ok && o.recipient.issuer).toBe('orange');
  });
  it('rejects WE (015) clearly', () => {
    const r = buildRecipient('wallet', { ...base, wallet_number: '01512345678' });
    expect(r.ok).toBe(false);
  });
  it('rejects missing name or bad number', () => {
    expect(buildRecipient('wallet', { wallet_number: '01012345678' }).ok).toBe(false);
    expect(buildRecipient('wallet', { ...base, wallet_number: '123' }).ok).toBe(false);
  });
});

describe('buildRecipient bank_account', () => {
  it('maps bank name to code and strips spaces', () => {
    const r = buildRecipient('bank_account', {
      holder_name: 'Sara Hassan', bank_name: 'Commercial International Bank', account_number: '1234 5678 9012',
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.recipient.issuer).toBe('instant_bank');
      expect(r.recipient.bankCode).toBe('CIB');
      expect(r.recipient.bankCardNumber).toBe('123456789012');
    }
  });
  it('rejects unknown banks instead of guessing', () => {
    const r = buildRecipient('bank_account', { holder_name: 'Sara Hassan', bank_name: 'Some Unknown Bank', account_number: '1234567890' });
    expect(r.ok).toBe(false);
  });
  it('uses IBAN when there is no account number', () => {
    const r = buildRecipient('bank_account', { holder_name: 'Sara Hassan', bank_name: 'CIB', iban: 'EG380019000500000000263180002' });
    expect(r.ok && r.recipient.bankCardNumber).toBe('EG380019000500000000263180002');
  });
});

describe('unsupported types and amounts', () => {
  it('rejects bank_card and instapay', () => {
    expect(buildRecipient('bank_card', { holder_name: 'Sara Hassan' }).ok).toBe(false);
    expect(buildRecipient('instapay', { holder_name: 'Sara Hassan' }).ok).toBe(false);
  });
  it('enforces the 112 EGP bank minimum only for banks', () => {
    expect(validateAmountForIssuer('instant_bank', 100)).not.toBeNull();
    expect(validateAmountForIssuer('instant_bank', 112)).toBeNull();
    expect(validateAmountForIssuer('vodafone', 10)).toBeNull();
    expect(validateAmountForIssuer('vodafone', 0)).not.toBeNull();
  });
  it('resolveBankCode handles direct codes and Arabic names', () => {
    expect(resolveBankCode('nbe')).toBe('NBE');
    expect(resolveBankCode('بنك مصر')).toBe('MISR');
    expect(resolveBankCode('')).toBeNull();
  });
});

import { describe, expect, it } from 'bun:test';
import { isConfirmTextValid } from './confirm-text';

describe('isConfirmTextValid', () => {
  it('passes when no word is required', () => {
    expect(isConfirmTextValid('', undefined)).toBe(true);
    expect(isConfirmTextValid('anything', null)).toBe(true);
  });

  it('requires the exact word', () => {
    expect(isConfirmTextValid('DELETE', 'DELETE')).toBe(true);
    expect(isConfirmTextValid('  DELETE  ', 'DELETE')).toBe(true);
  });

  it('rejects empty, partial and differently-cased input', () => {
    expect(isConfirmTextValid('', 'DELETE')).toBe(false);
    expect(isConfirmTextValid('DELET', 'DELETE')).toBe(false);
    expect(isConfirmTextValid('delete', 'DELETE')).toBe(false);
    expect(isConfirmTextValid('DELETE NOW', 'DELETE')).toBe(false);
  });
});

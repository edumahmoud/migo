import { describe, expect, test } from 'bun:test';
import { readInsufficientCoins, InsufficientCoinsError, INSUFFICIENT_COINS_CODE } from '../insufficient';

/**
 * The client's reading of the Coins refusal.
 *
 * The dialog's numbers come from this response and nowhere else, so a body that is not the gate's
 * 402 must never be mistaken for one — the caller then keeps its own error path.
 */
describe('readInsufficientCoins', () => {
  test('reads the balance and the coins needed from the gate refusal', () => {
    const info = readInsufficientCoins(402, { success: false, code: INSUFFICIENT_COINS_CODE, coins_needed: 4, balance: 0 });
    expect(info).toEqual({ balance: 0, needed: 4 });
  });

  test('a 402 without the gate code is not a coin refusal', () => {
    expect(readInsufficientCoins(402, { code: 'SOMETHING_ELSE', balance: 0, coins_needed: 4 })).toBeNull();
    expect(readInsufficientCoins(402, null)).toBeNull();
    expect(readInsufficientCoins(402, 'plain text')).toBeNull();
  });

  test('any other status is left to the caller', () => {
    const body = { code: INSUFFICIENT_COINS_CODE, coins_needed: 4, balance: 0 };
    expect(readInsufficientCoins(200, body)).toBeNull();
    expect(readInsufficientCoins(500, body)).toBeNull();
  });

  test('missing numbers read as zero rather than NaN in the dialog', () => {
    const info = readInsufficientCoins(402, { code: INSUFFICIENT_COINS_CODE });
    expect(info).toEqual({ balance: 0, needed: 0 });
  });

  test('the error carries the same numbers to the enclosing catch', () => {
    const error = new InsufficientCoinsError({ balance: 2, needed: 10 });
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('InsufficientCoinsError');
    expect(error.info).toEqual({ balance: 2, needed: 10 });
  });
});

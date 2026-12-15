import { describe, expect, test } from 'bun:test';
import { COIN_ACTIONS, chargeRefKey, coinsFor, unitsFor } from '../pricing';

describe('coin pricing units', () => {
  test('a summary is priced per 1,000 characters with a floor', () => {
    expect(coinsFor('summary', { chars: 0 })).toBe(COIN_ACTIONS.summary.minCoins);
    expect(coinsFor('summary', { chars: 1000 })).toBe(4);
    expect(coinsFor('summary', { chars: 1001 })).toBe(8);
    expect(coinsFor('summary', { chars: 50_000 })).toBe(200);
  });

  test('a quiz is priced per question and never free', () => {
    expect(unitsFor('study_quiz', { questions: 0 })).toBe(1);
    expect(coinsFor('study_quiz', { questions: 20 })).toBe(40);
  });

  test('OCR is priced per page', () => {
    expect(coinsFor('ocr_page', { pages: 45 })).toBe(90);
    expect(coinsFor('ocr_page', {})).toBe(2);
  });

  test('a single job action always costs its minimum', () => {
    expect(coinsFor('ai_format', {})).toBe(2);
    expect(coinsFor('study_grade', {})).toBe(1);
    expect(coinsFor('study_explain', {})).toBe(1);
  });

  test('the charge reference is stable for the same produced item', () => {
    expect(chargeRefKey('summary', 'abc')).toBe('summary:abc');
    expect(chargeRefKey('summary', 'abc')).toBe(chargeRefKey('summary', 'abc'));
  });
});

import { describe, expect, test } from 'bun:test';
import { receiptLineDescription } from '@/lib/finance/receipt-line';

describe('receipt line: course and plan', () => {
  test('the plan the student bought is printed next to the course', () => {
    expect(receiptLineDescription('الرياضيات (ABC123)', 'شهري')).toBe('الرياضيات (ABC123) — شهري');
  });

  test('an older order with no plan prints the course alone', () => {
    expect(receiptLineDescription('الرياضيات (ABC123)', null)).toBe('الرياضيات (ABC123)');
    expect(receiptLineDescription('الرياضيات (ABC123)', '   ')).toBe('الرياضيات (ABC123)');
  });

  test('a missing course name never prints an empty line', () => {
    expect(receiptLineDescription(null, 'شهري')).toBe('- — شهري');
    expect(receiptLineDescription('', '')).toBe('-');
  });
});

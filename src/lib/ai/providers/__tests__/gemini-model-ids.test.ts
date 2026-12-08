import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const GEMINI = readFileSync('src/lib/ai/providers/gemini.ts', 'utf8');
const TYPES = readFileSync('src/lib/ai/types.ts', 'utf8');

// Deprecated on the Gemini API: requests to these IDs are now re-routed
// server-side (2.5-flash → 3.5-flash-lite, 2.5-pro → 3.8-flash).
const DEPRECATED = /gemini-2\.5-(flash|pro)\b/;

describe('gemini model ids name the current models', () => {
  test('the primary and heavy models are the current replacements', () => {
    expect(GEMINI).toContain("'gemini-3.5-flash-lite'");
    expect(GEMINI).toContain("'gemini-3.8-flash'");
  });

  test('no model constant is assigned a deprecated id', () => {
    const assignment = /const\s+\w*MODEL\w*\s*=\s*[^\n]*gemini-2\.5-/;
    expect(assignment.test(GEMINI)).toBe(false);
    expect(assignment.test(TYPES)).toBe(false);
  });

  test('every model call goes through the constants, never an inline id', () => {
    const calls = GEMINI.match(/getGenerativeModel\(\{[^}]*\}/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call).not.toMatch(/model:\s*['"`]/);
    }
  });

  test('the deprecated ids survive only as documentation, not as values', () => {
    const lines = GEMINI.split('\n').filter((line) => DEPRECATED.test(line));
    for (const line of lines) {
      expect(line.trimStart().startsWith('//')).toBe(true);
    }
  });

  test('both ids can be overridden by env', () => {
    expect(GEMINI).toContain('GEMINI_PRIMARY_MODEL');
    expect(GEMINI).toContain('GEMINI_HEAVY_MODEL');
  });
});

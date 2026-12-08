import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

// Mirrors notifications_type_check in the database. A literal type outside this
// list makes the INSERT fail, so the notification is silently dropped and an
// ops alert is raised (this happened with 'manual_activation_result').
const ALLOWED = new Set([
  'assignment', 'grade', 'enrollment', 'file', 'file_request', 'system', 'attendance',
  'link_request', 'lecture', 'chat', 'report', 'poll', 'team_message', 'quiz', 'payout',
  'refund_request', 'refund_request_result',
]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (name === 'node_modules' || name === '__tests__') continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe('notification types', () => {
  test('every literal type passed to notifyUser/notifyUsers is allowed by the database', () => {
    const bad: string[] = [];
    for (const file of walk('src')) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(/notifyUsers?\(\s*[^,()]+(?:\([^)]*\))?[^,]*,\s*'([a-z_]+)'/g)) {
        if (!ALLOWED.has(m[1])) bad.push(`${file}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});

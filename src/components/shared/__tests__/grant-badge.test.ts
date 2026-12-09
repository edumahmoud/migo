import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const SUBJECTS = readFileSync('src/components/shared/subjects-section.tsx', 'utf8');
const AR = readFileSync('src/i18n/messages/ar.json', 'utf8');
const EN = readFileSync('src/i18n/messages/en.json', 'utf8');

describe('an admin-granted course is labelled as a grant, not as paid', () => {
  test('the card checks the enrolment method', () => {
    expect(SUBJECTS).toContain("enrollment_method === 'admin_grant'");
    expect(SUBJECTS).toContain("t('subjectsSection.grantedBadge')");
  });

  test('the label exists in both languages', () => {
    expect(AR).toContain('"grantedBadge"');
    expect(EN).toContain('"grantedBadge"');
  });
});

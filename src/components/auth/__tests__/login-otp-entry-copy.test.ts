import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const login = readFileSync('src/components/auth/login-form.tsx', 'utf8');

/**
 * The sign-in entry may only advertise a method that works right now. It used to say OTP and open a
 * Telegram panel; then it named WhatsApp while WhatsApp sign-in was switched off. Both are the same
 * mistake: a label promising something the next screen cannot do.
 */
test('the login entry names the channel only when that channel can deliver a code', () => {
  const entry = login.match(/onClick=\{\(\) => setTgOpen\(true\)\}[\s\S]*?<\/button>/)?.[0];
  expect(entry).toBeDefined();
  // WhatsApp only when the flag is on.
  expect(entry).toContain("messagingChannel === 'authevo' && waLogin");
  expect(entry).toContain('الدخول برمز واتساب');
  // Otherwise the entry names Telegram, and says it is for linked accounts.
  expect(entry).toContain('الدخول برمز تليجرام (للحسابات المربوطة بالبوت)');
  expect(entry).toContain('Log in with a Telegram code (accounts linked to the bot)');
  expect(login).toContain('<TelegramLogin');
});

import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const login = readFileSync('src/components/auth/login-form.tsx', 'utf8');

test('the login entry names OTP in both languages and still opens the existing panel', () => {
  const entry = login.match(/onClick=\{\(\) => setTgOpen\(true\)\}[\s\S]*?<\/button>/)?.[0];
  expect(entry).toContain('نسيت كلمة المرور؟ ادخل برمز OTP');
  expect(entry).toContain('Forgot your password? Log in with an OTP code');
  expect(entry).not.toMatch(/telegram|تليجرام/i);
  expect(login).toContain('<TelegramLogin');
});

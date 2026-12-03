import { describe, it, expect } from 'bun:test';
import {
  shouldBlockPendingVerification,
  isPendingVerificationExemptPath,
} from '../pending-verification-guard';

describe('pending-verification guard (v219)', () => {
  it('blocks an unverified student from regular API routes', () => {
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/orders')).toBe(true);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/gemini/quiz')).toBe(true);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/face/enroll')).toBe(true);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/sticky-notes')).toBe(true);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/avatar')).toBe(true);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/notify')).toBe(true);
  });

  it('lets an unverified student reach the auth (verification) endpoints', () => {
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/auth/initiate-telegram-verification')).toBe(false);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/auth/verify-otp')).toBe(false);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/auth/me')).toBe(false);
    expect(shouldBlockPendingVerification('student', 'pending_verification', '/api/auth/delete-account')).toBe(false);
    expect(isPendingVerificationExemptPath('/api/auth/register')).toBe(true);
  });

  it('does not block active or pending students', () => {
    expect(shouldBlockPendingVerification('student', 'active', '/api/orders')).toBe(false);
    expect(shouldBlockPendingVerification('student', 'pending', '/api/orders')).toBe(false);
  });

  it('does not block teachers, admins, or unknown roles', () => {
    expect(shouldBlockPendingVerification('teacher', 'active', '/api/orders')).toBe(false);
    expect(shouldBlockPendingVerification('admin', 'active', '/api/orders')).toBe(false);
    expect(shouldBlockPendingVerification(null, null, '/api/orders')).toBe(false);
  });
});

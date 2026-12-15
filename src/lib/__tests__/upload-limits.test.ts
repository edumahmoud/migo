import { describe, expect, test } from 'bun:test';
import { uploadFailureReason } from '@/lib/upload-limits';

describe('why an upload failed', () => {
  test('a size rejection says it is the storage ceiling, not a generic failure', () => {
    const r = uploadFailureReason(413, '{"statusCode":"413","error":"Payload too large","message":"The object exceeded the maximum allowed size"}');
    expect(r.ar).toContain('أكبر من الحد المسموح');
    expect(r.en.toLowerCase()).toContain('larger than the storage allows');
  });

  test('a permission rejection names the permission, not the size', () => {
    const r = uploadFailureReason(403, 'new row violates row-level security policy');
    expect(r.ar).toContain('صلاحية');
  });

  test('an unknown failure still carries its status', () => {
    expect(uploadFailureReason(418, '').ar).toContain('418');
  });
});

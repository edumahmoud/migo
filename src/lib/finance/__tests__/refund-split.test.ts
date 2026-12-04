import { describe, expect, it } from 'bun:test';
import { splitRefund } from '../refund-split';

const base = { gross: 400, amount: 400, teacherShare: 304.4, gatewayFee: 14 };

describe('splitRefund', () => {
  it('platform refund: teacher gives back the share only, platform bears the fee', () => {
    for (const role of ['admin', 'superadmin'] as const) {
      const s = splitRefund({ ...base, role });
      expect(s.feeBearer).toBe('platform');
      expect(s.teacherPart).toBe(304.4);
      expect(s.teacherFee).toBe(0);
      expect(s.platformPart).toBe(95.6);
    }
  });
  it('teacher or agent refund: teacher gives back share + gateway fee, platform its commission only', () => {
    for (const role of ['teacher', 'agent'] as const) {
      const s = splitRefund({ ...base, role });
      expect(s.feeBearer).toBe('teacher');
      expect(s.teacherPart).toBe(318.4);
      expect(s.teacherShare).toBe(304.4);
      expect(s.teacherFee).toBe(14);
      expect(s.platformPart).toBe(81.6);
      expect(s.teacherPart + s.platformPart).toBe(400);
    }
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { splitRefund } from '../refund-split';

const base = { gross: 400, amount: 400, teacherShare: 304.4, gatewayFee: 14 };

const setPolicy = (v: string | undefined) => {
  if (v === undefined) delete process.env.REFUND_FEE_POLICY;
  else process.env.REFUND_FEE_POLICY = v;
};
beforeEach(() => setPolicy(undefined));
afterEach(() => setPolicy(undefined));

// The per-gateway default ('kashier' vs 'paymob' vs an unknown gateway) is covered in
// refund-fee-policy.test.ts. This file pins the percentage maths itself, which only applies
// to a gateway that charges the fee on a refund.

describe('splitRefund — REFUND_FEE_POLICY=charged (the fee is charged after all)', () => {
  const charged = () => setPolicy('charged');

  it('teacher does not bear the fee: teacher gives back the share only', () => {
    charged();
    const s = splitRefund({ ...base, teacherSharePct: 0 });
    expect(s.feeBearer).toBe('platform');
    expect(s.teacherPart).toBe(304.4);
    expect(s.teacherFee).toBe(0);
    expect(s.platformPart).toBe(95.6);
  });

  it('teacher bears the fee: share + gateway fee, platform its commission only', () => {
    charged();
    const s = splitRefund({ ...base, teacherSharePct: 100 });
    expect(s.feeBearer).toBe('teacher');
    expect(s.teacherPart).toBe(318.4);
    expect(s.teacherShare).toBe(304.4);
    expect(s.teacherFee).toBe(14);
    expect(s.platformPart).toBe(81.6);
    expect(s.teacherPart + s.platformPart).toBe(400);
  });

  it('the setting alone decides, whoever performs the refund', () => {
    charged();
    expect(splitRefund({ ...base, teacherSharePct: 0 }).teacherFee).toBe(0);
    expect(splitRefund({ ...base, teacherSharePct: 100 }).teacherFee).toBe(14);
  });

  it('a percentage in between splits the fee on that percentage', () => {
    charged();
    const s = splitRefund({ ...base, teacherSharePct: 40 });
    expect(s.teacherFee).toBe(5.6);
    expect(s.teacherPart).toBe(310);
    expect(s.platformPart).toBe(90);
    expect(s.teacherPart + s.platformPart).toBe(400);
  });

  it('clamps a percentage outside 0-100', () => {
    charged();
    expect(splitRefund({ ...base, teacherSharePct: 150 }).teacherFee).toBe(14);
    expect(splitRefund({ ...base, teacherSharePct: -20 }).teacherFee).toBe(0);
  });

  it('a partial refund pro-rates the fee', () => {
    charged();
    const s = splitRefund({ gross: 400, amount: 200, teacherShare: 304.4, gatewayFee: 14, teacherSharePct: 100 });
    expect(s.teacherShare).toBe(152.2);
    expect(s.teacherFee).toBe(7);
    expect(s.teacherPart).toBe(159.2);
  });
});

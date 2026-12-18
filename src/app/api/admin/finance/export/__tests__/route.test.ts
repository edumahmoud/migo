import { withGetSupabaseServerClient } from '@/lib/__tests__/supabase-server-mock';
import { describe, it, expect, mock } from 'bun:test';
import ExcelJS from 'exceljs';
import * as __realAuthHelpers from '@/lib/auth-helpers';

// ---- mocks ---------------------------------------------------------------
mock.module('@/lib/auth-helpers', () => ({
  ...__realAuthHelpers,
  authenticateRequest: async () => ({ success: true, user: { id: 'admin-1', role: 'admin' } }),
  requireAdmin: async () => ({ success: true, user: { id: 'admin-1', role: 'admin' } }),
  requireCapability: async () => ({ success: true, user: { id: 'admin-1' }, role: 'superadmin', capabilities: [] }),
  authErrorResponse: (a: { status: number }) => new Response('x', { status: a.status }),
  requireSuperAdmin: async () => ({ success: true, user: { id: 'test-user' }, role: 'superadmin' }),
  requireTeacher: async () => ({ success: true, user: { id: 'test-user' }, role: 'teacher' }),
  requireStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireActiveStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requirePendingStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireEligibleStudent: async () => ({ success: true, user: { id: 'test-user' }, role: 'student' }),
  requireAgent: async () => ({ success: true, user: { id: 'test-user' } }),
  getUserRole: async () => 'superadmin',
  getUserCapabilities: async () => [],
  isSessionRevoked: async () => false,
  verifyOwnership: () => null,
}));

const OVERVIEW = {
  success: true,
  period: { from: '2026-12-01', to: '2026-12-03' },
  statement: { grossCollected: 1000, gatewayFees: 30, refunds: 100, netReceived: 870, teachersShare: 700, platformGrossIncome: 170, refundFees: 0, expenses: 50, netProfit: 120, marginPct: 12 },
  cards: {},
  extras: { byGateway: [], byFeeMode: [], topTeachers: [], topCourses: [] },
  comparison: { revenue: { current: 1000, previous: 900, changePct: 11 } },
  trend: [{ key: '2026-12-01', gross: 1000, teachers: 700, platform: 170, fees: 30, expenses: 50, netProfit: 120 }],
};
mock.module('../../overview/route', () => ({
  GET: async () => new Response(JSON.stringify(OVERVIEW), { status: 200 }),
}));

const LEDGER = [
  { id: 'l1', order_id: 'order-aaa', status: 'paid', created_at: '2026-12-02T10:00:00Z', gross_amount: 600, teacher_share: 420, platform_share: 150, gateway_fee: 30, gateway_fee_mode: 'deducted' },
  { id: 'l2', order_id: 'order-bbb', status: 'paid', created_at: '2026-12-02T11:00:00Z', gross_amount: 400, teacher_share: 280, platform_share: 100, gateway_fee: 20, gateway_fee_mode: 'deducted' },
];
const EXPENSES = [
  { title: 'استضافة', category: 'hosting', amount: 50, expense_date: '2026-12-02', recurrence: 'none', recurrence_end: null, note: null },
];
mock.module('@/lib/supabase-server', () => withGetSupabaseServerClient(({
  supabaseServer: {
    from: (table: string) => ({
      select: () => ({
        order: () => ({
          range: async () => ({ data: table === 'financial_ledger' ? LEDGER : EXPENSES, error: null }),
        }),
      }),
    }),
  },
})));
mock.module('@/lib/finance/on-top-fees', () => ({
  fetchOnTopGatewayFees: async () => new Map(),
  splitLedgerRowForDisplay: (r: { platform_share: number; gateway_fee: number }) => ({ platform_share: Number(r.platform_share), gateway_fee: Number(r.gateway_fee) }),
}));
mock.module('@/lib/finance/refunds', () => ({
  listRefunds: async () => [
    { id: 'r1', created_at: '2026-12-02T12:00:00Z', completed_at: null, status: 'completed', mode: 'gateway', amount: 100, currency: 'EGP', teacher_part: 70, platform_part: 20, gateway_fee: 10, teacher_was_settled: false, teacher_recovered: 0, teacher_remaining: 0, teacher_state: 'unpaid', reason: 'طلب الطالب', student_name: 'طالب', teacher_name: 'مدرس', subject_name: 'مقرر', order_id: 'order-aaa', order_code: 'X1', error_message: null },
  ],
}));

const { GET } = await import('../route');

describe('GET /api/admin/finance/export', () => {
  it('builds one linked workbook with a sheet per dashboard tab in tab order', async () => {
    const res = await GET(new Request('https://x/api/admin/finance/export?period=all') as never);
    expect(res.status).toBe(200);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await res.arrayBuffer());
    // A cover sheet first (who / period / generated / index), then the tabs in order.
    expect(wb.worksheets.map((w) => w.name)).toEqual(['الغلاف', 'نظرة عامة', 'سجل العمليات', 'مصروفات المنصة', 'المستردات']);
    const cover = wb.getWorksheet('الغلاف')!;
    expect(String(cover.getCell('A1').value)).toBe('التقرير المالي');
    expect(String(cover.getCell('A5').value)).toBe('تاريخ الإصدار');
    expect(String(cover.getCell('B5').value)).not.toBe('');

    // Log sheet: 2 rows + live SUM totals.
    const log = wb.getWorksheet('سجل العمليات')!;
    expect(log.rowCount).toBe(4);
    const g4 = log.getCell('D4').value as { formula: string; result: number };
    expect(g4.formula).toBe('SUM(D2:D3)');
    expect(g4.result).toBe(1000);

    // Refunds sheet: order id deep-links to its row in the log sheet.
    const ref = wb.getWorksheet('المستردات')!;
    expect(ref.rowCount).toBe(3);
    const link = ref.getCell('B2').value as { text: string; hyperlink: string };
    expect(link.text).toBe('order-aaa');
    expect(link.hyperlink).toBe("#'سجل العمليات'!B2");
    const refTotal = ref.getCell('F3').value as { formula: string; result: number };
    expect(refTotal.result).toBe(100);

    // Overview: statement links to the detail sheets.
    const ov = wb.getWorksheet('نظرة عامة')!;
    const firstLink = ov.getCell('A2').value as { text: string; hyperlink: string };
    expect(firstLink.hyperlink).toBe("#'سجل العمليات'!A1");

    // Expenses sheet total.
    const exp = wb.getWorksheet('مصروفات المنصة')!;
    const expTotal = exp.getCell('C3').value as { formula: string; result: number };
    expect(expTotal.result).toBe(50);
  });
});

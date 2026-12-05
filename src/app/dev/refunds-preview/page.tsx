'use client';

/**
 * DEV ONLY — fake-data preview of the teacher money screens (#359).
 *
 * Nothing here talks to Supabase or Paymob: `window.fetch` is stubbed before the
 * components mount, so the real components render with made-up numbers. The
 * route returns null in a production build.
 *
 * Query params:
 *   screen=monthly | statement | refunds | grouped
 *   frame=WxH (renders the screen inside a phone-sized iframe)
 */

import { useEffect, useState } from 'react';
import TeacherMonthlyRefundsCard from '@/components/teacher/teacher-monthly-refunds-card';
import TeacherStatementCard from '@/components/teacher/teacher-statement-card';
import RefundsList from '@/components/shared/refunds-list';
import TeacherFinanceFilters from '@/components/teacher/teacher-finance-filters';
import { SummaryCard, teacherShareTile } from '@/components/teacher/teacher-financial-section';
import { TeacherRefundFeeCell } from '@/components/admin/teacher-refund-fee-cell';
import TeacherFinancialSection from '@/components/teacher/teacher-financial-section';
import { DollarSign } from 'lucide-react';
import { useLocaleStore } from '@/i18n/locale-store';

const MONTH = '2026-12';

const monthly = {
  month: MONTH, earned: 304.4, gross: 400, refunds: 318.4, refundShare: 304.4, refundFees: 14,
  refundsGross: 318.4, refundCount: 1, payouts: 0, pendingRefunds: 0, net: -14,
};

/** A normal month: sales left over after a refund that the platform performed. */
const monthlyPositive = {
  month: MONTH, earned: 4820, gross: 6400, refunds: 640, refundShare: 640, refundFees: 0,
  refundsGross: 800, refundCount: 2, payouts: 3000, pendingRefunds: 160, net: 4180,
};

const statement = {
  month: MONTH, from: `${MONTH}-01`, to: `${MONTH}-31`,
  rows: [
    { id: 'r1', kind: 'sale', date: `${MONTH}-02T09:15:00Z`, label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: 280, change: 280, balance: 1530, status: 'paid' },
    { id: 'r2', kind: 'sale', date: `${MONTH}-05T18:40:00Z`, label: 'مراجعة الفيزياء — نهائي (PHY-F)', gross: 350, teacher: 245, change: 245, balance: 1775, status: 'paid' },
    { id: 'r3', kind: 'sale', date: `${MONTH}-07T10:20:00Z`, label: 'أساسيات البرمجة — مستوى 1 (CS-1)', gross: 480, teacher: 336, change: 336, balance: 2111, status: 'paid' },
    { id: 'r4', kind: 'refund', date: `${MONTH}-09T11:05:00Z`, label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: -280, change: -280, balance: 1831, status: 'completed' },
    { id: 'r5', kind: 'sale', date: `${MONTH}-12T16:30:00Z`, label: 'كيمياء الثانوية — ترم أول (CHM-1)', gross: 600, teacher: 420, change: 420, balance: 2251, status: 'paid' },
    { id: 'r6', kind: 'sale', date: `${MONTH}-14T19:05:00Z`, label: 'مراجعة الفيزياء — نهائي (PHY-F)', gross: 270, teacher: 189, change: 189, balance: 2440, status: 'paid' },
    { id: 'r7', kind: 'payout', date: `${MONTH}-20T13:00:00Z`, label: null, gross: 1500, teacher: 0, change: -1500, balance: 940, status: 'completed' },
  ],
  totals: {
    opening: 1250, earned: 1470, teacherShare: 1190, refunds: -280, refundsGross: 400, payouts: -1500, closing: 940,
    salesCount: 5, refundCount: 1, payoutCount: 1, pendingRefunds: 160, heldInWindow: 0, heldNet: 0,
    openDebits: 96, eligible: 1036, payable: 940,
  },
  check: { ok: true, diff: 0, reason: null },
};

/** Mahmoud's real December case: the last sale is still inside the refund window. */
const statementHeld = {
  month: MONTH, from: `${MONTH}-01`, to: `${MONTH}-31`,
  rows: [
    { id: 'h1', kind: 'sale', date: `${MONTH}-04T09:15:00Z`, label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: 304.4, change: 304.4, balance: 304.4, status: 'paid' },
    { id: 'h2', kind: 'refund', date: `${MONTH}-04T18:20:00Z`, label: 'دورة ICT — الصف الثالث (ICT-3A)', gross: 400, teacher: -318.4, change: -318.4, balance: -14, status: 'completed' },
    { id: 'h3', kind: 'sale', date: `${MONTH}-05T11:05:00Z`, label: 'مراجعة الفيزياء — نهائي (PHY-F)', gross: 300, teacher: 225.5, change: 225.5, balance: 211.5, status: 'paid' },
  ],
  totals: {
    opening: 0, earned: 529.9, teacherShare: 211.5, refunds: -318.4, refundsGross: 400, payouts: 0, closing: 211.5,
    salesCount: 2, refundCount: 1, payoutCount: 0,
    pendingRefunds: 0, heldInWindow: 225.5, heldNet: 211.5,
    openDebits: 0, eligible: -14, payable: -14,
  },
  check: { ok: true, diff: 0, reason: null },
};

const refundRow = (id: string, subject: string, amount: number, teacherPart: number, platformPart: number, orderId: string, created: string, teacherFee = 0, subjectCode = 'ICT-3A') => ({
  id, created_at: created, completed_at: created, status: 'completed', mode: 'gateway',
  amount, currency: 'EGP', teacher_part: teacherPart, platform_part: platformPart, gateway_fee: teacherFee,
  teacher_fee: teacherFee, teacher_fee_remaining: teacherFee,
  teacher_was_settled: false, teacher_recovered: 0, teacher_remaining: teacherPart,
  teacher_state: 'not_paid_yet', reason: null, student_name: 'طالب تجريبي',
  teacher_name: 'معلّم تجريبي', subject_name: subject, subject_code: subjectCode, order_id: orderId, order_code: 'ORD-1042',
  error_message: null,
});

const refunds = [
  refundRow('f1', 'دورة ICT — الصف الثالث', 400, 294.4, 105.6, 'o1', `${MONTH}-09T11:05:00Z`, 14),
  refundRow('f2', 'مراجعة الفيزياء — نهائي', 350, 245, 105, 'o1', `${MONTH}-09T11:06:00Z`),
  refundRow('f3', 'كيمياء — الوحدة الأولى', 250, 175, 75, 'o1', `${MONTH}-09T11:07:00Z`),
  refundRow('f4', 'أحياء — مراجعة ليلة الامتحان', 300, 210, 90, 'o2', `${MONTH}-21T16:20:00Z`),
];

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

// Installed at import time: children's effects run before the parent's, so a
// stub set up inside useEffect would be too late for their first fetch.
if (typeof window !== 'undefined') {
  const w = window as unknown as { __refundsPreviewStub?: boolean };
  if (!w.__refundsPreviewStub) {
    w.__refundsPreviewStub = true;
    const realFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/api/teacher/refunds')) return ok({ success: true, data: refunds, summary: { count: 4, total: 1300, teacher_part: 910, teacher_recovered: 0, teacher_pending_deduction: 910 } });
      if (url.includes('/api/admin/refunds')) return ok({ success: true, data: refunds, summary: { count: 4, total: 1300, teacher_part: 910, platform_part: 390, teacher_pending_deduction: 910 } });
      if (url.includes('/api/teacher/revenue')) {
        return ok({
          success: true, filters: {}, transactions: [], subjects: [],
          summary: {
            total_gross: '700.00', total_teacher_share: '529.90', total_platform_share: '132.50', total_gateway_fee: '37.60',
            total_refunds: '318.40', refund_count: 1, refund_fee_part: '14.00', net_teacher_share: '211.50',
            closing_balance: '211.50', available_balance: '0.00', held_balance: '211.50',
            avg_net_per_student: '211.50', avg_sale_price: '350.00', avg_net_income: '529.90', avg_transaction_value: '529.90',
            transaction_count: 2, active_subscriptions: 1, free_subscriptions: 0, unique_students: 1, successful_count: 1,
            settled_count: 0, paid_count: 1, refunded_count: 1, reversed_count: 0, pending_count: 0, failed_count: 0,
            commission_rate: 20, resolved_commission_rate: 20,
          },
        });
      }
      if (url.includes('/api/teacher/statement')) {
        const held = new URLSearchParams(window.location.search).get('case') === 'held';
        return ok({ success: true, statement: held ? statementHeld : statement });
      }
      if (url.includes('/api/teacher/monthly-summary')) {
        const positive = url.includes('month=2026-11');
        return ok({ success: true, monthly: positive ? monthlyPositive : monthly, open_debits: positive ? 0 : 14 });
      }
      return realFetch(input as RequestInfo, init);
    }) as typeof window.fetch;
  }
}

export default function RefundsPreviewPage() {
  const [flags, setFlags] = useState<null | { screen: string; frame: string | null; filter: string; menu: string }>(null);

  useEffect(() => {
    useLocaleStore.getState().setLocale('ar');
    const params = new URLSearchParams(window.location.search);
    const screen = params.get('screen') ?? 'monthly';
    const frame = params.get('frame');
    setFlags({ screen, frame, filter: params.get('filter') ?? 'all', menu: params.get('menu') ?? '' });
    if (screen === 'grouped' || screen === 'admin-grouped') {
      // Open the details dialog on the grouped purchase so it can be captured.
      // When framed, the rows live inside the iframe, so click in there.
      const doc = () => {
        const f = document.querySelector('iframe') as HTMLIFrameElement | null;
        return f?.contentDocument ?? document;
      };
      let tries = 0;
      const timer = setInterval(() => {
        tries += 1;
        const row = doc().querySelector('tr.cursor-pointer, div.cursor-pointer') as HTMLElement | null;
        if (row) {
          row.click();
          clearInterval(timer);
        } else if (tries > 25) {
          clearInterval(timer);
        }
      }, 300);
    }
  }, []);

  if (process.env.NODE_ENV === 'production') return null;
  if (!flags) return <div className="min-h-screen bg-slate-100" />;

  if (flags.frame) {
    const inner = new URLSearchParams(window.location.search);
    inner.delete('frame');
    inner.set('embedded', '1');
    const [fw, fh] = flags.frame.split('x');
    const frameW = Number(fw) || 390;
    const frameH = Number(fh) || 844;
    return (
      <div dir="ltr" style={{ position: 'fixed', top: 0, left: 0, width: frameW, height: frameH, overflow: 'hidden' }}>
        <iframe src={`/dev/refunds-preview?${inner.toString()}`} title="preview" style={{ width: frameW, height: frameH, border: 0, display: 'block' }} />
      </div>
    );
  }

  const monthOptions = [{ value: MONTH, label: 'ديسمبر 2026' }, { value: '2026-11', label: 'نوفمبر 2026' }];

  return (
    <div className="min-h-screen bg-slate-100 p-4" dir="rtl">
      <style>{`nextjs-portal,[data-nextjs-toast],[data-nextjs-dev-tools-button]{display:none!important}
        /* Static captures: no enter animations, so the dialog is fully opaque. */
        *,*::before,*::after{animation:none!important;transition:none!important}`}</style>
      <div className="mx-auto max-w-3xl">
        {flags.screen === 'cards' && <TeacherFinancialSection />}
        {flags.screen === 'monthly' && (
          <TeacherMonthlyRefundsCard month={MONTH} monthOptions={monthOptions} onMonthChange={() => undefined} monthly={monthly} loading={false} openDebits={14} />
        )}
        {flags.screen === 'refunds-tab' && (
          <div className="space-y-4">
            <TeacherMonthlyRefundsCard month={MONTH} monthOptions={monthOptions} onMonthChange={() => undefined} monthly={monthly} loading={false} openDebits={14} />
            <RefundsList role="teacher" />
          </div>
        )}
        {flags.screen === 'due-tile' && (
          <div className="grid grid-cols-2 gap-3">
            <SummaryCard icon={<DollarSign className="h-5 w-5" />} label="مستحقاتي" value="-14.00 EGP" color={teacherShareTile(-14).color} iconBg="bg-white/25" />
            <SummaryCard icon={<DollarSign className="h-5 w-5" />} label="مستحقاتي" value="1,240.00 EGP" color={teacherShareTile(1240).color} iconBg="bg-white/25" />
          </div>
        )}
        {flags.screen === 'fee-toggle' && (
          <div className="rounded-lg border bg-card p-4">
            <p className="mb-3 text-xs text-muted-foreground">عمود «رسوم البوابة عند الاسترجاع» في جدول حسابات المعلمين</p>
            <div className="flex items-center justify-around gap-6">
              <TeacherRefundFeeCell teacherId="t1" value={true} onSaved={() => undefined} />
              <TeacherRefundFeeCell teacherId="t2" value={false} onSaved={() => undefined} />
            </div>
          </div>
        )}
        {(flags.screen === 'filters' || flags.screen === 'filters-open') && (
          <TeacherFinanceFilters
            dateFrom="" dateTo="" subjectFilter="all" statusFilter="all"
            onDateFrom={() => undefined} onDateTo={() => undefined}
            onSubject={() => undefined} onStatus={() => undefined}
            subjectOptions={[{ subject_id: 's1', subject_name: 'دورة ICT' }, { subject_id: 's2', subject_name: 'فيزياء' }]}
            statusOptions={['paid', 'pending']}
            hasActiveFilters={false} activeCount={0} onClear={() => undefined}
            defaultOpen={flags.screen === 'filters-open'}
          />
        )}
        {flags.screen === 'monthly-positive' && (
          <TeacherMonthlyRefundsCard month={MONTH} monthOptions={monthOptions} onMonthChange={() => undefined} monthly={monthlyPositive} loading={false} openDebits={0} />
        )}
        {flags.screen === 'filters-statement' && (
          <div className="space-y-6">
            <TeacherFinanceFilters
              dateFrom="" dateTo="" subjectFilter="all" statusFilter="all"
              onDateFrom={() => undefined} onDateTo={() => undefined}
              onSubject={() => undefined} onStatus={() => undefined}
              subjectOptions={[{ subject_id: 's1', subject_name: 'دورة ICT' }, { subject_id: 's2', subject_name: 'فيزياء' }]}
              statusOptions={['paid', 'pending']}
              hasActiveFilters={false} activeCount={0} onClear={() => undefined}
            />
            <TeacherStatementCard
              month={MONTH}
              monthOptions={monthOptions}
              onMonthChange={() => undefined}
            />
          </div>
        )}
        {flags.screen === 'statement' && (
          <TeacherStatementCard
            month={MONTH}
            monthOptions={monthOptions}
            onMonthChange={() => undefined}
            initialFilter={flags.filter as 'all' | 'sales' | 'refunds'}
            initialExportMenuOpen={flags.menu === '1'}
          />
        )}
        {(flags.screen === 'refunds' || flags.screen === 'grouped') && <RefundsList role="teacher" />}
        {(flags.screen === 'admin' || flags.screen === 'admin-grouped') && <RefundsList role="admin" />}
      </div>
    </div>
  );
}

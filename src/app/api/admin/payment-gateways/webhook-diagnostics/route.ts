import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * GET /api/admin/payment-gateways/webhook-diagnostics
 *
 * Returns diagnostic info to help debug webhook issues:
 *   1. The default gateway's notification_url (where Paymob SHOULD
 *      send the webhook)
 *   2. Recent orders (last 20) — shows which orders are 'pending'
 *      and which are 'paid' (the paid ones confirm the webhook
 *      worked)
 *   3. Instructions on how to configure the webhook in Paymob Dashboard
 *
 * Admin-only.
 */
export async function GET(request: NextRequest) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  // 1. Get the default gateway (with decrypted configuration)
  const { data: gateway, error: gatewayErr } = await supabaseServer
    .from('payment_gateways')
    .select('id, provider, display_name, environment, is_enabled, is_default, configuration_encrypted')
    .eq('is_default', true)
    .maybeSingle();

  // 2. Get recent orders to see if any have been activated
  const { data: orders, error: ordersErr } = await supabaseServer
    .from('orders')
    .select('id, status, amount, currency, created_at, paid_at, activated_at, gateway_id, provider_order_ref, subject:subject_id(name), student:student_id(email, name)')
    .order('created_at', { ascending: false })
    .limit(20);

  // 3. Compile the diagnostic info
  const diagnostics = {
    defaultGateway: gateway
      ? {
          id: (gateway as { id: string }).id,
          provider: (gateway as { provider: string }).provider,
          displayName: (gateway as { display_name: string }).display_name,
          environment: (gateway as { environment: string }).environment,
          isEnabled: (gateway as { is_enabled: boolean }).is_enabled,
          // NOTE: configuration_encrypted is encrypted; we can't read
          // the notification_url directly here without the decryption
          // key. The admin should check the admin UI for the actual
          // notification_url value.
          configurationNote: 'Check the admin UI for the notification_url value (it\'s decrypted there)',
        }
      : null,
    gatewayError: gatewayErr?.message ?? null,

    recentOrders: (orders ?? []).map((o: Record<string, unknown>) => ({
      id: o.id,
      status: o.status,
      amount: Number(o.amount),
      currency: o.currency,
      createdAt: o.created_at,
      paidAt: o.paid_at,
      activatedAt: o.activated_at,
      gatewayId: o.gateway_id,
      providerOrderRef: o.provider_order_ref,
      subjectName: (o.subject as { name?: string } | null)?.name ?? null,
      studentEmail: (o.student as { email?: string } | null)?.email ?? null,
    })),
    ordersError: ordersErr?.message ?? null,

    // ── Configuration checklist for the admin ──
    checklist: {
      step1: 'يرسل النظام notification_url مع كل عملية دفع — لا حاجة لأي إعداد في Paymob Dashboard للـ webhook',
      step2: 'إذا ظل الـ webhook لا يصل بعد هذا الإصلاح، تأكد من الآتي:',
      step2a: '  - الـ notification_url في الـ admin panel = https://YOURDOMAIN.com/api/payment/webhook?provider=paymob',
      step2b: '  - يُضاف gateway_id كمعامل في الرابط تلقائياً',
      step3: 'للتأكد من أن Paymob مضبوط لإرسال webhook بشكل عام:',
      step3a: '  - ادخل إلى https://accept.paymob.com/portal2/en/login',
      step3b: '  - انتقل إلى Settings (في الشريط الجانبي الأيمن)',
      step3c: '  - انتقل إلى Account Info، وستجد حقل Webhook URL/HMAC',
      step4: 'تأكد أن HMAC Secret في لوحة الإدارة = HMAC في Paymob Dashboard',
      step5: 'أجرِ دفعة اختبار جديدة بعد انتهاء نشر Vercel — النظام الآن يرسل notification_url تلقائياً',
      step6: 'بعد الدفعة، راجع سجلات Vercel بالبادئة [webhook:debug] — إن لم تظهر فالـ webhook لا يصل بعد',
    },

    // ── Common issues ──
    commonIssues: [
      {
        issue: 'الـ Webhook لا يصل إطلاقاً',
        cause: 'Paymob Dashboard غير مضبوط لإرسال webhook إلى الرابط الخاص بنا',
        fix: 'أضف رابط الـ webhook في Paymob Dashboard → Settings → Webhooks',
      },
      {
        issue: 'الـ Webhook يصل لكن التحقق من HMAC يفشل',
        cause: 'الـ HMAC Secret في لوحة الإدارة يختلف عنه في Paymob Dashboard',
        fix: 'تأكد أن الـ HMAC Secret متطابق في الجانبين',
      },
      {
        issue: 'الـ Webhook يصل لكن الطلب غير موجود (order not found)',
        cause: 'قيمة merchant_order_id التي يرسلها Paymob لا تطابق أي طلب في قاعدة البيانات',
        fix: 'تأكد أن order_id في الـ webhook = معرّف UUID للطلب في جدول orders',
      },
      {
        issue: 'الطلب موجود لكن الحالة لا تتحدّث',
        cause: 'الدالة RPC activate_subscription_after_payment تُرجع خطأ',
        fix: 'راجع سجلات الخادم لرسالة الخطأ الواردة من الـ RPC',
      },
    ],
  };

  return NextResponse.json({
    success: true,
    diagnostics,
  });
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as POST, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as OPTIONS };

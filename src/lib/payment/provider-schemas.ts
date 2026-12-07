/**
 * Provider Configuration Schemas
 *
 * Defines what credential + configuration fields each payment provider
 * needs. The admin UI reads from this to render forms dynamically.
 *
 * Adding a new provider (e.g., Fawry) only requires adding a new
 * entry to the schemas map — no UI or API changes needed.
 */

export interface ProviderFieldSchema {
  name: string;
  label: string;
  type: 'text' | 'password' | 'number' | 'array';
  required: boolean;
  placeholder?: string;
  helpText?: string;
}

export interface ProviderSchema {
  provider: string;
  displayName: string;
  credentialFields: ProviderFieldSchema[];
  configurationFields: ProviderFieldSchema[];
}

const schemas = new Map<string, ProviderSchema>();

// ─── Paymob schema ───
schemas.set('paymob', {
  provider: 'paymob',
  displayName: 'Paymob',
  credentialFields: [
    { name: 'secretKey', label: 'Secret Key', type: 'password', required: true, placeholder: 'egy_sk_test_... / egy_sk_live_...', helpText: '⚠️ من لوحة بايموب الجديدة (eg.dashboard.paymob.com) → Settings → Account Info. في مصر يبدأ بـ egy_sk_ (تجريبي: egy_sk_test_…، حقيقي: egy_sk_live_…). المفتاح القديم الذي لا يبدأ بـ egy_ لا تعرفه واجهة Intention API، فتفشل كل عملية دفع. لا تضع هنا "API Key" القديم الذي يبدأ بـ ZXlK.' },
    { name: 'apiKey', label: 'API Key (القديم — للتحقق من المعاملات)', type: 'password', required: false, placeholder: 'ZXlK...', helpText: 'اختياري تماماً — التفعيل الأساسي يعمل بدونه (webhook موقّع + تحقق صفحة الرجوع). هذا مفتاح "API Key" القديم (ZXlK...) الخاص بـ Transaction Inquiry فقط، أضفه إن أردت قناة تحقق احتياطية.' },
    { name: 'publicKey', label: 'Public Key', type: 'password', required: true, placeholder: 'egy_pk_test_...', helpText: '⚠️ من نفس الصفحة (Settings → Account Info) ومن نفس الحساب الذي يملك معرّف التكامل؛ في مصر يبدأ بـ egy_pk_. يُستخدم في Pixel مع client_secret القادم من الـ Intention. لو كان من حساب آخر، تُرفض النية أو تفشل واجهة الدفع.' },
    { name: 'hmacSecret', label: 'HMAC Secret', type: 'password', required: true, placeholder: 'HMAC...', helpText: 'سر HMAC من Settings → Account Info في نفس اللوحة الجديدة (للتحقق من webhook). عند تغيير المفاتيح انسخه من نفس الصفحة.' },
    { name: 'integrationIds', label: 'Card Integration IDs', type: 'array', required: true, placeholder: '123456', helpText: '⚠️ معرّف تكامل الكروت من Developers → Integrations في اللوحة الجديدة، ويجب أن يكون من نفس الحساب الذي أخذت منه المفاتيح. في مصر يكون نوعه UIG (مثل 6085002).' },
    { name: 'iframeId', label: 'Card Iframe ID', type: 'number', required: false, placeholder: '789012', helpText: 'اختياري: معرّف صفحة الدفع بالكروت. نستخدم Unified Checkout افتراضياً، لذا أصبح هذا الحقل اختيارياً. اتركه فارغاً إن لم تكن متأكداً.' },
    { name: 'walletIntegrationId', label: 'Wallet Integration ID', type: 'number', required: false, placeholder: '345678', helpText: 'اختياري: معرّف تكامل محفظة الموبايل. اتركه فارغاً إن لم ترغب في قبول المحافظ.' },
    { name: 'walletIframeId', label: 'Wallet Iframe ID', type: 'number', required: false, placeholder: '789013', helpText: 'اختياري: معرّف صفحة الدفع بمحفظة الموبايل' },
  ],
  configurationFields: [
    { name: 'notificationUrl', label: 'Webhook URL', type: 'text', required: true, placeholder: 'https://your-domain.com/api/payment/webhook?provider=paymob', helpText: 'رابط استقبال webhook (يجب أن يكون متاحًا للعموم). يضيف النظام gateway_id تلقائياً.' },
    { name: 'redirectionUrl', label: 'Redirect URL (after checkout)', type: 'text', required: true, placeholder: 'https://your-domain.com/?payment_callback=success', helpText: 'رابط تحويل الطالب بعد إتمام الدفع (لتجربة المستخدم فقط — الـ webhook هو المصدر الفعلي للحالة)' },
    { name: 'paymentMethods', label: 'Payment Methods', type: 'array', required: false, placeholder: '', helpText: 'اختياري — يُترك فارغًا عادةً' },
  ],
});

// ─── Fawry schema (Reference Code) ───
schemas.set('fawry', {
  provider: 'fawry',
  displayName: 'Fawry (رمز مرجعي)',
  credentialFields: [
    { name: 'merchantCode', label: 'Merchant Code', type: 'text', required: true, placeholder: '123456', helpText: 'معرّف التاجر من Fawry Dashboard — Settings → Merchant Info' },
    { name: 'securityKey', label: 'Security Key', type: 'password', required: true, placeholder: '...', helpText: 'مفتاح توقيع SHA-256 لطلبات charge + webhook. سري جداً — لا تشاركه.' },
  ],
  configurationFields: [
    { name: 'webhookUrl', label: 'Webhook URL', type: 'text', required: true, placeholder: 'https://your-domain.com/api/payment/webhook?provider=fawry', helpText: 'رابط استقبال Fawry callback — لاستلام إشعار الدفع عند إتمام الطالب العملية. يضيف النظام gateway_id تلقائياً.' },
    { name: 'sandbox', label: 'Sandbox (true/false)', type: 'text', required: false, placeholder: 'false', helpText: 'اكتب true لاستخدام بيئة الاختبار الخاصة بفوري (atfawry.fawrystaging.com). اتركه فارغاً للإنتاج.' },
    { name: 'redirectUrl', label: 'Redirect URL', type: 'text', required: false, placeholder: 'https://your-domain.com/?payment_callback=success', helpText: 'اختياري: رابط تحويل الطالب بعد الدفع (لتجربة المستخدم فقط — رمز Fawry لا يحوّل الطالب أصلاً)' },
  ],
});

// ─── XPay schema (hosted checkout) ───
schemas.set('xpay', {
  provider: 'xpay',
  displayName: 'XPay',
  credentialFields: [
    { name: 'secretKey', label: 'Secret Key', type: 'password', required: true, placeholder: 'sk_test_... / sk_live_...', helpText: 'المفتاح السري من لوحة XPay → Developers → API Keys. يُرسَل كـ Bearer مع كل طلب.' },
    { name: 'webhookSecret', label: 'Webhook Secret', type: 'password', required: true, placeholder: 'whsec_...', helpText: 'سر نقطة الـ webhook من XPay — يُستخدم للتحقق من توقيع XPay-Signature. بدونه تُرفض كل الإشعارات.' },
  ],
  configurationFields: [
    { name: 'redirectUrl', label: 'Redirect URL (after checkout)', type: 'text', required: true, placeholder: 'https://your-domain.com/?payment_callback=success', helpText: 'رابط تحويل الطالب بعد إتمام الدفع (لتجربة المستخدم — الحالة الفعلية تأتي من الـ webhook).' },
    { name: 'webhookUrl', label: 'Webhook URL', type: 'text', required: false, placeholder: 'https://your-domain.com/api/payment/webhook?provider=xpay', helpText: 'سجّل هذا الرابط في لوحة XPay لاستقبال الإشعارات الموقّعة.' },
    { name: 'locale', label: 'Checkout Language', type: 'text', required: false, placeholder: 'ar', helpText: 'لغة صفحة الدفع عند XPay: ar أو en. الافتراضي ar.' },
    { name: 'paymentMethodTypes', label: 'Payment Methods', type: 'array', required: false, placeholder: 'card, wallet', helpText: 'اختياري: قصر صفحة الدفع على وسائل محددة (card, fawry, valu, apple_pay). اتركه فارغاً لعرض كل الوسائل المفعّلة في حسابك.' },
  ],
});

// ─── Kashier schema (hosted checkout) ───
schemas.set('kashier', {
  provider: 'kashier',
  displayName: 'Kashier',
  credentialFields: [
    { name: 'secretKey', label: 'Secret Key', type: 'password', required: true, placeholder: '...', helpText: 'المفتاح السري من لوحة كاشير → Integrations. يُرسَل كما هو في ترويسة Authorization (بدون Bearer).' },
    { name: 'apiKey', label: 'Payment API Key', type: 'password', required: true, placeholder: '...', helpText: 'مفتاح الـ API من نفس صفحة Integrations — يُرسَل في ترويسة api-key وهو نفسه مفتاح توقيع الـ webhook.' },
    { name: 'merchantId', label: 'Merchant ID (MID)', type: 'text', required: true, placeholder: 'MID-...', helpText: 'معرّف التاجر (MID) من لوحة كاشير — مطلوب في كل جلسة دفع.' },
  ],
  configurationFields: [
    { name: 'mode', label: 'Mode (test/live)', type: 'text', required: false, placeholder: 'live', helpText: 'اكتب test لاستخدام test-api.kashier.io. اتركه فارغاً أو live للإنتاج.' },
    { name: 'merchantRedirect', label: 'Redirect URL (after checkout)', type: 'text', required: true, placeholder: 'https://your-domain.com/?payment_callback=success', helpText: 'رابط تحويل الطالب بعد الدفع (لتجربة المستخدم — الحالة الفعلية تأتي من الـ webhook).' },
    { name: 'serverWebhook', label: 'Webhook URL', type: 'text', required: false, placeholder: 'https://your-domain.com/api/payment/webhook?provider=kashier', helpText: 'رابط استقبال إشعارات كاشير — يُمرَّر مع كل جلسة، ويمكن أيضاً تسجيله من لوحة كاشير.' },
    { name: 'display', label: 'Checkout Language', type: 'text', required: false, placeholder: 'ar', helpText: 'لغة صفحة الدفع عند كاشير: ar أو en. الافتراضي ar.' },
    { name: 'allowedMethods', label: 'Allowed Methods', type: 'text', required: false, placeholder: 'card,wallet', helpText: 'الوسائل المسموح بها في صفحة الدفع: card,wallet (مفصولة بفاصلة). الافتراضي الاثنان.' },
  ],
});

export function getProviderSchema(provider: string): ProviderSchema | null {
  return schemas.get(provider) ?? null;
}

export function listProviderSchemas(): ProviderSchema[] {
  return Array.from(schemas.values());
}

export function registerProviderSchema(schema: ProviderSchema): void {
  schemas.set(schema.provider, schema);
}

/**
 * Validate that all required credential fields are present and non-empty.
 *
 * Returns an array of missing field LABELS (human-readable names).
 * Returns an empty array if all required fields are satisfied.
 *
 * This is GENERIC — works for any provider's schema.
 * Does NOT check field VALUES beyond emptiness (type validation is
 * the adapter's job via castCredentials).
 *
 * @param schema       The provider's schema
 * @param credentials  The credentials object to validate (may be undefined)
 * @returns            Array of missing field labels (empty = valid)
 */
/**
 * Merge a partial credential update onto what the gateway already stores.
 *
 * The admin form only sends the fields the operator typed into, so an empty
 * value means "leave this one alone", not "erase it". Without this merge a
 * single-field edit would replace the whole encrypted blob and drop every
 * other secret, which is why the route used to demand all required fields.
 */
export function mergeCredentialUpdate(
  existing: Record<string, unknown> | null | undefined,
  provided: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...(existing ?? {}) };
  for (const [key, value] of Object.entries(provided ?? {})) {
    if (value === undefined || value === null) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    if (Array.isArray(value) && value.length === 0) continue;
    merged[key] = value;
  }
  return merged;
}

export function validateRequiredCredentialFields(
  schema: ProviderSchema,
  credentials: Record<string, unknown> | undefined,
): string[] {
  const missing: string[] = [];
  for (const field of schema.credentialFields) {
    if (!field.required) continue;
    const value = credentials?.[field.name];
    if (value === undefined || value === null) {
      missing.push(field.label);
    } else if (typeof value === 'string' && value.trim() === '') {
      missing.push(field.label);
    } else if (Array.isArray(value) && value.length === 0) {
      missing.push(field.label);
    }
  }
  return missing;
}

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
    { name: 'secretKey', label: 'Secret Key', type: 'password', required: true, placeholder: 'egy_sk_... / sk_...', helpText: '⚠️ الـ "Secret Key" من Paymob Dashboard → Settings → Account Info → API Keys — وليس مفتاح "API Key" القديم الذي يبدأ بـ ZXlK. لصق المفتاح القديم هنا يجعل كل عملية دفع تفشل بخطأ 401 (واجهة Intention API ترفضه).' },
    { name: 'apiKey', label: 'API Key (القديم — للتحقق من المعاملات)', type: 'password', required: false, placeholder: 'ZXlK...', helpText: 'اختياري تماماً — التفعيل الأساسي يعمل بدونه (webhook موقّع + تحقق صفحة الرجوع). هذا مفتاح "API Key" القديم (ZXlK...) الخاص بـ Transaction Inquiry فقط، أضفه إن أردت قناة تحقق احتياطية.' },
    { name: 'publicKey', label: 'Public Key', type: 'password', required: true, placeholder: 'pk_test_...', helpText: '⚠️ مطلوب لواجهة Intention API (الموصى به). يوجد في Paymob Dashboard → Settings → Account Info → API Keys → Public Key. بدونه لن يعمل الـ webhook تلقائياً بعد الدفع.' },
    { name: 'hmacSecret', label: 'HMAC Secret', type: 'password', required: true, placeholder: 'HMAC...', helpText: 'سر HMAC من Paymob Dashboard → Settings → Account Info (للتحقق من webhook)' },
    { name: 'integrationIds', label: 'Card Integration IDs', type: 'array', required: true, placeholder: '123456', helpText: '⚠️ معرّف تكامل الكروت (Visa/Mastercard) من Paymob Dashboard → Payment Integrations → Online Card integration' },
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
  displayName: 'Fawry (كود مرجعي)',
  credentialFields: [
    { name: 'merchantCode', label: 'Merchant Code', type: 'text', required: true, placeholder: '123456', helpText: 'معرّف التاجر من Fawry Dashboard — Settings → Merchant Info' },
    { name: 'securityKey', label: 'Security Key', type: 'password', required: true, placeholder: '...', helpText: 'مفتاح توقيع SHA-256 لطلبات charge + webhook. سري جداً — لا تشاركه.' },
  ],
  configurationFields: [
    { name: 'webhookUrl', label: 'Webhook URL', type: 'text', required: true, placeholder: 'https://your-domain.com/api/payment/webhook?provider=fawry', helpText: 'رابط استقبال Fawry callback — لاستلام إشعار الدفع عند إتمام الطالب العملية. يضيف النظام gateway_id تلقائياً.' },
    { name: 'sandbox', label: 'Sandbox (true/false)', type: 'text', required: false, placeholder: 'false', helpText: 'اكتب true لاستخدام بيئة الاختبار الخاصة بفوري (atfawry.fawrystaging.com). اتركه فارغاً للإنتاج.' },
    { name: 'redirectUrl', label: 'Redirect URL', type: 'text', required: false, placeholder: 'https://your-domain.com/?payment_callback=success', helpText: 'اختياري: رابط تحويل الطالب بعد الدفع (لتجربة المستخدم فقط — كود Fawry لا يحوّل الطالب أصلاً)' },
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

/**
 * The audit log's categories, in one place.
 *
 * Every row in audit_events belongs to exactly one category, and the admin filters the log by
 * it. The keys here are the stored values: the database classifies new rows by action code
 * (see supabase/migrations/v313_audit_categories.sql), and rows written before that are
 * classified from their action here, so the screen groups old and new rows the same way.
 *
 * Adding a category means adding it here and to the CASE in the migration, nothing else.
 */

export type AuditCategory =
  | 'approval'
  | 'rejection'
  | 'creation'
  | 'edit'
  | 'deletion'
  | 'permissions'
  | 'auth'
  | 'finance'
  | 'content'
  | 'config'
  | 'security'
  | 'system';

export interface AuditCategoryDef {
  key: AuditCategory;
  labelAr: string;
  labelEn: string;
  hintAr: string;
}

export const AUDIT_CATEGORIES: AuditCategoryDef[] = [
  { key: 'approval', labelAr: 'موافقات', labelEn: 'Approvals', hintAr: 'قبول طلب أو منح أو تفعيل' },
  { key: 'rejection', labelAr: 'رفض', labelEn: 'Rejections', hintAr: 'رفض طلب أو إلغاء اعتماد' },
  { key: 'creation', labelAr: 'إنشاء', labelEn: 'Creation', hintAr: 'إضافة مستخدم أو عنصر جديد' },
  { key: 'edit', labelAr: 'تعديل', labelEn: 'Edits', hintAr: 'تغيير بيانات أو حالة أو تفعيل وتعطيل' },
  { key: 'deletion', labelAr: 'حذف', labelEn: 'Deletions', hintAr: 'حذف نهائي أو تنظيف سجلات' },
  { key: 'permissions', labelAr: 'الصلاحيات والأدوار', labelEn: 'Permissions and roles', hintAr: 'منح صلاحية أو سحبها أو تغيير دور' },
  { key: 'auth', labelAr: 'الدخول والخروج', labelEn: 'Sign-in', hintAr: 'محاولات الدخول والخروج والأجهزة' },
  { key: 'finance', labelAr: 'المال', labelEn: 'Money', hintAr: 'مدفوعات وسحب واسترداد ورسوم' },
  { key: 'content', labelAr: 'المحتوى', labelEn: 'Content', hintAr: 'مواد ومقررات ومكتبات' },
  { key: 'config', labelAr: 'الإعدادات', labelEn: 'Settings', hintAr: 'إعدادات المنصة والمؤسسة' },
  { key: 'security', labelAr: 'الأمان', labelEn: 'Security', hintAr: 'حظر ومخالفات وتنبيهات' },
  { key: 'system', labelAr: 'النظام', labelEn: 'System', hintAr: 'أحداث داخلية للسجل نفسه' },
];

const KEYS = new Set<string>(AUDIT_CATEGORIES.map((c) => c.key));

export function isAuditCategory(value: unknown): value is AuditCategory {
  return typeof value === 'string' && KEYS.has(value);
}

export function categoryLabel(key: string, locale: string): string {
  const def = AUDIT_CATEGORIES.find((c) => c.key === key);
  if (!def) return key;
  return locale === 'en' ? def.labelEn : def.labelAr;
}

/**
 * Actions that name their own category, where the verb alone would mislead.
 * Example: granting a free seat is an approval, not a permissions change.
 */
const EXPLICIT: Record<string, AuditCategory> = {
  admin_grant_enrollment: 'approval',
  'supervisor_capabilities.updated': 'permissions',
  'user.role_changed': 'permissions',
  'audit.integrity_checked': 'system',
  'audit.retention_purge': 'deletion',
};

const RULES: Array<[RegExp, AuditCategory]> = [
  [/capabilit|permission|role_changed|supervisor_created|granted|revoked/i, 'permissions'],
  [/reject|refus|declin|cancel/i, 'rejection'],
  [/approv|accept/i, 'approval'],
  [/execut|settle|payout|payment|refund|ledger|fee|invoice/i, 'finance'],
  [/created|insert|added|registered/i, 'creation'],
  [/deleted|removed|purge|dropped/i, 'deletion'],
  [/updated|edit|changed|enabled|disabled|activated|deactivated|banned|unbanned|suspended|status|verified|set_default|default_changed/i, 'edit'],
  [/login|logout|sign_?in|sign_?out|session|mfa|otp|device_/i, 'auth'],
];

/**
 * The category an action belongs to. `stored` is what the row carries: it wins when the action
 * carries no recognisable verb, so an unknown new code still lands somewhere sensible.
 */
export function categoryForAction(action: string, stored?: string | null): AuditCategory {
  const code = (action || '').trim();
  const explicit = EXPLICIT[code];
  if (explicit) return explicit;
  for (const [re, cat] of RULES) {
    if (re.test(code)) return cat;
  }
  if (isAuditCategory(stored)) return stored;
  if (stored === 'user' || stored === 'admin' || stored === 'enrollment') return 'edit';
  return 'system';
}

/** The category to show and filter by for one stored row. */
export function eventCategory(event: { action: string; category?: string | null }): AuditCategory {
  return categoryForAction(event.action, event.category ?? null);
}

/**
 * SQL-side patterns for each category. Rows written before the classifier keep their old
 * stored category, so the API matches either the stored category or one of these patterns.
 * Kept next to RULES so the two cannot drift apart.
 */
export const CATEGORY_ACTION_PATTERNS: Record<AuditCategory, string[]> = {
  approval: ['%approv%', '%accept%', 'admin_grant_enrollment'],
  rejection: ['%reject%', '%refus%', '%declin%', '%cancel%'],
  creation: ['%created%', '%insert%', '%added%', '%registered%'],
  edit: ['%updated%', '%changed%', '%enabled%', '%disabled%', '%activated%', '%deactivated%', '%banned%', '%unbanned%', '%status%'],
  deletion: ['%deleted%', '%removed%', '%purge%'],
  permissions: ['%capabilit%', '%permission%', '%role_changed%'],
  auth: ['auth.%'],
  finance: [],
  content: [],
  config: [],
  security: [],
  system: [],
};

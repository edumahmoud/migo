/**
 * Every permission a supervisor can be granted, in one place.
 *
 * The names are the contract: they are stored in supervisor_capabilities.capability, they
 * are what a route asks for, and they are what the platform admin ticks on the screen. A
 * name is never renamed or reused for something else; a capability that goes away keeps its
 * row harmless and is simply no longer asked for.
 *
 * Nothing here is granted by default. A supervisor with no rows can sign in and see their
 * own profile, and that is all: default deny for financials, the audit log, approving
 * grants and allocations, and every delete or edit.
 */

export type CapabilityGroup = 'oversight' | 'people' | 'teaching' | 'money' | 'platform';

export interface CapabilityDef {
  key: string;
  group: CapabilityGroup;
  /** Arabic and English labels for the grant screen. */
  labelAr: string;
  labelEn: string;
  /** Shown under the checkbox when the consequence is not obvious. */
  hintAr?: string;
}

export const CAPABILITIES: CapabilityDef[] = [
  // ── Oversight: reading what is happening, no changes ──
  { key: 'dashboard.read', group: 'oversight', labelAr: 'لوحة التحكم', labelEn: 'Dashboard' },
  { key: 'reports.read', group: 'oversight', labelAr: 'التقارير', labelEn: 'Reports' },
  { key: 'complaints.read', group: 'oversight', labelAr: 'الشكاوي والتعليقات', labelEn: 'Complaints and comments', hintAr: 'عرض الشكاوى فقط — لا يرد عليها.' },
  { key: 'complaints.reply', group: 'oversight', labelAr: 'الرد على الشكاوي', labelEn: 'Reply to complaints', hintAr: 'الرد يحتاج أيضًا «الشكاوي والتعليقات».' },
  { key: 'cheat_alerts.read', group: 'oversight', labelAr: 'تنبيهات الغش', labelEn: 'Cheat alerts', hintAr: 'عرض التنبيهات فقط — لا يصعّدها.' },
  { key: 'cheat_alerts.escalate', group: 'oversight', labelAr: 'تصعيد تنبيهات الغش', labelEn: 'Escalate cheat alerts', hintAr: 'التصعيد يحتاج أيضًا «تنبيهات الغش».' },
  { key: 'performance.read', group: 'oversight', labelAr: 'تتبع الأداء', labelEn: 'Performance tracking' },
  { key: 'visits.read', group: 'oversight', labelAr: 'الزيارات والتنزيلات', labelEn: 'Visits and downloads' },
  { key: 'goals.read', group: 'oversight', labelAr: 'الأهداف', labelEn: 'Goals' },
  { key: 'chat.read', group: 'oversight', labelAr: 'المحادثات', labelEn: 'Conversations' },

  // ── People ──
  { key: 'users.read', group: 'people', labelAr: 'عرض المستخدمين', labelEn: 'View users' },
  {
    key: 'users.edit', group: 'people', labelAr: 'تعديل بيانات المستخدمين', labelEn: 'Edit users',
    hintAr: 'يشمل الإيقاف والتنشيط وتغيير البيانات، ولا يشمل الحذف ولا تغيير الأدوار.',
  },
  { key: 'users.delete', group: 'people', labelAr: 'حذف المستخدمين', labelEn: 'Delete users', hintAr: 'حذف نهائي — لا يُمنح افتراضيًا.' },
  { key: 'banned.manage', group: 'people', labelAr: 'المحظورون', labelEn: 'Banned users' },
  { key: 'guardians.manage', group: 'people', labelAr: 'أولياء الأمور', labelEn: 'Guardians' },
  { key: 'roles.change', group: 'people', labelAr: 'تغيير أدوار المستخدمين', labelEn: 'Change roles', hintAr: 'لا يشمل ترقية أحد إلى مدير أو مدير منصة.' },

  // ── Teaching ──
  { key: 'courses.read', group: 'teaching', labelAr: 'عرض المقررات', labelEn: 'View courses' },
  { key: 'courses.edit', group: 'teaching', labelAr: 'تعديل المقررات', labelEn: 'Edit courses' },
  { key: 'pending_enrollments.manage', group: 'teaching', labelAr: 'الطلبات المعلّقة', labelEn: 'Pending enrollments' },
  { key: 'grants.approve', group: 'teaching', labelAr: 'الموافقة على المنح والتفعيل', labelEn: 'Approve grants and activations', hintAr: 'يمنح مقررات بلا مقابل — لا يُمنح افتراضيًا.' },
  { key: 'announcements.send', group: 'teaching', labelAr: 'الإعلانات وإرسال الإشعارات', labelEn: 'Announcements and notifications' },

  // ── Money: none of it is granted by default ──
  { key: 'financials.read', group: 'money', labelAr: 'عرض الأرقام المالية', labelEn: 'View financial figures' },
  { key: 'ledger.read', group: 'money', labelAr: 'السجل المالي', labelEn: 'Financial ledger' },
  { key: 'refunds.read', group: 'money', labelAr: 'عرض طلبات الاسترداد', labelEn: 'View refund requests' },
  { key: 'refunds.approve', group: 'money', labelAr: 'الموافقة على الاسترداد', labelEn: 'Approve refunds' },
  { key: 'refunds.execute', group: 'money', labelAr: 'تنفيذ الاسترداد', labelEn: 'Execute refunds', hintAr: 'يُحرّك أموالاً فعلاً.' },
  { key: 'payouts.read', group: 'money', labelAr: 'عرض مدفوعات المعلمين', labelEn: 'View teacher payouts' },
  { key: 'payouts.execute', group: 'money', labelAr: 'تنفيذ مدفوعات المعلمين', labelEn: 'Execute teacher payouts', hintAr: 'يُحرّك أموالاً فعلاً.' },
  { key: 'gateways.manage', group: 'money', labelAr: 'بوابات الدفع وإعداداتها', labelEn: 'Payment gateways' },

  // ── Platform: configuration and destruction ──
  { key: 'settings.edit', group: 'platform', labelAr: 'إعدادات المنصة', labelEn: 'Platform settings' },
  { key: 'institutions.manage', group: 'platform', labelAr: 'المؤسسة', labelEn: 'Institution' },
  { key: 'paid_services.manage', group: 'platform', labelAr: 'الخدمات المدفوعة', labelEn: 'Paid services' },
  { key: 'audit.read', group: 'platform', labelAr: 'سجل التدقيق', labelEn: 'Audit log' },
  { key: 'data.purge', group: 'platform', labelAr: 'إدارة البيانات والحذف الشامل', labelEn: 'Data management and purge', hintAr: 'حذف نهائي لبيانات المنصة.' },
  { key: 'legal.manage', group: 'platform', labelAr: 'السياسات القانونية', labelEn: 'Legal policies' },
  { key: 'shared_labs.read', group: 'platform', labelAr: 'المعامل المشتركة', labelEn: 'Shared labs' },
];

export const CAPABILITY_KEYS: string[] = CAPABILITIES.map((c) => c.key);

/**
 * The set the screen offers as a starting point when the superadmin narrows an admin. It is no
 * longer what a new admin gets: an admin with no rows at all holds every capability (see
 * resolveAdminCapabilities), so narrowing is always a deliberate act.
 */
export const DEFAULT_ADMIN_CAPABILITIES: string[] = [
  'dashboard.read',
  'reports.read',
  'complaints.read',
  'cheat_alerts.read',
  'performance.read',
  'visits.read',
  'goals.read',
  'courses.read',
  'users.read',
];

export const GROUP_LABELS: Record<CapabilityGroup, { ar: string; en: string }> = {
  oversight: { ar: 'المتابعة (قراءة فقط)', en: 'Oversight (read only)' },
  people: { ar: 'المستخدمون', en: 'People' },
  teaching: { ar: 'التعليم', en: 'Teaching' },
  money: { ar: 'المال (لا شيء منها افتراضيًا)', en: 'Money (nothing by default)' },
  platform: { ar: 'المنصة والحذف', en: 'Platform and destruction' },
};

/** True when the key is one we know. An unknown key is never granted. */
export const isKnownCapability = (key: string): boolean => CAPABILITY_KEYS.includes(key);

/**
 * What an admin actually holds.
 *
 * A «مشرف» is an admin, so an admin is not restricted by default: with no rows at all they hold
 * every capability, exactly as they did before this screen existed. The moment the superadmin
 * saves a set, those rows are the whole answer — an admin is never handed a capability they were
 * not granted. Unknown names in the rows are ignored rather than trusted.
 */
export const resolveAdminCapabilities = (
  rows: readonly string[] | null | undefined,
): { capabilities: string[]; full_access: boolean } => {
  const granted = (rows ?? []).filter(isKnownCapability);
  if (granted.length === 0) return { capabilities: CAPABILITY_KEYS, full_access: true };
  return { capabilities: CAPABILITY_KEYS.filter((key) => granted.includes(key)), full_access: false };
};

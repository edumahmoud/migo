/**
 * Maps a teacher's saved payout method (decrypted details) to the fields
 * Paymob's Instant Cashin API needs. Pure functions, no network.
 *
 * Supported: wallet (Vodafone / Etisalat / Orange Cash) and bank_account
 * (instant_bank). Everything else is rejected with a clear reason so the
 * admin can settle that teacher manually instead.
 */

export const MIN_INSTANT_BANK_EGP = 112;

export type PaymobIssuer = 'vodafone' | 'etisalat' | 'orange' | 'instant_bank';

export interface PaymobRecipient {
  issuer: PaymobIssuer;
  fullName: string;
  /** wallets */
  msisdn?: string;
  /** instant_bank */
  bankCardNumber?: string;
  bankCode?: string;
  nationalId?: string;
}

export type RecipientResult =
  | { ok: true; recipient: PaymobRecipient }
  | { ok: false; reason: string };

const str = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());

/** 01xxxxxxxxx from +20 / 0020 / 20 / spaces / dashes. */
export function normalizeEgyptMobile(raw: string): string | null {
  let d = raw.replace(/[\s\-().]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  if (d.startsWith('0020')) d = d.slice(4);
  else if (d.startsWith('20') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('1')) d = `0${d}`;
  return /^01[0125][0-9]{8}$/.test(d) ? d : null;
}

export function walletIssuerFromMobile(msisdn: string): PaymobIssuer | null {
  if (msisdn.startsWith('010')) return 'vodafone';
  if (msisdn.startsWith('011')) return 'etisalat';
  if (msisdn.startsWith('012')) return 'orange';
  return null; // 015 (WE) is not an Instant Cashin issuer
}

// Order matters: specific names first.
const BANK_PATTERNS: Array<[string, string[]]> = [
  ['AUB', ['ahli united', 'الأهلي المتحد', 'الاهلي المتحد']],
  ['ABK', ['al ahli bank of kuwait', 'ahli bank of kuwait', 'الأهلي الكويتي', 'الاهلي الكويتي']],
  ['NBK', ['national bank of kuwait', 'الكويت الوطني']],
  ['NBG', ['national bank of greece', 'اليونان']],
  ['NBE', ['national bank of egypt', 'nbe', 'البنك الأهلي المصري', 'الأهلي المصري', 'الاهلي المصري', 'البنك الاهلي المصري']],
  ['CIB', ['cib', 'commercial international', 'التجاري الدولي']],
  ['MISR', ['banque misr', 'bank misr', 'بنك مصر']],
  ['QNB', ['qnb', 'qatar national', 'قطر الوطني']],
  ['HSBC', ['hsbc', 'إتش إس بي سي', 'اتش اس بي سي']],
  ['BDC', ['banque du caire', 'bank of cairo', 'بنك القاهرة']],
  ['CAE', ['credit agricole', 'كريدي أجريكول', 'كريدي اجريكول']],
  ['AAIB', ['arab african', 'aaib', 'العربي الأفريقي', 'العربي الافريقي']],
  ['ADIB', ['abu dhabi islamic', 'أبوظبي الإسلامي', 'ابوظبي الاسلامي']],
  ['ADCB', ['abu dhabi commercial', 'أبوظبي التجاري', 'ابوظبي التجاري']],
  ['FAB', ['first abu dhabi', 'أبوظبي الأول', 'ابوظبي الاول']],
  ['HDB', ['housing and development', 'housing & development', 'التعمير والإسكان', 'التعمير والاسكان']],
  ['SAIB', ['saib', 'societe arabe', 'المصرف العربي الدولي للتجارة']],
  ['BOA', ['alex bank', 'bank of alexandria', 'بنك الإسكندرية', 'بنك الاسكندرية']],
  ['SCB', ['suez canal', 'قناة السويس']],
  ['NSB', ['nasser social', 'ناصر الاجتماعي', 'ناصر الاجتماعى']],
  ['FAIB', ['faisal islamic', 'فيصل الإسلامي', 'فيصل الاسلامي']],
  ['ENBD', ['emirates nbd', 'emirates national', 'الإمارات دبي', 'الامارات دبي']],
  ['ABC', ['arab banking', 'بنك المؤسسة العربية']],
  ['MASH', ['mashreq', 'المشرق']],
  ['EALB', ['land bank', 'العقاري المصري']],
  ['UB', ['united bank', 'المتحد']],
  ['AIB', ['arab investment', 'الاستثمار العربي']],
  ['ARAB', ['arab bank', 'البنك العربي']],
  ['AIBANK', ['aibank', 'ai bank']],
];

const KNOWN_CODES = new Set([
  'AAIB', 'ABE', 'ABK', 'ADCB', 'AIB', 'AIBANK', 'AUB', 'BDC', 'CAE', 'CIB', 'EALB', 'EBE', 'ENBD', 'FAB',
  'FAIB', 'HDB', 'HSBC', 'MCDR', 'NBE', 'NBG', 'NBK', 'NSB', 'QNB', 'SAIB', 'UB', 'ABRK', 'ARAB', 'BBE',
  'ABC', 'MISR', 'EGB', 'MASH', 'NIB', 'SCB', 'BOA', 'ADIB',
]);

/** Resolve a bank code from the teacher's free-text bank name. null = unknown. */
export function resolveBankCode(bankName: string): string | null {
  const raw = bankName.trim();
  if (!raw) return null;
  const upper = raw.toUpperCase();
  if (KNOWN_CODES.has(upper)) return upper;
  const lower = raw.toLowerCase();
  for (const [code, patterns] of BANK_PATTERNS) {
    if (patterns.some((p) => lower.includes(p.toLowerCase()))) return code;
  }
  return null;
}

export function buildRecipient(
  methodType: string,
  details: Record<string, unknown> | null | undefined,
): RecipientResult {
  const d = details ?? {};
  const fullName = str(d.holder_name ?? d.full_name);
  if (fullName.length < 3) return { ok: false, reason: 'اسم صاحب الحساب ناقص في طريقة الاستلام' };
  const nationalId = str(d.national_id) || undefined;

  if (methodType === 'wallet') {
    const msisdn = normalizeEgyptMobile(str(d.wallet_number));
    if (!msisdn) return { ok: false, reason: 'رقم المحفظة غير صالح (يجب أن يكون رقم هاتف مصريًا مكوّنًا من 11 رقمًا)' };
    const issuer = walletIssuerFromMobile(msisdn);
    if (!issuer) {
      return { ok: false, reason: 'محافظ WE غير مدعومة في التحويل التلقائي (المدعوم: فودافون كاش، اتصالات كاش، أورنج كاش)' };
    }
    return { ok: true, recipient: { issuer, fullName, msisdn, nationalId } };
  }

  if (methodType === 'bank_account') {
    const bankCardNumber = (str(d.account_number) || str(d.iban)).replace(/[\s-]/g, '');
    if (bankCardNumber.length < 6) return { ok: false, reason: 'رقم الحساب أو الـ IBAN ناقص' };
    const bankCode = resolveBankCode(str(d.bank_name));
    if (!bankCode) {
      return { ok: false, reason: 'تعذّر تحديد رمز البنك من اسم البنك المسجّل، التسوية لهذا المدرس يدوية' };
    }
    return { ok: true, recipient: { issuer: 'instant_bank', fullName, bankCardNumber, bankCode, nationalId } };
  }

  return { ok: false, reason: 'نوع طريقة الاستلام غير مدعوم في التحويل التلقائي (المدعوم: محفظة الهاتف المحمول، حساب بنكي)' };
}

export function validateAmountForIssuer(issuer: PaymobIssuer, amount: number): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return 'المبلغ غير صالح';
  if (issuer === 'instant_bank' && amount < MIN_INSTANT_BANK_EGP) {
    return `الحد الأدنى للتحويل البنكي ${MIN_INSTANT_BANK_EGP} جنيه`;
  }
  return null;
}

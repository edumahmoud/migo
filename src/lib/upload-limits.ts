/**
 * The app does not decide how big a file may be — storage does.
 *
 * Every client-side size refusal was removed: the bucket inherits the project's global file size
 * limit, and the only honest thing the app can do is pass the file on and say what storage answered.
 * This turns that answer into a sentence the teacher or student can act on.
 */
export type UploadReason = { ar: string; en: string };

export function uploadFailureReason(status: number, body: string): UploadReason {
  const text = (body || '').toLowerCase();
  if (
    status === 413 ||
    text.includes('maximum allowed size') ||
    text.includes('payload too large') ||
    text.includes('exceeded the maximum')
  ) {
    return {
      ar: 'الملف أكبر من الحد المسموح به في التخزين. الحد الحالي على الخطة الحالية، ويمكن رفعه من إعدادات التخزين.',
      en: 'The file is larger than the storage allows. The limit belongs to the current plan and can be raised in the storage settings.',
    };
  }
  if (status === 403 || text.includes('row-level security') || text.includes('not authorized')) {
    return {
      ar: 'التخزين رفض الرفع: الجلسة لا تملك صلاحية الكتابة في هذا المسار.',
      en: 'Storage refused the upload: this session is not allowed to write to that path.',
    };
  }
  if (status === 401) {
    return { ar: 'انتهت الجلسة. سجّل الدخول ثم أعد المحاولة.', en: 'The session expired. Sign in and try again.' };
  }
  if (status >= 500) {
    return {
      ar: `التخزين تعذّر عليه الرفع (خطأ ${status}). أعد المحاولة بعد قليل.`,
      en: `Storage could not take the upload (error ${status}). Try again shortly.`,
    };
  }
  return {
    ar: `فشل رفع الملف (${status ? `خطأ ${status}` : 'خطأ غير معروف'}).`,
    en: `File upload failed (${status ? `error ${status}` : 'unknown error'}).`,
  };
}

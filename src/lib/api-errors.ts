/**
 * Server-side API error text.
 *
 * The platform's interface is Arabic, and the server cannot know the reader's
 * language: the locale lives only in localStorage on the client, with no cookie
 * and no Accept-Language read. So every message a route hands back is Arabic
 * (فصحى), and every error body carries a stable `code` the client can translate
 * later without the server changing again.
 *
 * English technical detail belongs in the server log, never in the response.
 */

export const API_ERRORS = {
  BOOKMARKS_FETCH_FAILED: 'تعذّر جلب العلامات المرجعية',
  BOOKMARK_CREATE_FAILED: 'تعذّر إنشاء العلامة المرجعية',
  BOOKMARK_DELETE_FAILED: 'تعذّر حذف العلامة المرجعية',
  BOOKMARK_IDS_REQUIRED: 'معرّف الدرس ومعرّف العلامة مطلوبان',
  CHAT_TABLES_MISSING: 'جداول المحادثة غير مهيأة في قاعدة البيانات',
  CONTENT_HTML_INVALID: 'content_html يجب أن يكون نصًا',
  CONTENT_REQUIRED: 'المحتوى مطلوب',
  CONVERSATION_ID_REQUIRED: 'معرّف المحادثة مطلوب',
  DURATION_INVALID: 'duration_seconds يجب أن يكون رقمًا أو فارغًا',
  ESTIMATED_MINUTES_INVALID: 'estimated_minutes يجب أن يكون رقمًا أو فارغًا',
  FILE_REQUIRED: 'لم يتم إرفاق أي ملف',
  IMAGE_UPLOAD_FAILED: 'تعذّر رفع الصورة',
  INTERNAL_ERROR: 'حدث خطأ في الخادم، يرجى المحاولة مرة أخرى',
  INVALID_ACTION: 'إجراء غير صالح',
  INVALID_JSON: 'تعذّر قراءة البيانات المرسلة',
  LESSONS_FETCH_FAILED: 'تعذّر جلب الدروس',
  LESSON_CREATE_FAILED: 'تعذّر إنشاء الدرس',
  LESSON_CREATE_FORBIDDEN: 'ليس لديك صلاحية إنشاء دروس في هذا المقرر',
  LESSON_CREATE_ROLE_FORBIDDEN: 'إنشاء الدروس متاح للمعلمين والإداريين فقط',
  LESSON_DELETE_FAILED: 'تعذّر حذف الدرس',
  LESSON_DELETE_FORBIDDEN: 'ليس لديك صلاحية حذف هذا الدرس',
  LESSON_ID_REQUIRED: 'معرّف الدرس مطلوب',
  LESSON_NOT_FOUND: 'الدرس غير موجود',
  LESSON_PUBLISH_FAILED: 'تعذّر نشر الدرس',
  LESSON_PUBLISH_FORBIDDEN: 'ليس لديك صلاحية نشر هذا الدرس أو إلغاء نشره',
  LESSON_PUBLISH_ROLE_FORBIDDEN: 'نشر الدروس وإلغاء نشرها متاح للمعلمين والإداريين فقط',
  LESSON_UNPUBLISH_FAILED: 'تعذّر إلغاء نشر الدرس',
  LESSON_UPDATE_FAILED: 'تعذّر تحديث الدرس',
  LESSON_UPDATE_FORBIDDEN: 'ليس لديك صلاحية تعديل هذا الدرس',
  MISSING_PROVIDER_PARAM: 'معرّف بوابة الدفع مطلوب',
  MISSING_REQUIRED_FIELDS: 'الحقول المطلوبة ناقصة',
  NOTE_DELETE_FAILED: 'تعذّر حذف الملاحظة',
  NOTE_FETCH_FAILED: 'تعذّر جلب الملاحظة',
  NOTE_SAVE_FAILED: 'تعذّر حفظ الملاحظة',
  NOT_AUTHORIZED: 'غير مصرّح لك بهذا الإجراء',
  NOT_ENROLLED: 'أنت غير مسجّل في هذا المقرر',
  OBJECTIVES_INVALID: 'objectives يجب أن تكون مصفوفة نصوص',
  ORDERED_UNIT_IDS_INVALID: 'ordered_unit_ids يجب أن تكون مصفوفة نصوص',
  PASS_THRESHOLD_INVALID: 'نسبة النجاح يجب أن تكون بين 0 و100',
  PASS_THRESHOLD_NULLABLE_INVALID: 'نسبة النجاح يجب أن تكون رقمًا بين 0 و100 أو فارغة',
  PROGRESS_ACTION_INVALID: 'قيمة action يجب أن تكون view أو complete أو reset',
  PROGRESS_FETCH_FAILED: 'تعذّر جلب التقدّم',
  PROGRESS_RECORD_FAILED: 'تعذّر تسجيل التقدّم',
  QUERY_REQUIRED: 'نص البحث مطلوب',
  SUBJECT_ACCESS_FORBIDDEN: 'ليس لديك صلاحية الوصول إلى هذا المقرر',
  SUBJECT_ENROLLMENT_MISSING: 'ليس لديك صلاحية الوصول إلى هذا المقرر: تسجيلك في المقرر غير موجود أو غير معتمد',
  SUBJECT_ID_REQUIRED: 'معرّف المقرر مطلوب',
  SUBJECT_MANAGE_FORBIDDEN: 'غير مصرّح لك بإدارة هذا المقرر',
  SUBJECT_NOT_FOUND: 'المقرر غير موجود',
  SUBJECT_TITLE_REQUIRED: 'معرّف المقرر والعنوان مطلوبان',
  TAGS_INVALID: 'tags يجب أن تكون مصفوفة نصوص',
  TITLE_REQUIRED: 'العنوان مطلوب ويجب ألا يكون فارغًا',
  UNITS_REORDER_FAILED: 'تعذّر إعادة ترتيب الوحدات',
  UNIT_DELETE_FAILED: 'تعذّر حذف الوحدة',
  UNIT_ID_REQUIRED: 'معرّف الوحدة مطلوب',
  UNIT_NOT_FOUND: 'الوحدة غير موجودة',
  UNIT_SUBJECT_MISMATCH: 'الوحدة لا تنتمي إلى هذا المقرر',
  UNIT_SUBJECT_MISSING: 'الوحدة غير مرتبطة بمقرر',
  UNIT_UPDATE_FAILED: 'تعذّر تحديث الوحدة',
  UPDATE_FIELDS_REQUIRED: 'يجب توفير حقل واحد على الأقل للتحديث',
  USER_ID_REQUIRED: 'معرّف المستخدم مطلوب',
} as const;

export type ApiErrorCode = keyof typeof API_ERRORS;

/** The Arabic message for a code. */
export function apiErrorMessage(code: ApiErrorCode): string {
  return API_ERRORS[code];
}

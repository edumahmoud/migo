import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { requireAdmin, authErrorResponse } from '@/lib/auth-helpers';

const MAX_LOGO_SIZE = 2 * 1024 * 1024; // 2MB
/**
 * Public bucket for institution logos. Separate from `user-files`, which stays private:
 * email clients load these images directly, so they need a URL with no signature and no expiry.
 */
const PUBLIC_LOGO_BUCKET = 'institution-logos';

async function ensurePublicLogoBucket(): Promise<void> {
  const { data: buckets, error: listError } = await supabaseServer.storage.listBuckets();
  if (listError) throw listError;
  if ((buckets ?? []).some((b) => b.name === PUBLIC_LOGO_BUCKET)) return;
  const { error } = await supabaseServer.storage.createBucket(PUBLIC_LOGO_BUCKET, { public: true });
  if (error && !/already exists|duplicate/i.test(error.message)) throw error;
}
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'];

export async function POST(request: NextRequest) {
  const authResult = await requireAdmin(request);
  if (!authResult.success) return authErrorResponse(authResult);

  try {
    const formData = await request.formData();
    const file = formData.get('file') as File | null;

    if (!file) {
      return NextResponse.json({ error: 'لم يتم اختيار ملف' }, { status: 400 });
    }

    // Validate file type
    if (!ALLOWED_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: 'نوع الملف غير مدعوم. يُسمح بـ JPEG, PNG, GIF, WebP, SVG فقط' },
        { status: 400 }
      );
    }

    // Validate file size
    if (file.size > MAX_LOGO_SIZE) {
      return NextResponse.json(
        { error: 'حجم الشعار يجب أن يكون أقل من 2 ميجابايت' },
        { status: 400 }
      );
    }

    // Use a clean filename for storage — separate from user avatars.
    // Each upload gets its own name, so a URL that was written into an email keeps
    // pointing at the image that was current when that email was sent.
    const ext = (file.name.split('.').pop() ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8) || 'png';
    const storagePath = `institution/logos/logo_${Date.now()}.${ext}`;

    // The logo lives in a PUBLIC bucket. Email clients cannot follow the signed-URL
    // redirect that the private buckets need, and a signed URL stops working after an
    // hour, so a delivered email would lose its image. Public + immutable name = the
    // image a message carried when it was sent is still there years later.
    await ensurePublicLogoBucket();

    const { error: uploadError } = await supabaseServer.storage
      .from(PUBLIC_LOGO_BUCKET)
      .upload(storagePath, file, { upsert: false, contentType: file.type, cacheControl: '31536000' });

    if (uploadError) {
      console.error('Institution logo upload error:', uploadError);
      return NextResponse.json({ error: 'حدث خطأ أثناء رفع الشعار' }, { status: 500 });
    }

    const { data: urlData } = supabaseServer.storage
      .from(PUBLIC_LOGO_BUCKET)
      .getPublicUrl(storagePath);

    const logoUrl = urlData?.publicUrl || '';

    if (!logoUrl) {
      return NextResponse.json({ error: 'فشل في الحصول على رابط الشعار' }, { status: 500 });
    }

    // Prove the URL an email will carry actually loads before handing it back. A logo
    // that 400s is worse than no logo: the message ships a broken image.
    try {
      const check = await fetch(logoUrl, { method: 'HEAD', cache: 'no-store' });
      if (!check.ok) {
        console.error('Institution logo not publicly readable:', check.status, logoUrl);
        return NextResponse.json(
          { error: 'تم رفع الشعار لكن الرابط العام لا يعمل، لذلك لم يُحفظ' },
          { status: 500 }
        );
      }
    } catch (e) {
      console.error('Institution logo public check failed:', e);
      return NextResponse.json({ error: 'تعذر التحقق من رابط الشعار العام' }, { status: 500 });
    }

    // Old logo files are deliberately NOT deleted: messages already sent point at them.

    // ⚠️ IMPORTANT: We do NOT update the users table here!
    // The logo URL will be saved to institution_settings when the user saves the form.
    return NextResponse.json({
      success: true,
      url: logoUrl,
    });
  } catch (error) {
    console.error('Institution logo API error:', error);
    return NextResponse.json({ error: 'حدث خطأ غير متوقع' }, { status: 500 });
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

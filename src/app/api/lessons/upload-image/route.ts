import { NextRequest, NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase-server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';

// Allowed MIME types for lesson images
const ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml'];
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const BUCKET_NAME = 'lesson-images';

/**
 * POST /api/lessons/upload-image
 *
 * Upload an image for the lesson editor.
 * The image is stored in Supabase Storage bucket 'lesson-images'
 * with path: lessons/{subject_id}/{user_id}/{timestamp}_{filename}
 *
 * Body: FormData with file (File) and subject_id (string)
 *
 * Returns: { url: string }
 */
export async function POST(request: NextRequest) {
  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    const userId = authResult.user.id;

    // Parse FormData
    const formData = await request.formData();
    const file = formData.get('file') as File | null;
    const subjectId = formData.get('subject_id') as string | null;

    if (!file) {
      return NextResponse.json(
        { error: API_ERRORS.FILE_REQUIRED, code: 'FILE_REQUIRED' },
        { status: 400 },
      );
    }

    if (!subjectId) {
      return NextResponse.json(
        { error: API_ERRORS.SUBJECT_ID_REQUIRED, code: 'SUBJECT_ID_REQUIRED' },
        { status: 400 },
      );
    }

    // Validate file type
    if (!ALLOWED_MIME_TYPES.includes(file.type)) {
      return NextResponse.json(
        { error: `Invalid file type. Allowed: ${ALLOWED_MIME_TYPES.join(', ')}` },
        { status: 400 },
      );
    }

    // Validate file size
    if (file.size > MAX_FILE_SIZE) {
      return NextResponse.json(
        { error: `File too large. Maximum size: ${MAX_FILE_SIZE / (1024 * 1024)}MB` },
        { status: 400 },
      );
    }

    // Sanitize filename: remove special characters, keep extension
    const originalName = file.name || 'image.png';
    const extension = (originalName.split('.').pop() ?? '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 8)?.toLowerCase() || 'png';
    const safeTimestamp = Date.now();
    const sanitizedFilename = `${safeTimestamp}_${originalName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

    // Build the storage path: lessons/{subject_id}/{user_id}/{timestamp}_{filename}
    const storagePath = `lessons/${subjectId}/${userId}/${sanitizedFilename}`;

    // Convert File to ArrayBuffer for Supabase upload
    const arrayBuffer = await file.arrayBuffer();

    // Ensure the bucket exists (Supabase should have this configured)
    // Upload the file to Supabase Storage
    const { data: uploadData, error: uploadError } = await supabaseServer.storage
      .from(BUCKET_NAME)
      .upload(storagePath, arrayBuffer, {
        contentType: file.type,
        upsert: false,
      });

    if (uploadError) {
      console.error('[Lessons API] Image upload error:', uploadError.message);
      return NextResponse.json(
        { error: API_ERRORS.IMAGE_UPLOAD_FAILED, code: 'IMAGE_UPLOAD_FAILED' },
        { status: 500 },
      );
    }

    // The bucket is private: hand back the authorized serving route instead of a
    // public URL. Absolute so the stored lesson HTML works from any page.
    const publicUrl = new URL(
      `/api/files/serve?bucket=${BUCKET_NAME}&path=${encodeURIComponent(uploadData.path)}`,
      request.nextUrl.origin,
    ).toString();

    return NextResponse.json({ url: publicUrl });
  } catch (error) {
    console.error('[Lessons API] Upload image unexpected error:', error);
    return NextResponse.json(
      { error: API_ERRORS.INTERNAL_ERROR, code: 'INTERNAL_ERROR' },
      { status: 500 },
    );
  }
}

import { apiNotFound } from '@/lib/api-not-found';
import { API_ERRORS } from '@/lib/api-errors';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

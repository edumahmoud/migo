import { NextRequest } from 'next/server';
import { handleScormUpload } from '@/lib/scorm-upload-route';
export const maxDuration = 120;
export const runtime = 'nodejs';
export async function POST(request: NextRequest) { return handleScormUpload(request, false); }

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

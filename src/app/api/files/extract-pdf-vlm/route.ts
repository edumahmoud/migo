import { NextRequest, NextResponse } from 'next/server';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { checkRateLimit } from '@/lib/api-security';
import { supabaseServer } from '@/lib/supabase-server';
import { geminiProvider } from '@/lib/ai/providers/gemini';
import { isAiError } from '@/lib/ai/types';
import { PDF_OCR_PROMPT } from '@/lib/ai/prompts';
import { holdCoins, releaseHold, settleHold } from '@/lib/coins/gate';
import { PDFDocument } from 'pdf-lib';

// OCR-based PDF text extraction for image-heavy / scanned PDFs.
//
// When pdfjs-dist returns little or no text (scanned PDFs have no text layer),
// this endpoint "reads" the PDF using AI vision:
//
//   Engine A (PRIMARY): Gemini inline-PDF OCR — the raw PDF bytes are sent
//   directly to Gemini (native document understanding, works on scans,
//   no public URL needed, uses the existing key pool with rotation).
//   For LONG documents (>10 pages) the PDF is split into page-range chunks
//   with pdf-lib and the chunks are OCRed IN PARALLEL — a 45-page scan cannot
//   finish inside a single call's latency budget, but five 9-page chunks
//   racing side by side do (thinking is disabled per-call for speed).
//
//   Engine B (FALLBACK): z-ai-web-dev-sdk VLM — the PDF's URL is passed to
//   the VLM which fetches and reads it itself. Requires a reachable URL.
//
// Input (JSON): { url?, storagePath?, fileName?, data? }
//   - data: base64-encoded PDF bytes (used when the file was NOT uploaded
//     to storage, e.g. upload failed — bounded by Vercel's 4.5MB body limit,
//     so the client only sends it for files ≤ 3MB)
//   - url / storagePath: located file (server downloads the bytes itself,
//     bypassing the body limit entirely)
//
// Returns: { success: true, data: { text, sourceFileType: 'pdf', engine } }

async function countPdfPages(bytes: Buffer): Promise<number> {
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false });
    return Math.max(1, doc.getPageCount());
  } catch {
    return 1;
  }
}

export const maxDuration = 60;
export const runtime = 'nodejs';

const MAX_TEXT_LENGTH = 50000;
const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10MB — matches the extract endpoints

// Total budget for the OCR engines, leaving headroom inside Vercel's 60s
// maxDuration for auth + download + response serialization.
const OCR_TOTAL_BUDGET_MS = 52000;
// Gemini OCR gets the lion's share; if it fails we still want ~15s for the VLM.
const GEMINI_OCR_BUDGET_MS = 38000;
// When a PDF is split into parallel page-chunks, each chunk races against
// its own deadline — this is the wall-clock ceiling for the whole parallel
// phase (slowest chunk), not the sum.
const GEMINI_CHUNK_PHASE_BUDGET_MS = 40000;
const MIN_VLM_BUDGET_MS = 15000;

// Documents above this page count are split into page-range chunks that are
// OCRed in parallel (a single Gemini call on a long scan blows the deadline).
const CHUNK_ABOVE_PAGES = 10;
// Upper bound on parallel chunk requests (bounds cost & key-pool pressure).
const MAX_PARALLEL_CHUNKS = 6;

interface PdfPageChunk {
  bytes: Buffer;
  startPage: number;
  endPage: number;
}

/**
 * Split a PDF into page-range chunks for parallel OCR.
 * ≤ CHUNK_ABOVE_PAGES pages → the ORIGINAL bytes, unsplit (no re-serialization).
 * More → ceil(pages / CHUNK_ABOVE_PAGES) chunks (capped at MAX_PARALLEL_CHUNKS
 * by growing pages-per-chunk), each an independent PDF via pdf-lib copyPages.
 * Returns null when the document cannot be parsed (caller falls back to a
 * single-call attempt on the original bytes).
 */
async function splitPdfIntoChunks(pdfBytes: Buffer): Promise<PdfPageChunk[] | null> {
  try {
    const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
    const pageCount = doc.getPageCount();
    if (pageCount <= CHUNK_ABOVE_PAGES) {
      return [{ bytes: pdfBytes, startPage: 1, endPage: pageCount }];
    }

    const chunkCount = Math.min(MAX_PARALLEL_CHUNKS, Math.ceil(pageCount / CHUNK_ABOVE_PAGES));
    const pagesPerChunk = Math.ceil(pageCount / chunkCount);

    const chunks: PdfPageChunk[] = [];
    for (let start = 0; start < pageCount; start += pagesPerChunk) {
      const end = Math.min(start + pagesPerChunk, pageCount);
      const out = await PDFDocument.create();
      const pageIndices = Array.from({ length: end - start }, (_, k) => start + k);
      const copied = await out.copyPages(doc, pageIndices);
      copied.forEach(p => out.addPage(p));
      chunks.push({
        bytes: Buffer.from(await out.save()),
        startPage: start + 1,
        endPage: end,
      });
    }
    return chunks;
  } catch (splitErr) {
    console.warn('[PDF OCR] pdf-lib split failed — falling back to single-call OCR:',
      splitErr instanceof Error ? splitErr.message : splitErr);
    return null;
  }
}

/**
 * POST /api/files/extract-pdf-vlm
 */
export async function POST(request: NextRequest) {
  let ocrCoins: Awaited<ReturnType<typeof holdCoins>> | null = null;
  const requestStartTime = Date.now();

  try {
    // Auth check
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    // Rate limiting — OCR calls are expensive, use stricter limits
    const rateLimit = checkRateLimit(request, authResult.user.id);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'طلبات كثيرة جداً. يرجى المحاولة لاحقاً' },
        { status: 429 }
      );
    }

    // Parse request body
    let body: { url?: string; storagePath?: string; fileName?: string; data?: string };
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'فشل في قراءة الطلب' },
        { status: 400 }
      );
    }

    const { url, storagePath, fileName, data } = body;

    if (!url && !storagePath && !data) {
      return NextResponse.json(
        { success: false, error: 'رابط الملف أو بياناته مطلوبة' },
        { status: 400 }
      );
    }

    // ─── Resolve storage path from URL (for SDK download + signed URLs) ───
    let resolvedStoragePath = storagePath || '';

    if (!resolvedStoragePath && url) {
      const pathMatch = url.match(/\/storage\/v1\/object\/public\/user-files\/(.+)$/);
      if (pathMatch) {
        resolvedStoragePath = pathMatch[1];
      }
      if (!resolvedStoragePath) {
        const signMatch = url.match(/\/storage\/v1\/object\/sign\/user-files\/(.+)$/);
        if (signMatch) resolvedStoragePath = signMatch[1];
      }
      if (!resolvedStoragePath) {
        const authMatch = url.match(/\/storage\/v1\/object\/authenticated\/user-files\/(.+)$/);
        if (authMatch) resolvedStoragePath = authMatch[1];
      }
    }

    console.log('[PDF OCR] user:', authResult.user.id,
      'input:', data ? 'inline-base64' : resolvedStoragePath ? 'storage-path' : 'url',
      'name:', fileName || 'N/A');

    // ─── Resolve PDF bytes: inline base64 → SDK download → HTTP fetch ───
    let pdfBytes: Buffer | null = null;

    if (data) {
      try {
        const buffer = Buffer.from(data, 'base64');
        if (buffer.byteLength === 0) {
          return NextResponse.json(
            { success: false, error: 'بيانات الملف فارغة' },
            { status: 400 }
          );
        }
        if (buffer.byteLength > MAX_PDF_BYTES) {
          return NextResponse.json(
            { success: false, error: 'حجم الملف يتجاوز الحد الأقصى (10 MB)' },
            { status: 400 }
          );
        }
        pdfBytes = buffer;
      } catch {
        return NextResponse.json(
          { success: false, error: 'فشل في فك تشفير بيانات الملف' },
          { status: 400 }
        );
      }
    }

    if (!pdfBytes && resolvedStoragePath) {
      try {
        const { data: fileData, error: downloadError } = await supabaseServer.storage
          .from('user-files')
          .download(resolvedStoragePath);

        if (!downloadError && fileData) {
          const buffer = Buffer.from(await fileData.arrayBuffer());
          if (buffer.byteLength <= MAX_PDF_BYTES) {
            pdfBytes = buffer;
            console.log('[PDF OCR] SDK download succeeded, size:', buffer.byteLength, 'bytes');
          } else {
            console.warn('[PDF OCR] SDK download exceeded size limit:', buffer.byteLength);
          }
        } else {
          console.warn('[PDF OCR] SDK download failed:', downloadError?.message || 'unknown error');
        }
      } catch (sdkErr) {
        console.warn('[PDF OCR] SDK download error:', sdkErr instanceof Error ? sdkErr.message : sdkErr);
      }
    }

    if (!pdfBytes && url) {
      try {
        const downloadRes = await fetch(url, {
          headers: {
            ...(process.env.SUPABASE_SERVICE_ROLE_KEY ? {
              'Authorization': `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
            } : {}),
          },
        });
        if (downloadRes.ok) {
          const buffer = Buffer.from(await downloadRes.arrayBuffer());
          if (buffer.byteLength <= MAX_PDF_BYTES) {
            pdfBytes = buffer;
            console.log('[PDF OCR] HTTP download succeeded, size:', buffer.byteLength, 'bytes');
          } else {
            console.warn('[PDF OCR] HTTP download exceeded size limit:', buffer.byteLength);
          }
        } else {
          console.warn('[PDF OCR] HTTP download failed:', downloadRes.status);
        }
      } catch (httpErr) {
        console.warn('[PDF OCR] HTTP download error:', httpErr instanceof Error ? httpErr.message : httpErr);
      }
    }

    // ─── Engine A: Gemini inline-PDF OCR (PRIMARY, chunked-parallel for long docs) ───
    // Requires the raw bytes and a %PDF magic header (be strict — sending a
    // non-PDF to Gemini inline would waste the whole OCR budget).
    const isPdfBytes = !!pdfBytes && pdfBytes.length > 5 && pdfBytes.subarray(0, 5).toString('latin1') === '%PDF-';

    if (isPdfBytes && pdfBytes) {
      // Coins (off unless COINS_ENABLED): AI OCR is the only billable part of extraction —
      // plain extraction of a text PDF, DOCX, PPTX or TXT stays free. Priced per page, held
      // before the model runs and released if no engine produces text.
      ocrCoins = await holdCoins({
        userId: authResult.user.id,
        action: 'ocr_page',
        ref: `ocr:${requestStartTime}`,
        pages: await countPdfPages(pdfBytes),
        note: 'استخراج بالذكاء الاصطناعي',
      });
      if (ocrCoins.block) return ocrCoins.block;

      const chunks = (await splitPdfIntoChunks(pdfBytes)) ?? [{ bytes: pdfBytes, startPage: 1, endPage: 0 }];

      if (chunks.length === 1) {
        // ─── Short document: single Gemini call ───
        const remaining = OCR_TOTAL_BUDGET_MS - (Date.now() - requestStartTime);
        if (remaining > 8000) {
          const budget = Math.min(GEMINI_OCR_BUDGET_MS, remaining - 3000);
          try {
            const pdfBase64 = chunks[0].bytes.toString('base64');
            const extractedText = await geminiProvider.ocrPdf(pdfBase64, PDF_OCR_PROMPT, budget);

            if (extractedText.trim()) {
              const text = truncate(extractedText);
              console.log('[PDF OCR] Gemini engine succeeded (single call), text length:', text.length,
                'total time:', Date.now() - requestStartTime, 'ms');
              await settleHold(ocrCoins?.hold ?? null);
              return NextResponse.json({
                success: true,
                data: { text, sourceFileType: 'pdf', engine: 'gemini-ocr' },
              });
            }
          } catch (geminiErr) {
            const code = isAiError(geminiErr) ? geminiErr.code : 'UNKNOWN';
            const msg = geminiErr instanceof Error ? geminiErr.message : String(geminiErr);
            console.warn('[PDF OCR] Gemini engine failed:', code, '—', msg);
          }
        } else {
          console.warn('[PDF OCR] Skipping Gemini engine — only', remaining, 'ms of budget left');
        }
      } else {
        // ─── Long document: parallel page-range chunks ───
        // Each chunk races against its own deadline; wall-clock ≈ slowest chunk.
        const phaseStart = Date.now();
        const chunkBudget = Math.min(
          GEMINI_CHUNK_PHASE_BUDGET_MS,
          OCR_TOTAL_BUDGET_MS - (phaseStart - requestStartTime) - 3000,
        );

        if (chunkBudget > 8000) {
          console.log('[PDF OCR] Parallel chunked OCR:', chunks.length, 'chunks',
            '(', chunks.map(c => `${c.startPage}-${c.endPage}`).join(', '), ')',
            'budget per chunk:', chunkBudget, 'ms');

          const results = await Promise.allSettled(chunks.map(chunk =>
            geminiProvider.ocrPdf(chunk.bytes.toString('base64'), PDF_OCR_PROMPT, chunkBudget),
          ));

          const texts: string[] = [];
          let chunksOk = 0;
          results.forEach((r, i) => {
            if (r.status === 'fulfilled' && r.value.trim()) {
              chunksOk++;
              texts.push(r.value);
            } else {
              const reason = r.status === 'rejected'
                ? (isAiError(r.reason) ? `${r.reason.code}: ${r.reason.message}` : String(r.reason))
                : 'empty output';
              console.warn('[PDF OCR] Chunk pages', `${chunks[i].startPage}-${chunks[i].endPage}`, 'failed:', reason);
            }
          });

          if (chunksOk > 0) {
            // Partial results are still worth returning — a summary/transcript
            // built from most pages beats a total extraction failure.
            const text = truncate(texts.join('\n\n'));
            console.log('[PDF OCR] Gemini chunked OCR done:', chunksOk + '/' + chunks.length,
              'chunks ok, text length:', text.length,
              'total time:', Date.now() - requestStartTime, 'ms');
            await settleHold(ocrCoins?.hold ?? null);
            return NextResponse.json({
              success: true,
              data: {
                text,
                sourceFileType: 'pdf',
                engine: 'gemini-ocr',
                chunked: true,
                chunksOk,
                chunksTotal: chunks.length,
              },
            });
          }
          console.warn('[PDF OCR] All', chunks.length, 'chunks failed — falling through to VLM');
        } else {
          console.warn('[PDF OCR] Skipping chunked Gemini phase — only', chunkBudget, 'ms of budget left');
        }
      }
    } else if (!isPdfBytes) {
      console.warn('[PDF OCR] No PDF bytes available for Gemini engine',
        pdfBytes ? '(magic header mismatch — not a PDF?)' : '(download/decode failed)');
    }

    // ─── Resolve a file URL for the VLM engine ───
    let fileUrl = url || '';

    if (!fileUrl && resolvedStoragePath) {
      try {
        const { data: signedUrlData } = await supabaseServer.storage
          .from('user-files')
          .createSignedUrl(resolvedStoragePath, 3600); // 1 hour
        if (signedUrlData?.signedUrl) {
          fileUrl = signedUrlData.signedUrl;
        }
      } catch {
        // Signed URL creation failed
      }

      if (!fileUrl) {
        const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
        if (supabaseUrl) {
          fileUrl = `${supabaseUrl}/storage/v1/object/public/user-files/${resolvedStoragePath}`;
        }
      }
    }

    if (!fileUrl) {
      await releaseHold(ocrCoins?.hold ?? null);
      return NextResponse.json(
        {
          success: false,
          error: 'تعذر استخراج النص من الملف: فشل تحميل بيانات الملف ومحرك القراءة الاحتياطي يحتاج رابطاً للملف. يرجى المحاولة مرة أخرى',
        },
        { status: 400 }
      );
    }

    // ─── Engine B: z-ai VLM (FALLBACK) ───
    const remainingForVlm = OCR_TOTAL_BUDGET_MS - (Date.now() - requestStartTime);
    if (remainingForVlm < MIN_VLM_BUDGET_MS) {
      console.warn('[PDF OCR] Skipping VLM engine — only', remainingForVlm, 'ms of budget left');
      await releaseHold(ocrCoins?.hold ?? null);
      return NextResponse.json(
        { success: false, error: 'انتهت مهلة استخراج النص من الملف. الملف قد يكون كبيراً جداً — جرب ملفاً أصغر حجماً' },
        { status: 504 }
      );
    }

    const ZAI = (await import('z-ai-web-dev-sdk')).default;
    const zai = await ZAI.create();

    const response = await zai.chat.completions.createVision({
      model: 'default',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: `أنت مساعد لاستخراج النصوص من المستندات. قم باستخراج كل النص المكتوب في هذا الملف PDF. حافظ على الترتيب والتنسيق قدر الإمكان. اكتب النص المستخرج فقط بدون أي تعليقات إضافية. إذا كان الملف يحتوي على صور مع نصوص مكتوبة عليها، استخرج النصوص من الصور أيضاً. إذا كان هناك جداول، حافظ على ترتيبها. إذا كان الملف يحتوي على معادلات رياضية، اكتبها بشكل مقروء.`,
            },
            {
              type: 'file_url',
              file_url: { url: fileUrl },
            },
          ],
        },
      ],
      thinking: { type: 'disabled' },
    });

    let extractedText = response.choices?.[0]?.message?.content || '';

    if (!extractedText.trim()) {
      await releaseHold(ocrCoins?.hold ?? null);
      return NextResponse.json(
        { success: false, error: 'لم يتم العثور على نص في الملف حتى باستخدام التعرف البصري. تأكد أن الملف يحتوي على محتوى مقروء' },
        { status: 400 }
      );
    }

    const text = truncate(extractedText);
    console.log('[PDF OCR] VLM engine succeeded, text length:', text.length,
      'total time:', Date.now() - requestStartTime, 'ms');
await settleHold(ocrCoins?.hold ?? null);

    return NextResponse.json({
      success: true,
      data: { text, sourceFileType: 'pdf', engine: 'vlm' },
    });
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('[PDF OCR] Error:', errMsg);

    // A failed extraction costs nothing: the hold goes back before the caller hears about it.
    await releaseHold(ocrCoins?.hold ?? null);

    if (errMsg.includes('RATE_LIMIT') || errMsg.includes('rate')) {
      return NextResponse.json(
        { success: false, error: 'طلبات كثيرة جداً على خدمة التعرف البصري. يرجى المحاولة لاحقاً' },
        { status: 429 }
      );
    }

    return NextResponse.json(
      { success: false, error: 'فشل في استخراج النص باستخدام التعرف البصري: ' + errMsg },
      { status: 500 }
    );
  }
}

function truncate(text: string): string {
  if (text.length > MAX_TEXT_LENGTH) {
    console.log(`[PDF OCR] Text truncated from ${text.length} to ${MAX_TEXT_LENGTH} chars`);
    return text.substring(0, MAX_TEXT_LENGTH);
  }
  return text;
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PUT, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

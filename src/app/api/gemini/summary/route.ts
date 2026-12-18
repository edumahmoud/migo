import { NextRequest, NextResponse } from 'next/server';
import {
  generateSummaryOutcome,
  refineTranscribedText,
  isAiError,
  aiBudgetFor,
  refineDeadlineFor,
  partialNotice,
  type AiProviderError,
} from '@/lib/ai';
import { cleanGeneratedDocument } from '@/lib/ai/output-guard';
import { refineInChunks } from '@/lib/ai/chunked-refine';

// IMPORTANT: On Vercel Hobby plan, maxDuration is capped at 60s.
// The AI layer manages a global timeout budget (53s) that accounts for
// the entire fallback chain. Auth/validation (~3s) + AI (53s) + DB save (~4s) = 60s.
// On Pro plan, this can be increased to 120 or 300.
export const maxDuration = 60;
// Force Node.js runtime (Edge runtime has 30s limit)
export const runtime = 'nodejs';
import { gateSection } from '@/lib/section-gate';
import { holdCoins, releaseHold, settleHold, type HoldHandle } from '@/lib/coins/gate';
import { authenticateRequest, authErrorResponse } from '@/lib/auth-helpers';
import { checkRateLimit, getRateLimitHeaders, sanitizeString, safeErrorResponse } from '@/lib/api-security';
import { supabaseServer } from '@/lib/supabase-server';

/**
 * POST /api/gemini/summary
 *
 * Accepts text content as JSON, generates an AI summary, and saves it to the database.
 * PDF text extraction now happens CLIENT-SIDE (see src/lib/pdf-client.ts),
 * so this endpoint only handles text input.
 *
 * ARCHITECTURE NOTE:
 * Previous version had a redundant route-level timeout (55s) racing with the
 * AI call's own timeout (55s) — this was "triple-stacked" with Vercel's 60s limit,
 * leaving ZERO headroom. Now the AI call uses streaming with a 45s overall timeout
 * (15s first-token timeout), and we NO LONGER add a duplicate timeout at the route level.
 * The DB save is fire-and-forget (not awaited) to return the response faster.
 *
 * Request body: { content: string, title?: string }
 */
export async function POST(request: NextRequest) {
  const requestStartTime = Date.now();
  // The coins handle lives outside the try so a failure can give the held coins back.
  let coinsHold: HoldHandle | null = null;

  try {
    // Auth check first (before rate limit, so we can rate-limit per user)
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    // Rate limiting — per user if authenticated, per IP otherwise
    const rateLimit = checkRateLimit(request, authResult.success ? authResult.user.id : undefined);
    const rateLimitHeaders = getRateLimitHeaders(rateLimit.remaining, rateLimit.retryAfterMs);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'طلبات كثيرة جداً. يرجى المحاولة لاحقاً' },
        { status: 429, headers: rateLimitHeaders }
      );
    }

    const userId = authResult.user.id;

    const gate = await gateSection(userId, 'summaries');
    if (gate.block) return gate.block;

    // Fetch user name for personalized AI responses
    let studentName: string | undefined;
    try {
      const { data: profile } = await supabaseServer
        .from('users')
        .select('name')
        .eq('id', userId)
        .single();
      studentName = profile?.name || undefined;
    } catch {
      // Name lookup failed — will use default in AI prompt
    }

    // Parse JSON body with specific error handling
    let body: { content?: string; title?: string; subject_id?: string; source_file_type?: 'pdf' | 'docx'; source_file_url?: string };
    try {
      body = await request.json();
    } catch {
      console.error('[Summary API] Failed to parse JSON body');
      return NextResponse.json(
        { success: false, error: 'تنسيق الطلب غير صالح' },
        { status: 400 }
      );
    }

    const rawContent = body.content;
    const title = body.title || 'ملخص';
    const subjectId = body.subject_id || null; // FIX #5: Accept optional subject_id
    const sourceFileType = body.source_file_type || null;
    const sourceFileUrl = body.source_file_url || null;

    if (!rawContent || typeof rawContent !== 'string' || rawContent.trim().length === 0) {
      return NextResponse.json(
        { success: false, error: 'المحتوى مطلوب' },
        { status: 400, headers: rateLimitHeaders }
      );
    }

    // FIX #4: Sanitize and limit content length (50K chars — increased from 20K
    // to allow summarizing longer academic documents). The AI model supports
    // up to 1M token input, and with streaming + 45s timeout, most complete in time.
    const sanitizedContent = sanitizeString(rawContent, 50000);
    if (sanitizedContent.length === 0) {
      return NextResponse.json(
        { success: false, error: 'المحتوى غير صالح بعد التنظيف' },
        { status: 400, headers: rateLimitHeaders }
      );
    }

    // Coins (off unless COINS_ENABLED): the price is held once the text is known and before any
    // model time is spent, so two requests arriving together cannot both spend the same coins.
    const coins = await holdCoins({ userId, action: 'summary', ref: `summary_req:${requestStartTime}`, chars: sanitizedContent.length, note: 'تلخيص' });
    if (coins.block) return coins.block;
    coinsHold = coins.hold;

    // Generate summary using AI (Gemini) with streaming and fallback chain
    // The AI layer manages a global timeout budget (48s) across the entire fallback chain.
    // No route-level duplicate timeout — the provider-manager handles it internally.
    const authTime = Date.now() - requestStartTime;
    console.log('[Summary API] Generating summary for user:', userId, 'content length:', sanitizedContent.length, 'auth took:', authTime + 'ms');

    // What is actually left of this request, not a flat 53s that ignored the time
    // already spent on auth, the gate and the coin hold.
    const summaryBudget = aiBudgetFor(Date.now() - requestStartTime);
    if (summaryBudget === 0) {
      try { await releaseHold(coinsHold); } catch { /* best effort */ }
      return NextResponse.json(
        {
          success: false,
          error: 'الطلب أخد وقت أطول من المتاح قبل ما نبدأ التلخيص. جرّب تاني — ولو النص طويل قسّمه لأجزاء أصغر.',
          retryable: true,
        },
        { status: 503, headers: rateLimitHeaders }
      );
    }

    const summaryOutcome = await generateSummaryOutcome(sanitizedContent, studentName, summaryBudget);
    const rawSummary = summaryOutcome.text;
    if (summaryOutcome.truncated) {
      console.warn('[Summary API] summary is partial: the model was cut short with no time left to continue');
    }

    // Nothing reaches the database unchecked: no chat preamble, no answer key, and no
    // number or name the source does not contain (see output-guard.ts).
    const cleaned = cleanGeneratedDocument(rawSummary, sanitizedContent);
    const summary = cleaned.text;
    if (cleaned.removedPreamble || cleaned.removedAnswers.length || cleaned.flags.length) {
      console.warn('[Summary API] guard:',
        'preamble chars:', cleaned.removedPreamble.length,
        '| answers blanked:', cleaned.removedAnswers.length,
        '| fabrications:', JSON.stringify(cleaned.flags.map(f => ({ k: f.kind, v: f.value, a: f.action }))));
    }

    const aiTime = Date.now() - requestStartTime;
    console.log('[Summary API] Summary generated successfully, length:', summary.length, 'total time so far:', aiTime + 'ms');

    // ─── SAVE SUMMARY TO DATABASE (ALWAYS await — no fire-and-forget) ───
    // PREVIOUS BUG: Using fire-and-forget (void supabaseServer.insert()) after a timeout
    // caused the save to NEVER execute on Vercel serverless, because the function
    // runtime is terminated immediately after the response is sent.
    // FIX: We ALWAYS await the DB save. If we have time remaining, we use it.
    // Only if we're dangerously close to Vercel's 60s limit do we skip the save
    // and return the summary for the client to retry.
    let savedSummaryId: string | null = null;
    let dbSaveSucceeded = false;

    const timeRemaining = 55000 - (Date.now() - requestStartTime); // Leave 5s buffer for response

    try {
      if (timeRemaining < 3000) {
        // Not enough time left — return summary without saving
        // Client will handle saving via a separate request
        console.warn('[Summary API] Only', timeRemaining, 'ms remaining — skipping DB save, client will retry');
      } else {
        const dbTimeoutMs = Math.min(timeRemaining - 2000, 10000); // Up to 10s for DB save
        console.log('[Summary API] Saving to DB with', dbTimeoutMs, 'ms budget...');

        const insertObj: Record<string, unknown> = {
            user_id: userId,
            title,
            original_content: rawContent,
            summary_content: summary,
            subject_id: subjectId,
            source_file_type: sourceFileType,
        };
        if (sourceFileUrl) {
            insertObj.source_file_url = sourceFileUrl;
        }
        const savePromise = supabaseServer
          .from('summaries')
          .insert(insertObj)
          .select()
          .single();

        const saveTimeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('db_save_timeout')), dbTimeoutMs)
        );

        const { data: savedSummary, error: dbError } = await Promise.race([savePromise, saveTimeoutPromise]);

        if (dbError) {
          console.error('[Summary API] DB insert failed:', dbError.message, dbError.code, dbError.details);
        } else if (savedSummary) {
          savedSummaryId = savedSummary.id;
          dbSaveSucceeded = true;
          console.log('[Summary API] Summary saved successfully, id:', savedSummaryId);
        }
      }
    } catch (saveErr) {
      const errMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
      if (errMsg === 'db_save_timeout') {
        console.warn('[Summary API] DB save timed out — summary generated but not persisted');
        // DO NOT fire-and-forget — it won't work on Vercel serverless.
        // Instead, return the summary content so the client can retry saving.
      } else {
        console.error('[Summary API] DB save error:', errMsg);
      }
    }

    // The summary exists: keep the held coins.
    await settleHold(coins.hold);

    return NextResponse.json(
      {
        success: true,
        data: {
          summary,
          extractedText: rawContent,
          saved: dbSaveSucceeded,
          summaryId: savedSummaryId,
          ...(summaryOutcome.truncated ? partialNotice() : {}),
        },
      },
      { headers: rateLimitHeaders }
    );
  } catch (error: unknown) {
    // A failed summary costs nothing: give the held coins back before reporting the error.
    try { await releaseHold(coinsHold); } catch { /* release is best effort */ }
    const totalTime = Date.now() - requestStartTime;
    console.error('[Summary API] Error after', totalTime, 'ms:', error);

    // ─── Handle AiProviderError (structured errors from our AI service) ───
    // These errors have a `code` property and a `userMessage` that we can
    // return directly to the user — no need to pattern-match on messages.
    if (isAiError(error)) {
      const statusMap: Record<string, number> = {
        'RATE_LIMIT': 429,
        'AUTH_ERROR': 503,
        'TIMEOUT': 504,
        'NOT_CONFIGURED': 503,
        'MODEL_ERROR': 503,
        'CONNECTION_ERROR': 504,
        'EMPTY_RESPONSE': 502,
        'UNKNOWN': 500,
      };
      const status = statusMap[error.code] || 500;
      console.error('[Summary API] AiProviderError:', error.code, error.provider, error.userMessage);
      return NextResponse.json(
        { success: false, error: error.userMessage },
        { status }
      );
    }

    // ─── Fallback: unstructured errors (shouldn't happen normally) ───
    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('[Summary API] Unhandled error:', errMsg);
    return NextResponse.json(
      { success: false, error: 'حدث خطأ غير متوقع أثناء إنشاء الملخص. يرجى المحاولة مرة أخرى' },
      { status: 500 }
    );
  }
}

/**
 * PUT /api/gemini/summary
 *
 * Refine/format transcribed (extracted) text.
 * Used when the user has raw OCR-extracted text that needs cleanup,
 * formatting, and error correction — NOT summarization.
 *
 * Request body: { summaryId: string }
 *
 * This endpoint:
 * 1. Fetches the summary by ID (verifies ownership)
 * 2. Uses the original_content as input for refinement
 * 3. Updates summary_content in the database with the refined text
 * 4. Returns the updated summary
 */
export async function PUT(request: NextRequest) {
  const requestStartTime = Date.now();
  // Formatting is a billable AI job (pricing: ai_format, 2 coins per job). The handle
  // lives outside the try so a failure gives the held coins back.
  let formatHold: HoldHandle | null = null;

  try {
    const authResult = await authenticateRequest(request);
    if (!authResult.success) return authErrorResponse(authResult);

    // Fetch user name for personalized AI responses
    let refineStudentName: string | undefined;
    try {
      const { data: profile } = await supabaseServer
        .from('users')
        .select('name')
        .eq('id', authResult.user.id)
        .single();
      refineStudentName = profile?.name || undefined;
    } catch {
      // Name lookup failed — will use default in AI prompt
    }

    // Rate limiting
    const rateLimit = checkRateLimit(request, authResult.user.id);
    const rateLimitHeaders = getRateLimitHeaders(rateLimit.remaining, rateLimit.retryAfterMs);
    if (!rateLimit.allowed) {
      return NextResponse.json(
        { success: false, error: 'طلبات كثيرة جداً. يرجى المحاولة لاحقاً' },
        { status: 429, headers: rateLimitHeaders }
      );
    }

    const body = await request.json();
    const { summaryId } = body;

    if (!summaryId) {
      return NextResponse.json(
        { success: false, error: 'معرف الملخص مطلوب' },
        { status: 400 }
      );
    }

    // Verify ownership
    const { data: existing, error: fetchError } = await supabaseServer
      .from('summaries')
      .select('id, user_id, original_content, summary_content, title')
      .eq('id', summaryId)
      .single();

    if (fetchError || !existing) {
      return NextResponse.json(
        { success: false, error: 'الملخص غير موجود' },
        { status: 404 }
      );
    }

    if (existing.user_id !== authResult.user.id) {
      return NextResponse.json(
        { success: false, error: 'غير مصرح بتعديل هذا الملخص' },
        { status: 403 }
      );
    }

    const originalContent = sanitizeString(existing.original_content, 50000);
    if (!originalContent || originalContent.length === 0) {
      return NextResponse.json(
        { success: false, error: 'المحتوى الأصلي فارغ، لا يمكن التنقيح' },
        { status: 400 }
      );
    }

    // ─── أرشفة النسخة الحالية قبل التنقيح (لإتاحة العودة للنسخة السابقة) ───
    try {
      if (existing.summary_content) {
        await supabaseServer
          .from('summary_versions')
          .insert({
            summary_id: summaryId,
            user_id: authResult.user.id,
            content: existing.summary_content,
            version_label: 'previous',
            source_op: 'refine',
          });
        console.log('[Summary API] Archived previous version before refinement');
      }
    } catch (archiveErr) {
      console.warn('[Summary API] Failed to archive previous version:', archiveErr instanceof Error ? archiveErr.message : String(archiveErr));
    }

    // Refine the transcribed text using AI (v135d: always keeps source language)
    console.log('[Summary API] Refining transcribed text for:', summaryId, 'content length:', originalContent.length);
    // Coins: ONE job for the whole format, however many parts the chunker uses.
    const formatCoins = await holdCoins({
      userId: authResult.user.id,
      action: 'ai_format',
      ref: `format:${summaryId}:${requestStartTime}`,
      note: 'تنسيق نص',
    });
    if (formatCoins.block) return formatCoins.block;
    formatHold = formatCoins.hold;

    // One pass over a long document comes back as a fragment: a 42,758-character book
    // was formatted into 750 characters (its table of contents) in a single call. Long
    // input is formatted in parts, stitched back in order, and a part that loses most of
    // its input is retried instead of being stitched in short.
    const REFINE_CHUNK_CHARS = 6000;
    const CHUNKED_REFINE_ABOVE = 8000;
    let rawRefined: string;
    let chunkReport: Awaited<ReturnType<typeof refineInChunks>>['parts'] | null = null;
    let chunkedPartial = false;

    if (originalContent.length > CHUNKED_REFINE_ABOVE) {
      const chunked = await refineInChunks({
        content: originalContent,
        maxChars: REFINE_CHUNK_CHARS,
        // The deadline is what is left of the function, not a fixed 50s from the start.
        deadlineMs: refineDeadlineFor(requestStartTime),
        // Three parts at a time: the pool has three keys, and sequentially the 60s
        // function limit runs out before the end of a book this size.
        concurrency: 3,
        refine: part => refineTranscribedText(part, refineStudentName),
      });
      rawRefined = chunked.text;
      chunkReport = chunked.parts;
      chunkedPartial = chunked.partial;
      console.log('[Summary API] refine chunked:',
        'parts:', chunked.parts.length,
        '| input chars:', chunked.inputChars,
        '| output chars:', chunked.outputChars,
        '| partial:', chunked.partial,
        '| parts detail:', JSON.stringify(chunked.parts.map(p => ({
          i: p.index, in: p.inputChars, out: p.outputChars,
          attempts: p.attempts.map(a => a.rejected || 'ok'),
        }))));
    } else {
      rawRefined = await refineTranscribedText(originalContent, refineStudentName);
    }

    // Same guard as generation: the refined copy must not invent facts, answer the
    // book's quizzes, or open with the model talking to the student.
    const refinedGuard = cleanGeneratedDocument(rawRefined, originalContent);
    const refinedText = refinedGuard.text;
    if (refinedGuard.removedPreamble || refinedGuard.removedAnswers.length || refinedGuard.flags.length) {
      console.warn('[Summary API] refine guard:',
        'preamble chars:', refinedGuard.removedPreamble.length,
        '| answers blanked:', refinedGuard.removedAnswers.length,
        '| fabrications:', JSON.stringify(refinedGuard.flags.map(f => ({ k: f.kind, v: f.value, a: f.action }))));
    }

    // The model work is done and usable: keep the held coins.
    await settleHold(formatHold);
    formatHold = null;

    const aiTime = Date.now() - requestStartTime;
    console.log('[Summary API] Refinement completed, length:', refinedText.length, 'total time:', aiTime + 'ms');

    // ─── Update DB with time-remaining safety check ───
    // Same pattern as POST handler: check if we're close to Vercel's 60s limit
    // and handle the case where time is too short for a full DB update.
    const timeRemaining = 55000 - (Date.now() - requestStartTime); // Leave 5s buffer for response
    let dbUpdateSucceeded = false;
    let updatedData: typeof existing | null = null;

    try {
      if (timeRemaining < 3000) {
        // Not enough time — attempt DB save but don't block the response
        console.warn('[Summary API] Refine: Only', timeRemaining, 'ms remaining — attempting quick DB save');
        try {
          await supabaseServer
            .from('summaries')
            .update({ summary_content: refinedText })
            .eq('id', summaryId);
          dbUpdateSucceeded = true;
        } catch {
          // Best-effort save — if it fails, client can retry
        }
        // Return the refined text anyway so the client has it
        return NextResponse.json({
          success: true,
          data: { ...existing, summary_content: refinedText, format_parts: chunkReport, format_partial: chunkedPartial },
          saved: dbUpdateSucceeded,
        }, { headers: rateLimitHeaders });
      }

      const dbTimeoutMs = Math.min(timeRemaining - 2000, 10000); // Up to 10s for DB save
      console.log('[Summary API] Refine: Saving to DB with', dbTimeoutMs, 'ms budget...');

      const updatePromise = supabaseServer
        .from('summaries')
        .update({ summary_content: refinedText })
        .eq('id', summaryId)
        .select()
        .single();

      const updateTimeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('db_update_timeout')), dbTimeoutMs)
      );

      const { data: updated, error: updateError } = await Promise.race([updatePromise, updateTimeoutPromise]);

      if (updateError) {
        console.error('[Summary API] Refinement update error:', updateError.message);
        // Still return the refined text — the client can use it
        return NextResponse.json({
          success: true,
          data: { ...existing, summary_content: refinedText, format_parts: chunkReport, format_partial: chunkedPartial },
          saved: false,
        }, { headers: rateLimitHeaders });
      }

      dbUpdateSucceeded = true;
      updatedData = updated;
    } catch (saveErr) {
      const errMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
      if (errMsg === 'db_update_timeout') {
        console.warn('[Summary API] Refine DB update timed out — returning refined text without DB confirmation');
      } else {
        console.error('[Summary API] Refine DB save error:', errMsg);
      }
      // Return the refined text anyway — client can save it via a separate request
      return NextResponse.json({
        success: true,
        data: { ...existing, summary_content: refinedText, format_parts: chunkReport, format_partial: chunkedPartial },
        saved: false,
      }, { headers: rateLimitHeaders });
    }

    return NextResponse.json({
      success: true,
      data: updatedData ? { ...updatedData, format_parts: chunkReport, format_partial: chunkedPartial } : updatedData,
      saved: dbUpdateSucceeded,
    }, { headers: rateLimitHeaders });
  } catch (error: unknown) {
    // A failed format costs nothing: give the held coins back before reporting the error.
    try { await releaseHold(formatHold); } catch { /* release is best effort */ }
    console.error('[Summary API] PUT (refine) error:', error);

    if (isAiError(error)) {
      const statusMap: Record<string, number> = {
        'RATE_LIMIT': 429,
        'AUTH_ERROR': 503,
        'TIMEOUT': 504,
        'NOT_CONFIGURED': 503,
        'MODEL_ERROR': 503,
        'CONNECTION_ERROR': 504,
        'EMPTY_RESPONSE': 502,
        'UNKNOWN': 500,
      };
      const status = statusMap[error.code] || 500;
      console.error('[Summary API] AiProviderError:', error.code, error.provider, error.userMessage);
      return NextResponse.json(
        { success: false, error: error.userMessage },
        { status }
      );
    }

    const errMsg = error instanceof Error ? error.message : String(error);
    console.error('[Summary API] Unhandled refine error:', errMsg);
    return safeErrorResponse('حدث خطأ أثناء تنقيح النص');
  }
}

import { apiNotFound } from '@/lib/api-not-found';
export { apiNotFound as GET, apiNotFound as PATCH, apiNotFound as DELETE, apiNotFound as HEAD, apiNotFound as OPTIONS };

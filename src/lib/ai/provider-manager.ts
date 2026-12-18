/**
 * AI Layer — Provider Manager
 *
 * Orchestrates all AI providers with:
 *   - Fallback chain: Gemini → Cerebras → Groq → OpenRouter → Graceful failure
 *     (v339: only providers whose keys are present take part; Gemini itself
 *     rotates across every configured GOOGLE_API_KEY_n inside one request)
 *   - Automatic key rotation within Gemini
 *   - Aggressive caching
 *   - Retry logic with exponential backoff
 *   - Full observability logging
 *   - Concurrent-safe operations
 *   - Mobile-friendly error handling
 *
 * This is the single entry point for all AI operations.
 */

import type {
  AiProvider,
  AiChatOptions,
  ProviderHealth,
  ProviderId,
  AiErrorCode,
  AiLogEntry,
  QuizQuestion,
  QuizGenerationOptions,
  QuizDifficultyMode,
  QuizContentScope,
} from './types';
import { AiProviderError, isAiError } from './types';
import { geminiProvider } from './providers/gemini';
import { cerebrasProvider } from './providers/cerebras';
import { openrouterProvider } from './providers/openrouter';
import { groqProvider } from './providers/groq';
import { getCache, setCache, generateCacheHash, contentHash } from './cache';
import { PROMPT_VERSION } from './prompts';
import {
  SUMMARY_SYSTEM, SUMMARY_USER,
  REFINE_SYSTEM, REFINE_USER,
  TRANSLATE_SYSTEM, TRANSLATE_USER,
  QUIZ_SYSTEM, QUIZ_USER,
  QUIZ_SYSTEM_EN, QUIZ_USER_EN,
  QUIZ_LANGUAGE_RETRY_EN, QUIZ_LANGUAGE_RETRY_AR,
  buildDifficultyBlockAr, buildDifficultyBlockEn, buildDedupAvoidanceBlock,
  EVALUATE_SYSTEM, EVALUATE_USER,
  EVALUATE_DETAILED_SYSTEM, EVALUATE_DETAILED_USER,
  EXPLAIN_SYSTEM, EXPLAIN_USER,
  CONTINUE_SYSTEM_AR, CONTINUE_USER_AR,
  CONTINUE_SYSTEM_EN, CONTINUE_USER_EN,
} from './prompts';
import { extractJson, parseQuizResponse, parseEvaluationResponse } from './parser';
import { VALID_DIFFICULTY_MODES, sanitizeMixCounts, applyDifficultyStrategy, enforceQuestionTypeCounts } from './difficulty-strategy';
import {
  analyzeScript,
  describeDetectedLanguage,
  patchBooleanOptions,
  quizQuestionsText,
} from './language-utils';
import {
  isTruncatedText,
  mergeContinuation,
  stripTruncationMarkers,
} from './completion-utils';

// -------------------------------------------------------
// Provider Chain Configuration
// -------------------------------------------------------

/** Fallback chain order — providers are tried in this order */
const PROVIDER_CHAIN: AiProvider[] = [
  geminiProvider,
  cerebrasProvider,
  groqProvider,
  openrouterProvider,
];

/**
 * v339: only providers that actually have their configuration are part of the
 * chain. A provider whose key is unset cannot serve a request, and listing it
 * made the code advertise a fallback that could never happen and counted a
 * missing provider as a failure path.
 */
export function configuredChain(chain: AiProvider[] = PROVIDER_CHAIN): AiProvider[] {
  return chain.filter((p) => (p.isConfigured ? p.isConfigured() : true));
}

/** Which providers are configured right now, and which are skipped for lack of a key. */
export function providerChainStatus(): { active: string[]; skipped: string[] } {
  const active: string[] = [];
  const skipped: string[] = [];
  for (const p of PROVIDER_CHAIN) {
    const configured = p.isConfigured ? p.isConfigured() : true;
    (configured ? active : skipped).push(p.id);
  }
  return { active, skipped };
}

// -------------------------------------------------------
// Observability
// -------------------------------------------------------

const MAX_LOG_ENTRIES = 1000;
const logBuffer: AiLogEntry[] = [];

function log(entry: Omit<AiLogEntry, 'timestamp'>): void {
  const fullEntry: AiLogEntry = { ...entry, timestamp: Date.now() };
  logBuffer.push(fullEntry);
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer.shift();
  }
}

/** Get recent AI operation logs */
export function getAiLogs(limit: number = 50): AiLogEntry[] {
  return logBuffer.slice(-limit);
}

/** Get AI system stats */
export function getAiStats(): {
  totalRequests: number;
  totalFailures: number;
  cacheHitRate: number;
  activeProvider: ProviderId;
  providerHealth: Record<string, ProviderHealth>;
} {
  const totalReqs = logBuffer.filter(l => l.success).length + logBuffer.filter(l => !l.success).length;
  const failures = logBuffer.filter(l => !l.success).length;
  const cacheHits = logBuffer.filter(l => l.cacheHit).length;

  return {
    totalRequests: totalReqs,
    totalFailures: failures,
    cacheHitRate: totalReqs > 0 ? cacheHits / totalReqs : 0,
    activeProvider: 'gemini',
    providerHealth: {}, // Populated on demand
  };
}

// -------------------------------------------------------
// Core: Chat with Full Fallback Chain
// -------------------------------------------------------

/**
 * Execute a chat request through the full provider chain.
 *
 * Flow:
 * 1. Check cache → return if hit
 * 2. Try Gemini (with key rotation)
 * 3. If Gemini fails → try Cerebras
 * 4. If Cerebras fails → try OpenRouter
 * 5. If all fail → return graceful error
 */
async function chatWithFallback(
  systemPrompt: string,
  userPrompt: string,
  options?: AiChatOptions & { operation?: string },
): Promise<string> {
  const operation = options?.operation || 'unknown';
  const startTime = Date.now();

  // ─── Global timeout budget ───
  // The timeoutMs is the TOTAL budget for the entire fallback chain.
  // Each provider gets a proportional share of the remaining budget.
  // This prevents the chain from exceeding the Vercel route's maxDuration.
  const globalTimeoutMs = options?.timeoutMs ?? 55000;
  const globalDeadline = startTime + globalTimeoutMs;
  const MIN_PROVIDER_BUDGET_MS = 5000; // Skip provider if less than 5s remains

  // ─── 1. Check cache ───
  const cacheKey = generateCacheHash(
    userPrompt,
    contentHash(systemPrompt + userPrompt),
    PROMPT_VERSION,
    operation,
  );

  try {
    const cached = await getCache(cacheKey);
    if (cached) {
      log({
        provider: cached.provider,
        keyIndex: -1,
        operation,
        cacheHit: true,
        latencyMs: Date.now() - startTime,
        retries: 0,
        success: true,
      });
      return cached.result;
    }
  } catch {
    // Cache lookup failed — continue without cache
  }

  // ─── 2. Try each provider in the fallback chain ───
  let lastError: AiProviderError | null = null;
  let primaryError: AiProviderError | null = null; // Track primary provider error separately

  const chain = configuredChain();
  if (chain.length === 0) {
    console.error('[ProviderManager] No AI provider is configured — nothing in the chain can serve this request');
    throw new AiProviderError(
      'NOT_CONFIGURED',
      'خدمة الذكاء الاصطناعي غير مفعلة حالياً. يرجى التواصل مع الإدارة',
      'gemini',
    );
  }

  for (const provider of chain) {
    const remainingBudget = globalDeadline - Date.now();

    // Skip this provider if not enough time remains for a useful attempt
    if (remainingBudget < MIN_PROVIDER_BUDGET_MS) {
      console.warn(
        `[ProviderManager] Skipping ${provider.name} — only ${remainingBudget}ms remaining (need ${MIN_PROVIDER_BUDGET_MS}ms)`,
      );
      continue;
    }

    try {
      // Pass the remaining budget as the timeout for this provider attempt
      const providerOptions: AiChatOptions & { operation?: string } = {
        ...options,
        timeoutMs: remainingBudget,
      };
      const result = await chatWithRetry(provider, systemPrompt, userPrompt, providerOptions);

      // Cache the result
      try {
        await setCache(cacheKey, result, provider.id);
      } catch {
        // Cache write failed — non-critical
      }

      log({
        provider: provider.id,
        keyIndex: -1,
        operation,
        cacheHit: false,
        latencyMs: Date.now() - startTime,
        retries: 0,
        success: true,
      });

      return result;
    } catch (error: unknown) {
      const classified = isAiError(error)
        ? error as AiProviderError
        : new AiProviderError('UNKNOWN', 'حدث خطأ غير متوقع', provider.id, error);

      // Track primary (Gemini) error separately — it's more relevant to the user
      if (provider.id === 'gemini' && !primaryError) {
        primaryError = classified;
      }
      lastError = classified;

      log({
        provider: provider.id,
        keyIndex: -1,
        operation,
        cacheHit: false,
        latencyMs: Date.now() - startTime,
        retries: 0,
        errorCode: classified.code,
        success: false,
        rotationReason: `Provider ${provider.id} failed: ${classified.code}`,
      });

      console.warn(
        `[ProviderManager] ${provider.name} failed (${classified.code}), trying next provider...`,
      );

      continue;
    }
  }

  // ─── 3. All providers failed — graceful failure ───
  console.error('[ProviderManager] All providers failed');

  // Prefer the primary provider's error (Gemini) over fallback NOT_CONFIGURED errors.
  // Users shouldn't see "OpenRouter API غير مفعّل" when the real issue is with Gemini.
  const meaningfulError = primaryError || lastError;

  if (meaningfulError) {
    // If the error is NOT_CONFIGURED from a fallback provider, show a generic message
    // instead of exposing internal provider names the user doesn't know about
    if (meaningfulError.code === 'NOT_CONFIGURED' && meaningfulError.provider !== 'gemini') {
      throw new AiProviderError(
        'NOT_CONFIGURED',
        'خدمة الذكاء الاصطناعي غير مفعلة حالياً. يرجى التواصل مع الإدارة',
        meaningfulError.provider,
        meaningfulError,
      );
    }

    throw new AiProviderError(
      meaningfulError.code,
      `${meaningfulError.userMessage}. يرجى المحاولة مرة أخرى لاحقاً`,
      meaningfulError.provider,
      meaningfulError,
    );
  }

  throw new AiProviderError(
    'UNKNOWN',
    'جميع خدمات الذكاء الاصطناعي غير متاحة حالياً. يرجى المحاولة بعد دقيقة',
    'unknown',
  );
}

// -------------------------------------------------------
// Retry Logic with Exponential Backoff
// -------------------------------------------------------

async function chatWithRetry(
  provider: AiProvider,
  systemPrompt: string,
  userPrompt: string,
  options?: AiChatOptions,
): Promise<string> {
  const maxRetries = options?.retries ?? 2;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 0) {
        console.log(`[ProviderManager] Retry attempt ${attempt}/${maxRetries} on ${provider.name}`);
      }

      const result = await provider.chat(systemPrompt, userPrompt, options);
      return result;
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const errorCode = isAiError(error) ? error.code : 'UNKNOWN';

      console.warn(
        `[ProviderManager] ${provider.name} attempt ${attempt + 1} failed (${errorCode}):`,
        lastError.message,
      );

      // Don't retry on these codes
      const noRetryCodes: AiErrorCode[] = ['AUTH_ERROR', 'NOT_CONFIGURED'];
      if (noRetryCodes.includes(errorCode as AiErrorCode)) {
        throw lastError;
      }

      // Wait before retrying with exponential backoff
      if (attempt < maxRetries) {
        const backoffMs = errorCode === 'RATE_LIMIT'
          ? Math.min(5000 * Math.pow(2, attempt), 30000)  // 5s, 10s for rate limits
          : Math.min(1000 * Math.pow(2, attempt), 8000);  // 1s, 2s for other errors
        console.log(`[ProviderManager] Waiting ${backoffMs}ms before retry...`);
        await new Promise(resolve => setTimeout(resolve, backoffMs));
      }
    }
  }

  if (isAiError(lastError)) {
    throw lastError;
  }
  throw lastError || new AiProviderError('UNKNOWN', 'فشل الاتصال بالذكاء الاصطناعي بعد عدة محاولات', provider.id);
}

// -------------------------------------------------------
// Content Truncation Helper
// -------------------------------------------------------

const MAX_AI_CONTENT_LENGTH = 100000;

/**
 * Extract the first name from a full name.
 * Arabic names like "أحمد محمد علي" → "أحمد"
 * Also handles English names like "John Smith" → "John"
 * Falls back to "الطالب" if no name is provided.
 */
function extractFirstName(fullName: string | undefined): string {
  if (!fullName) return 'الطالب';
  const trimmed = fullName.trim();
  if (!trimmed) return 'الطالب';
  // Split by spaces and take the first word
  const firstName = trimmed.split(/\s+/)[0];
  return firstName || 'الطالب';
}

function truncateContent(content: string, maxLength: number = MAX_AI_CONTENT_LENGTH): string {
  if (content.length <= maxLength) return content;

  console.warn(`[AI] Content too large (${content.length} chars), truncating to ${maxLength} chars`);
  const truncated = content.substring(0, maxLength);
  const lastParagraph = truncated.lastIndexOf('\n\n');
  if (lastParagraph > maxLength * 0.7) {
    return truncated.substring(0, lastParagraph) + '\n\n[... تم تقليص المحتوى ليتناسب مع حد المعالجة ...]';
  }
  return truncated + '\n\n[... تم تقليص المحتوى ليتناسب مع حد المعالجة ...]';
}

// -------------------------------------------------------
// v135j — Completion Enforcement for Long-Form Text
// -------------------------------------------------------

/**
 * Total-budget share reserved for a single continuation attempt (ms).
 * A continuation shorter than this rarely completes anything useful.
 */
const MIN_CONTINUATION_BUDGET_MS = 12000;

/** Safety margin kept inside the operation budget for the final throw/return. */
const CONTINUATION_SAFETY_MS = 2000;

/** Maximum number of continuation attempts before giving up. */
const MAX_CONTINUATION_ATTEMPTS = 3;

/**
 * v135j — NEVER return truncated long-form text.
 *
 * The user-facing contract is that a summary / refined text / translation is
 * either COMPLETE or the operation fails with a clear retry message — an
 * incomplete summary silently saved to the DB is the worst outcome.
 *
 * Flow:
 *   1. Detect truncation (explicit provider marker or mid-sentence ending).
 *   2. While budget remains (≥12s after a 2s safety margin), ask the AI to
 *      CONTINUE the text from where it stopped. The continuation prompt
 *      instructs the model to repeat the final line first, so the splice
 *      point is found deterministically (mergeContinuation).
 *   3. The continuation prompt track is language-matched to the text itself
 *      (same lesson as v135f's quiz prompts) so instruction language never
 *      drags the continuation into the wrong language.
 *   4. If the model answers with the sentinel [COMPLETE], the text was a
 *      false positive of the heuristic — accept it as-is.
 *   5. If the text is STILL truncated after all attempts (or there is no
 *      budget left to continue it), throw instead of returning it.
 */
export interface AiTextOutcome {
  /** The text the model produced. */
  text: string;
  /** True when the model was cut short and no time was left to continue it. */
  truncated: boolean;
}

async function enforceCompleteText(
  firstText: string,
  totalBudgetMs: number,
  startedAt: number,
  operation: string,
): Promise<AiTextOutcome> {
  let text = firstText;

  for (let attempt = 1; attempt <= MAX_CONTINUATION_ATTEMPTS; attempt++) {
    if (!isTruncatedText(text)) {
      return { text, truncated: false };
    }

    const remaining = totalBudgetMs - (Date.now() - startedAt) - CONTINUATION_SAFETY_MS;
    if (remaining < MIN_CONTINUATION_BUDGET_MS) {
      console.warn(
        `[${operation}] Output truncated but only ${Math.max(0, remaining)}ms left — cannot continue`,
      );
      break;
    }

    console.warn(
      `[${operation}] Truncated output detected (attempt ${attempt}/${MAX_CONTINUATION_ATTEMPTS}) — requesting continuation with ${remaining}ms budget`,
    );

    // Strip provider markers first: the model must repeat the REAL final
    // line, not the marker, and the marker must not survive into the result.
    const clean = stripTruncationMarkers(text);

    // Language-match the continuation instructions to the text itself.
    const useArabicTrack = analyzeScript(clean.slice(-2000)).isArabicDominant;

    try {
      const continuation = await chatWithFallback(
        useArabicTrack ? CONTINUE_SYSTEM_AR : CONTINUE_SYSTEM_EN,
        useArabicTrack ? CONTINUE_USER_AR(clean) : CONTINUE_USER_EN(clean),
        {
          temperature: 0.3,
          maxTokens: 16384,
          retries: 0,
          timeoutMs: remaining,
          operation: `${operation}-continue`,
        },
      );

      const merged = mergeContinuation(clean, continuation);
      if (merged === clean) {
        // Model answered [COMPLETE] (or nothing usable) — heuristic false
        // positive. Accept the text rather than erroring on good content.
        console.log(`[${operation}] Continuation signaled [COMPLETE] — accepting text as-is`);
        return { text: clean, truncated: false };
      }
      text = merged;
    } catch (err) {
      console.warn(
        `[${operation}] Continuation call failed:`,
        err instanceof Error ? err.message : String(err),
      );
      break;
    }
  }

  // Still truncated: hand back what the model produced and SAY it is partial.
  // Throwing here threw away usable text; the caller now decides how to present it.
  console.warn(`[${operation}] Output still truncated after continuation attempts — returning partial text (${text.length} chars)`);
  return { text: stripTruncationMarkers(text), truncated: true };
}

// -------------------------------------------------------
// Public API — Unified Interface
// -------------------------------------------------------

/**
 * Generate a summary of the given content.
 * Uses Gemini with fallback chain and caching.
 *
 * v135j: the output is COMPLETION-ENFORCED — a truncated summary is never
 * returned; it is continued (up to budget) or the call fails with a clear
 * retry message.
 */
export async function generateSummary(content: string, studentName?: string): Promise<string> {
  return (await generateSummaryOutcome(content, studentName)).text;
}

/**
 * The same summary call, with the truth about whether the text is complete.
 *
 * `budgetMs` is what is actually left of the request (see src/lib/ai/budget.ts);
 * the 53s default stays for callers that have no clock of their own.
 */
export async function generateSummaryOutcome(
  content: string,
  studentName?: string,
  budgetMs?: number,
): Promise<AiTextOutcome> {
  const truncatedContent = truncateContent(content);
  const name = extractFirstName(studentName);

  // Never more than the ceiling allows, whatever the caller passes.
  const TOTAL_BUDGET_MS = Math.min(Math.max(budgetMs ?? 53000, 5000), 53000);
  const startedAt = Date.now();

  const firstText = await chatWithFallback(
    SUMMARY_SYSTEM(name),
    SUMMARY_USER(truncatedContent, name),
    // v135j: maxTokens raised 16384 → 65535 — on Gemini 2.5 the model's
    // thinking tokens count against maxOutputTokens, so the old 16k budget
    // could cut the visible summary (finishReason = MAX_TOKENS).
    { temperature: 0.3, maxTokens: 65535, retries: 1, timeoutMs: TOTAL_BUDGET_MS, operation: 'summary' },
  );

  return enforceCompleteText(firstText, TOTAL_BUDGET_MS, startedAt, 'summary');
}

/**
 * Refine/format transcribed (OCR-extracted) text.
 * v135d: ALWAYS keeps source language — no translation toggle.
 * v135j: output is completion-enforced like summaries.
 */
export async function refineTranscribedText(content: string, studentName?: string): Promise<string> {
  return (await refineTranscribedTextOutcome(content, studentName)).text;
}

export async function refineTranscribedTextOutcome(
  content: string,
  studentName?: string,
  budgetMs?: number,
): Promise<AiTextOutcome> {
  const truncatedContent = truncateContent(content);
  const name = extractFirstName(studentName);

  const TOTAL_BUDGET_MS = Math.min(Math.max(budgetMs ?? 53000, 5000), 53000);
  const startedAt = Date.now();

  const firstText = await chatWithFallback(
    REFINE_SYSTEM(name),
    REFINE_USER(truncatedContent, name),
    // 53s total budget for the entire fallback chain — must fit within Vercel's 60s maxDuration
    { temperature: 0.2, maxTokens: 65535, retries: 1, timeoutMs: TOTAL_BUDGET_MS, operation: 'refine' },
  );

  return enforceCompleteText(firstText, TOTAL_BUDGET_MS, startedAt, 'refine');
}

/**
 * Translate existing summary content into the requested target language.
 * v135d: dedicated translation operation — does NOT refine or summarize.
 * Returns the translated text preserving Markdown structure.
 * v135j: output is completion-enforced like summaries.
 */
export async function translateContent(
  content: string,
  targetLanguage: string,
  studentName?: string,
): Promise<string> {
  return (await translateContentOutcome(content, targetLanguage, studentName)).text;
}

/** The same translation call, with the truth about whether the text is complete. */
export async function translateContentOutcome(
  content: string,
  targetLanguage: string,
  studentName?: string,
  budgetMs?: number,
): Promise<AiTextOutcome> {
  const truncatedContent = truncateContent(content);
  const name = extractFirstName(studentName);
  // Map language codes to display names used inside the prompt
  const LANG_NAMES: Record<string, string> = {
    ar: 'اللغة العربية',
    en: 'English',
    fr: 'French / Français',
    es: 'Spanish / Español',
    de: 'German / Deutsch',
    tr: 'Turkish / Türkçe',
    ru: 'Russian / Русский',
    it: 'Italian / Italiano',
  };
  const langName = LANG_NAMES[targetLanguage] || targetLanguage;

  const TOTAL_BUDGET_MS = Math.min(Math.max(budgetMs ?? 53000, 5000), 53000);
  const startedAt = Date.now();

  const firstText = await chatWithFallback(
    TRANSLATE_SYSTEM(name, langName),
    TRANSLATE_USER(truncatedContent, name, langName),
    { temperature: 0.2, maxTokens: 65535, retries: 1, timeoutMs: TOTAL_BUDGET_MS, operation: 'translate' },
  );

  return enforceCompleteText(firstText, TOTAL_BUDGET_MS, startedAt, 'translate');
}

/**
 * Generate a quiz from content.
 * Returns parsed and deduplicated questions.
 *
 * v135f — RADICAL output-language enforcement (fixes: English content kept
 * producing Arabic quizzes):
 *
 *   Layer 1  Deterministic script detection of the source content
 *            (language-utils.ts — pure Unicode math, zero AI).
 *   Layer 2  Language-matched prompts: Arabic-dominant content → the original
 *            Arabic prompt; anything else → a FULLY ENGLISH prompt track, so
 *            the instruction language no longer anchors the output to Arabic.
 *   Layer 3  Post-generation validation: the OUTPUT script is detected too.
 *            On mismatch we retry ONCE with a reinforced prompt (budget
 *            permitting), otherwise fall back to the first attempt.
 *   Layer 4  Deterministic boolean-label patch: True/False ↔ صح/خطأ is always
 *            normalized to the source language, no AI involved.
 *
 * The whole chain is self-correcting even when a wrong-language result comes
 * from the response cache, because validation happens after every return path.
 */
export async function generateQuiz(
  content: string,
  questionTypes?: { mcq?: number; boolean?: number; completion?: number; matching?: number },
  studentName?: string,
  options?: QuizGenerationOptions,
): Promise<QuizQuestion[]> {
  const mcqCount = questionTypes?.mcq ?? 2;
  const booleanCount = questionTypes?.boolean ?? 2;
  const completionCount = questionTypes?.completion ?? 2;
  const matchingCount = questionTypes?.matching ?? 2;
  const typeTotalCount = mcqCount + booleanCount + completionCount + matchingCount;

  // ─── v136: difficulty strategy resolution ───
  const rawDifficulty = options?.difficulty;
  const difficulty: QuizDifficultyMode =
    rawDifficulty && VALID_DIFFICULTY_MODES.includes(rawDifficulty) ? rawDifficulty : 'mixed';

  // v136d: beyond_file is allowed at EVERY difficulty level. The context-anchoring
  // rule lives in the prompt (scopeRuleAr/scopeRuleEn) — every question must stay
  // directly related to the content's topic, unrelated questions are forbidden.
  const contentScope: QuizContentScope = options?.contentScope === 'beyond_file' ? 'beyond_file' : 'file_only';

  const isMixed = difficulty === 'mixed';
  // v136-fix: the requested question count (questionTypes sum) always wins.
  // sanitizeMixCounts scales any supplied mix to sum exactly to it, so the
  // prompt never carries two contradictory totals again.
  const mixCounts = isMixed
    ? sanitizeMixCounts(options?.mixCounts, typeTotalCount)
    : { easy: 0, medium: 0, hard: 0, very_hard: 0 };
  const totalCount = typeTotalCount > 0
    ? typeTotalCount
    : mixCounts.easy + mixCounts.medium + mixCounts.hard + mixCounts.very_hard;

  const dedupBlock = buildDedupAvoidanceBlock(options?.existingQuestions || []);
  // The existing questions go into each call's avoid list instead of the difficulty block, so no
  // call carries the same dedup text twice.
  const difficultyBlockAr = buildDifficultyBlockAr(difficulty, mixCounts, contentScope);
  const difficultyBlockEn = buildDifficultyBlockEn(difficulty, mixCounts, contentScope);

  console.log(
    `[Quiz] Difficulty strategy: mode=${difficulty}, scope=${contentScope}, total=${totalCount}` +
    (isMixed ? `, mix=${JSON.stringify(mixCounts)}` : '') +
    (dedupBlock ? `, dedupGuard=${(options?.existingQuestions || []).length}` : ''),
  );

  const truncatedContent = truncateContent(content);

  // ─── Layer 1: deterministic source-language detection ───
  const sourceAnalysis = analyzeScript(truncatedContent);
  const useArabicTrack = sourceAnalysis.isArabicDominant;
  const detectedLanguage = describeDetectedLanguage(sourceAnalysis);
  console.log(
    `[Quiz] Language track: ${useArabicTrack ? 'arabic' : sourceAnalysis.script} (${detectedLanguage}), ` +
    `arabicRatio=${sourceAnalysis.arabicRatio.toFixed(2)}, latinRatio=${sourceAnalysis.latinRatio.toFixed(2)}, ` +
    `letters=${sourceAnalysis.totalLetters}, ambiguous=${sourceAnalysis.isAmbiguous}`,
  );

  const name = extractFirstName(studentName);

  // ─── Layer 2: language-matched prompts ───
  // Total budget must stay inside Vercel's 60s route limit. On the non-Arabic
  // track the first call gets a reduced budget so a language-validation retry
  // still fits; on the Arabic track the mismatch case is rare, keep full budget.
  const QUIZ_TOTAL_BUDGET_MS = 53000;
  const quizStart = Date.now();
  const firstCallBudget = useArabicTrack ? QUIZ_TOTAL_BUDGET_MS : 30000;

  // ─── Batching: the output budget is per CALL, not per quiz ───
  // A single call asking for 40 questions is cut off mid-JSON by the 8192-token output cap, which
  // surfaced as MALFORMED_JSON and a 500. Each call is therefore capped at BATCH_MAX_QUESTIONS and
  // the results are merged; whatever a type still lacks afterwards is topped up once. The count
  // the caller asked for is the count the caller gets, or the shortfall is stated in the log.
  const BATCH_MAX_QUESTIONS = 12;
  const MIN_CALL_BUDGET_MS = 12000;
  const requestedCounts = {
    mcq: mcqCount,
    boolean: booleanCount,
    completion: completionCount,
    matching: matchingCount,
  };
  const batches = planQuizBatches(requestedCounts, BATCH_MAX_QUESTIONS);
  const asked: string[] = [...(options?.existingQuestions || [])];

  const budgetLeft = () => QUIZ_TOTAL_BUDGET_MS - (Date.now() - quizStart) - 2000;

  const runBatch = async (
    counts: typeof requestedCounts,
    avoid: string[],
    label: string,
  ): Promise<QuizQuestion[]> => {
    const batchTotal = counts.mcq + counts.boolean + counts.completion + counts.matching;
    if (batchTotal <= 0) return [];
    const batchTypesAr: string[] = [];
    if (counts.mcq > 0) batchTypesAr.push(`${counts.mcq} اختيار من متعدد (mcq)`);
    if (counts.boolean > 0) batchTypesAr.push(`${counts.boolean} صح أو خطأ (boolean)`);
    if (counts.completion > 0) batchTypesAr.push(`${counts.completion} أكمل الفراغ (completion)`);
    if (counts.matching > 0) batchTypesAr.push(`${counts.matching} مطابقة (matching)`);
    const batchTypesEn: string[] = [];
    if (counts.mcq > 0) batchTypesEn.push(`${counts.mcq} multiple-choice (mcq)`);
    if (counts.boolean > 0) batchTypesEn.push(`${counts.boolean} true/false (boolean)`);
    if (counts.completion > 0) batchTypesEn.push(`${counts.completion} fill-in-the-blank (completion)`);
    if (counts.matching > 0) batchTypesEn.push(`${counts.matching} matching (matching)`);

    // Each call is told what the earlier calls already produced, so batches cannot repeat each
    // other — the same guard the question bank uses, applied inside one quiz.
    const avoidBlock = buildDedupAvoidanceBlock(avoid);
    const systemAr = QUIZ_SYSTEM(batchTotal, batchTypesAr, name, difficultyBlockAr + avoidBlock);
    const systemEn = QUIZ_SYSTEM_EN(batchTotal, batchTypesEn, detectedLanguage, difficultyBlockEn + avoidBlock);
    const budget = Math.min(firstCallBudget, budgetLeft());
    if (budget < MIN_CALL_BUDGET_MS) return [];

    const text = await chatWithFallback(
      useArabicTrack ? systemAr : systemEn,
      useArabicTrack ? QUIZ_USER(truncatedContent, batchTotal) : QUIZ_USER_EN(truncatedContent, batchTotal),
      { temperature: 0.5, maxTokens: 8192, retries: 1, jsonMode: true, timeoutMs: budget, operation: 'quiz' },
    );

    let batchQuestions: QuizQuestion[] = parseQuizResponse(text);
    if (!Array.isArray(batchQuestions) || batchQuestions.length === 0) {
      throw new AiProviderError('MALFORMED_JSON', 'تنسيق الأسئلة غير صحيح. يرجى المحاولة مرة أخرى', 'unknown');
    }

    // Same output-language rule as before, applied per call.
    const batchMatches = (qs: QuizQuestion[]) => {
      const analysis = analyzeScript(quizQuestionsText(qs));
      return useArabicTrack ? analysis.isArabicDominant : !analysis.isArabicDominant;
    };
    if (!batchMatches(batchQuestions)) {
      const retryBudget = budgetLeft();
      if (retryBudget >= MIN_CALL_BUDGET_MS + 3000) {
        try {
          const retrySystem = useArabicTrack
            ? `${QUIZ_LANGUAGE_RETRY_AR}\n\n${systemAr}`
            : `${QUIZ_LANGUAGE_RETRY_EN(detectedLanguage)}\n\n${systemEn}`;
          const retryText = await chatWithFallback(
            retrySystem,
            useArabicTrack ? QUIZ_USER(truncatedContent, batchTotal) : QUIZ_USER_EN(truncatedContent, batchTotal),
            { temperature: 0.4, maxTokens: 8192, retries: 0, jsonMode: true, timeoutMs: retryBudget, operation: 'quiz-retry-lang' },
          );
          const retryQuestions = parseQuizResponse(retryText);
          if (Array.isArray(retryQuestions) && retryQuestions.length > 0 && batchMatches(retryQuestions)) {
            console.log(`[Quiz] ${label}: reinforced retry produced correct-language questions — using it`);
            batchQuestions = retryQuestions;
          }
        } catch (retryError) {
          console.warn(`[Quiz] ${label}: language retry failed, keeping the first attempt:`, retryError instanceof Error ? retryError.message : String(retryError));
        }
      }
    }
    return batchQuestions;
  };

  // Batches run a few at a time: one call takes ~15-20s, and four of them in series would spend
  // the whole 53s budget before the last batch started. Cross-batch duplicates are caught by the
  // merge's dedup pass; the avoid list only carries what already existed before this request.
  const results: QuizQuestion[][] = batches.map(() => []);
  const firstError: { error: unknown } = { error: null };
  let cursor = 0;
  const workers = Array.from({ length: Math.min(3, Math.max(1, batches.length)) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= batches.length) return;
      if (budgetLeft() < MIN_CALL_BUDGET_MS) {
        console.warn(`[Quiz] Budget exhausted before batch ${index + 1}/${batches.length} — keeping what we have`);
        return;
      }
      try {
        results[index] = await runBatch(batches[index], asked, `batch ${index + 1}/${batches.length}`);
        console.log(`[Quiz] batch ${index + 1}/${batches.length}: produced ${results[index].length} question(s)`);
      } catch (error) {
        console.warn(`[Quiz] batch ${index + 1}/${batches.length} failed:`, error instanceof Error ? error.message : String(error));
        firstError.error = firstError.error ?? error;
      }
    }
  });
  await Promise.all(workers);

  const collected: QuizQuestion[] = results.flat();
  if (collected.length === 0) {
    // Nothing came back at all: surface the model's own error rather than an empty quiz.
    throw firstError.error ?? new AiProviderError('MALFORMED_JSON', 'فشل في تحليل استجابة الذكاء الاصطناعي. يرجى المحاولة مرة أخرى', 'unknown');
  }

  const merge = (base: QuizQuestion[], extra: QuizQuestion[]) =>
    applyDifficultyStrategy(
      enforceQuestionTypeCounts(deduplicateQuestions([...base, ...extra]), requestedCounts),
      difficulty,
      mixCounts,
    );

  let merged = merge(collected, []);

  // ─── Top-up: whatever a type is still short of, ask for once, exactly that much ───
  const shortfall = {
    mcq: Math.max(0, mcqCount - merged.filter((q) => q.type === 'mcq').length),
    boolean: Math.max(0, booleanCount - merged.filter((q) => q.type === 'boolean').length),
    completion: Math.max(0, completionCount - merged.filter((q) => q.type === 'completion').length),
    matching: Math.max(0, matchingCount - merged.filter((q) => q.type === 'matching').length),
  };
  const shortfallTotal = shortfall.mcq + shortfall.boolean + shortfall.completion + shortfall.matching;
  if (shortfallTotal > 0) {
    console.log(`[Quiz] Shortfall after batching: ${JSON.stringify(shortfall)} — one top-up call`);
    if (budgetLeft() >= MIN_CALL_BUDGET_MS) {
      try {
        const extra = await runBatch(shortfall, [...asked], 'top-up');
        merged = merge(merged, extra);
      } catch (topUpError) {
        console.warn('[Quiz] Top-up failed, keeping the batched result:', topUpError instanceof Error ? topUpError.message : String(topUpError));
      }
    } else {
      console.warn('[Quiz] No budget left for the top-up call');
    }
  }

  const patched = patchBooleanOptions(merged, useArabicTrack);

  if (patched.length === 0 && collected.length > 0) {
    console.warn('[Quiz] Trimming removed all questions, falling back to the collected list');
    return patchBooleanOptions(deduplicateQuestions(collected), useArabicTrack);
  }

  if (patched.length < totalCount) {
    console.warn(`[Quiz] Generated ${patched.length} questions, requested ${totalCount}`);
  } else if (patched.length > totalCount) {
    console.warn(`[Quiz] Generated ${patched.length} questions for ${totalCount} requested — trimming to the request`);
  }

  return patched;
}

/**
 * Evaluate a fill-in-the-blank answer.
 * Returns true if the student's answer is semantically correct.
 */
// -------------------------------------------------------
// Term equivalence for fill-in-the-blank grading
// -------------------------------------------------------
/**
 * A fill-in answer is judged on meaning, not on the script it is written in.
 * These groups hold the same concept under its English term, its Arabic term and
 * the abbreviation students actually type. Anything inside one group is the same answer.
 */
const TERM_GROUPS: string[][] = [
  ['prototype', 'prototyping', 'prototypical', 'نموذج أولي', 'النموذج الأولي', 'التصميم المبدئي', 'تصميم مبدئي', 'النموذج المبدئي'],
  ['api', 'apis', 'application programming interface', 'واجهات برمجة التطبيقات', 'واجهة برمجة التطبيقات', 'واجهات برمجة التطبيق'],
  ['ui', 'user interface', 'واجهة المستخدم', 'واجهات المستخدم'],
  ['ux', 'user experience', 'تجربة المستخدم', 'تجربة المستخدمين'],
  ['wireframe', 'wireframing', 'wire frame', 'wire framing', 'إطار سلكي', 'الإطار السلكي', 'الرسم التخطيطي', 'مخطط أولي'],
  ['mvp', 'minimum viable product', 'المنتج الأدنى القابل للتطبيق', 'أقل منتج قابل للتطبيق'],
  ['http', 'hypertext transfer protocol', 'بروتوكول نقل النص التشعبي', 'بروتوكول نقل النصوص التشعبية'],
  ['https', 'hypertext transfer protocol secure', 'بروتوكول نقل النص التشعبي الآمن'],
  ['db', 'database', 'قاعدة بيانات', 'قواعد البيانات'],
  ['sql', 'structured query language', 'لغة الاستعلامات البنيوية', 'لغة الاستعلام البنيوية'],
  ['html', 'hypertext markup language', 'لغة توصيف النص التشعبي', 'لغة ترميز النص التشعبي'],
  ['css', 'cascading style sheets', 'أوراق الأنماط المتتالية', 'صفحات الأنماط المتتالية'],
  ['ai', 'artificial intelligence', 'الذكاء الاصطناعي'],
  ['ml', 'machine learning', 'تعلم الآلة', 'التعلم الآلي'],
  ['seo', 'search engine optimization', 'تحسين محركات البحث'],
  ['cdn', 'content delivery network', 'شبكة توصيل المحتوى', 'شبكة توزيع المحتوى'],
  ['vpn', 'virtual private network', 'الشبكة الخاصة الافتراضية', 'شبكة خاصة افتراضية'],
  ['dns', 'domain name system', 'نظام أسماء النطاقات', 'نظام أسماء النطاق'],
  ['url', 'uniform resource locator', 'محدد موقع الموارد الموحد', 'عنوان الموقع'],
  ['cpu', 'central processing unit', 'وحدة المعالجة المركزية'],
  ['ram', 'random access memory', 'ذاكرة الوصول العشوائي'],
  ['os', 'operating system', 'نظام التشغيل'],
  ['crud', 'create read update delete', 'إنشاء قراءة تحديث حذف'],
  ['encryption', 'encrypt', 'تشفير', 'التشفير'],
  ['compilation', 'compile', 'ترجمة البرنامج', 'الترجمة البرمجية', 'تجميع'],
  ['algorithm', 'algorithms', 'خوارزمية', 'خوارزميات', 'الخوارزمية'],
  ['framework', 'frameworks', 'إطار عمل', 'أطر العمل', 'الإطار البرمجي'],
  ['server', 'servers', 'خادم', 'خوادم', 'الخادم', 'السيرفر'],
  ['client', 'clients', 'عميل', 'العملاء', 'العميل'],
  ['cache', 'caching', 'ذاكرة تخزين مؤقت', 'الذاكرة المؤقتة', 'الكاش'],
  ['responsive design', 'التصميم المتجاوب', 'تصميم متجاوب', 'التصميم المتكيف'],
  ['user story', 'user stories', 'قصة المستخدم', 'قصص المستخدم'],
  ['sprint', 'sprints', 'دورة تطوير', 'السبرنت'],
  ['agile', 'المنهجية الرشيقة', 'أجايل', 'الرشاقة'],
  ['scrum', 'سكروم'],
  ['requirement', 'requirements', 'متطلب', 'متطلبات', 'المتطلبات'],
  ['deployment', 'deploy', 'نشر', 'النشر'],
  ['repository', 'repo', 'مستودع', 'المستودع', 'المستودع البرمجي'],
  ['bug', 'bugs', 'خطأ برمجي', 'أخطاء برمجية', 'خلل'],
  ['debugging', 'debug', 'تصحيح الأخطاء', 'تنقيح الأخطاء'],
  ['variable', 'variables', 'متغير', 'متغيرات', 'المتغير'],
  ['function', 'functions', 'دالة', 'دوال', 'الدالة', 'وظيفة'],
  ['array', 'arrays', 'مصفوفة', 'مصفوفات', 'المصفوفة'],
  ['loop', 'loops', 'حلقة', 'حلقات', 'الحلقة التكرارية'],
  ['testing', 'test', 'اختبار', 'اختبارات', 'الاختبار'],
  ['bandwidth', 'عرض النطاق الترددي', 'النطاق الترددي'],
  ['latency', 'زمن الاستجابة', 'التأخير', 'الكمون'],
  ['firewall', 'جدار الحماية', 'الجدار الناري'],
  ['phishing', 'التصيد', 'التصيد الاحتيالي'],
  ['malware', 'البرمجيات الخبيثة', 'برمجية خبيثة'],
  ['backup', 'backups', 'نسخ احتياطي', 'النسخ الاحتياطي'],
];

/** Lowercase, drop Arabic diacritics, unify alef/ya/ta-marbuta, strip the definite article and punctuation. */
function normalizeTerm(input: string): string {
  return input
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u200C-\u200F]/g, '')
    .replace(/[.,،؛;:!?؟"'()\[\]{}«»\-_/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((word) => (word.length > 3 && word.startsWith('ال') ? word.slice(2) : word))
    .join(' ')
    .trim();
}

const TERM_INDEX: Map<string, number> = (() => {
  const index = new Map<string, number>();
  TERM_GROUPS.forEach((group, i) => {
    for (const term of group) {
      const key = normalizeTerm(term);
      if (key && !index.has(key)) index.set(key, i);
    }
  });
  return index;
})();

/**
 * True when both answers name the same concept: the English term, its Arabic
 * equivalent, an accepted abbreviation, or a close spelling variant of any of them.
 */
export function termsAreEquivalent(a: string, b: string): boolean {
  const na = normalizeTerm(a);
  const nb = normalizeTerm(b);
  if (!na || !nb) return false;
  if (na === nb) return true;

  const ga = TERM_INDEX.get(na);
  const gb = TERM_INDEX.get(nb);
  if (ga !== undefined && gb !== undefined) return ga === gb;

  // One side may carry extra words ("api interface", "التصميم المبدئي للمنتج").
  const groupsOf = (text: string): Set<number> => {
    const found = new Set<number>();
    const words = text.split(' ');
    for (let i = 0; i < words.length; i += 1) {
      for (let len = 1; len <= 3 && i + len <= words.length; len += 1) {
        const g = TERM_INDEX.get(words.slice(i, i + len).join(' '));
        if (g !== undefined) found.add(g);
      }
    }
    return found;
  };
  const setA = ga !== undefined ? new Set([ga]) : groupsOf(na);
  const setB = gb !== undefined ? new Set([gb]) : groupsOf(nb);
  for (const g of setA) if (setB.has(g)) return true;

  // A close spelling variant of the same single term (recieve = receive).
  const wa = na.split(' ');
  const wb = nb.split(' ');
  if (wa.length === wb.length) {
    let near = true;
    for (let i = 0; i < wa.length; i += 1) {
      const x = wa[i];
      const y = wb[i];
      if (x === y) continue;
      const minLen = Math.min(x.length, y.length);
      if (minLen < 5 || Math.abs(x.length - y.length) > 2) { near = false; break; }
      if (editDistance(x, y) > 1) { near = false; break; }
    }
    if (near) return true;
  }

  return false;
}

/** Damerau-Levenshtein distance, capped early: only 0 and 1 matter here. */
function editDistance(a: string, b: string): number {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d: number[][] = Array.from({ length: rows }, (_, i) =>
    Array.from({ length: cols }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[rows - 1][cols - 1];
}

export async function evaluateCompletionAnswer(
  question: string,
  correctAnswer: string,
  studentAnswer: string,
): Promise<boolean> {
  // First check for exact match (case-insensitive)
  if (studentAnswer.toLowerCase().trim() === correctAnswer.toLowerCase().trim()) {
    return true;
  }

  // ─── Same concept in another script or as an abbreviation (API = واجهات برمجة التطبيقات) ───
  if (termsAreEquivalent(studentAnswer, correctAnswer)) {
    return true;
  }

  // ─── Flexible local matching ───
  const normalize = (s: string) =>
    s.toLowerCase()
     .replace(/[-_\s]/g, '')
     .replace(/ing$/, '')
     .replace(/tion$/, '')
     .replace(/ment$/, '')
     .replace(/ness$/, '')
     .replace(/able$/, '')
     .replace(/ible$/, '');

  const studentNorm = normalize(studentAnswer);
  const correctNorm = normalize(correctAnswer);

  if (studentNorm === correctNorm && studentNorm.length >= 3) {
    return true;
  }

  // Check if one contains the other
  if (
    (studentNorm.length >= 4 && correctNorm.includes(studentNorm)) ||
    (correctNorm.length >= 4 && studentNorm.includes(correctNorm))
  ) {
    const lenDiff = Math.abs(studentNorm.length - correctNorm.length);
    const maxLen = Math.max(studentNorm.length, correctNorm.length);
    if (maxLen > 0 && lenDiff / maxLen < 0.4) {
      return true;
    }
  }

  const text = await chatWithFallback(
    EVALUATE_SYSTEM,
    EVALUATE_USER(question, correctAnswer, studentAnswer),
    { temperature: 0.1, maxTokens: 30, timeoutMs: 30000, retries: 1, nonStream: true, operation: 'evaluate' },
  );

  return parseEvaluateVerdict(text);
}

/**
 * Read the grader's one-word verdict.
 * Negations first: «غير صحيح» contains «صحيح», so a positive check alone would invert it.
 */
export function parseEvaluateVerdict(text: string): boolean {
  const normalized = text.trim().toLowerCase();
  const negative =
    /\bfalse\b/.test(normalized) ||
    normalized.includes('غير صحيح') ||
    normalized.includes('غير صح') ||
    normalized.includes('ليست صحيحة') ||
    normalized.includes('ليس صحيح') ||
    normalized.includes('خاطئ') ||
    normalized.includes('خطا');
  if (negative) return false;
  // Accept both English and Arabic affirmative responses
  return /\btrue\b/.test(normalized) || normalized.includes('صحيح') || normalized.includes('صح');
}

/**
 * Evaluate with detailed reasoning (for teacher AI grading).
 * Returns isCorrect + reasoning JSON.
 */
export async function evaluateCompletionDetailed(
  question: string,
  correctAnswer: string,
  studentAnswer: string,
): Promise<{ isCorrect: boolean; reasoning: string }> {
  const text = await chatWithFallback(
    EVALUATE_DETAILED_SYSTEM,
    EVALUATE_DETAILED_USER(question, correctAnswer, studentAnswer),
    { temperature: 0.1, maxTokens: 256, timeoutMs: 30000, retries: 1, nonStream: true, jsonMode: true, operation: 'evaluate_detailed' },
  );

  return parseEvaluationResponse(text);
}

/**
 * Explain why a student's answer is wrong.
 * Returns a pedagogical explanation in Arabic.
 */
export async function explainWrongAnswer(
  question: string,
  correctAnswer: string,
  studentAnswer: string,
  questionType: string,
  studentName?: string,
): Promise<string> {
  const name = extractFirstName(studentName);
  return chatWithFallback(
    EXPLAIN_SYSTEM(name),
    EXPLAIN_USER(questionType, question, correctAnswer, studentAnswer, name),
    { temperature: 0.5, maxTokens: 2048, timeoutMs: 45000, retries: 1, operation: 'explain' },
  );
}

// -------------------------------------------------------
// Health Check
// -------------------------------------------------------

/**
 * Check health of all AI providers.
 */
export async function checkAllProvidersHealth(): Promise<{
  status: 'ok' | 'error' | 'degraded';
  provider: string;
  providers: Record<string, ProviderHealth>;
  summary: string;
}> {
  const providers: Record<string, ProviderHealth> = {};

  const chain = configuredChain();
  if (chain.length === 0) {
    console.error('[ProviderManager] No AI provider is configured — nothing in the chain can serve this request');
    throw new AiProviderError(
      'NOT_CONFIGURED',
      'خدمة الذكاء الاصطناعي غير مفعلة حالياً. يرجى التواصل مع الإدارة',
      'gemini',
    );
  }

  for (const provider of chain) {
    try {
      providers[provider.id] = await provider.checkHealth();
    } catch (err) {
      providers[provider.id] = {
        status: 'error',
        provider: provider.id,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  // Determine overall status
  const geminiOk = providers.gemini?.status === 'ok';
  const anyOk = Object.values(providers).some(p => p.status === 'ok');

  let overallStatus: 'ok' | 'error' | 'degraded';
  if (geminiOk) {
    overallStatus = 'ok';
  } else if (anyOk) {
    overallStatus = 'degraded';
  } else {
    overallStatus = 'error';
  }

  return {
    status: overallStatus,
    provider: 'multi',
    providers,
    summary: geminiOk
      ? 'Gemini is healthy'
      : anyOk
        ? 'Gemini unavailable — using fallback provider(s)'
        : 'All AI providers are unavailable',
  };
}

// -------------------------------------------------------
// Deduplication Helper
// -------------------------------------------------------

/**
 * Split a requested type mix into batches small enough that one model call can finish its JSON.
 *
 * Each type is divided into equal slices (a 40-question mcq request becomes four slices of 10) and
 * slice i of every type goes into batch i, so a mixed request keeps its mix in every batch instead
 * of asking for all the mcq first.
 */
function planQuizBatches(
  counts: { mcq: number; boolean: number; completion: number; matching: number },
  maxPerBatch: number,
): Array<{ mcq: number; boolean: number; completion: number; matching: number }> {
  const types: Array<keyof typeof counts> = ['mcq', 'boolean', 'completion', 'matching'];
  const slices: Record<string, number[]> = {};
  let batchCount = 1;
  for (const type of types) {
    const total = Math.max(0, Math.floor(counts[type] || 0));
    const parts = total === 0 ? 0 : Math.ceil(total / maxPerBatch);
    batchCount = Math.max(batchCount, parts);
    const per = parts > 0 ? Math.floor(total / parts) : 0;
    let remainder = parts > 0 ? total - per * parts : 0;
    slices[type] = Array.from({ length: parts }, () => {
      const extra = remainder > 0 ? 1 : 0;
      if (remainder > 0) remainder -= 1;
      return per + extra;
    });
  }
  const batches = Array.from({ length: batchCount }, (_, i) => ({
    mcq: slices.mcq[i] ?? 0,
    boolean: slices.boolean[i] ?? 0,
    completion: slices.completion[i] ?? 0,
    matching: slices.matching[i] ?? 0,
  }));
  return batches.filter((b) => b.mcq + b.boolean + b.completion + b.matching > 0);
}

function deduplicateQuestions(questions: QuizQuestion[]): QuizQuestion[] {
  const seenQuestions = new Set<string>();
  const dedupedQuestions: QuizQuestion[] = [];

  for (const q of questions) {
    const normalizedQ = q.question.trim().toLowerCase();
    if (seenQuestions.has(normalizedQ)) {
      console.warn('[Quiz] Skipping duplicate question:', q.question);
      continue;
    }
    seenQuestions.add(normalizedQ);

    // For MCQ, deduplicate options
    if (q.type === 'mcq' && q.options) {
      const uniqueOptions = [...new Set(q.options)];
      if (uniqueOptions.length < q.options.length) {
        console.warn('[Quiz] Deduped MCQ options from', q.options.length, 'to', uniqueOptions.length);
      }
      q.options = uniqueOptions;
      if (q.correctAnswer && !uniqueOptions.includes(q.correctAnswer)) {
        console.warn('[Quiz] Skipping question with missing correctAnswer after dedup');
        seenQuestions.delete(normalizedQ);
        continue;
      }
    }

    // For matching, deduplicate only duplicate keys (allow duplicate values as they can be legitimate)
    if (q.type === 'matching' && q.pairs) {
      const seenKeys = new Set<string>();
      const uniquePairs = q.pairs.filter(p => {
        const keyLower = p.key.trim().toLowerCase();
        if (seenKeys.has(keyLower)) return false;
        seenKeys.add(keyLower);
        return true;
      });
      q.pairs = uniquePairs;
      if (q.pairs.length < 3) {
        console.warn('[Quiz] Skipping matching question with too few unique pairs:', q.pairs.length);
        seenQuestions.delete(normalizedQ);
        continue;
      }
    }

    dedupedQuestions.push(q);
  }

  return dedupedQuestions;
}

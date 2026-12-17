/**
 * AI Layer — Groq Fallback Provider (OpenAI-compatible)
 *
 * Groq is OpenAI-compatible, so this adapter mirrors the Groq one: same
 * request shape, same model fallback inside one call, same error classification.
 * Groq is fast and its free tier is generous, which makes it a better second
 * provider than a free Groq model on latency.
 *
 * Configured by GROQ_API_KEY. Without it the provider manager leaves it out of
 * the chain entirely (see isConfigured).
 */

import type {
  AiProvider,
  AiChatOptions,
  ProviderHealth,
  ProviderId,
  AiErrorCode,
} from '../types';
import { AiProviderError, isAiError } from '../types';

// -------------------------------------------------------
// Constants
// -------------------------------------------------------

// Groq production models, tried in order. 70B first for quiz quality, then the
// fast 8B model, then a smaller fallback for when the bigger models are busy.
// The models this Groq account can actually call (verified against
// GET /openai/v1/models on the live key): the Llama ids this adapter first used
// return model_not_found, so they are gone. 120B first for quiz quality, then
// the Arabic-tuned ALLaM model, then the faster small models.
const GROQ_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'allam-2-7b',
  'openai/gpt-oss-20b',
];
const GROQ_BASE_URL = 'https://api.groq.com/openai/v1/chat/completions';
const GROQ_TIMEOUT_MS = 45000;
const MAX_AI_CONTENT_LENGTH = 24000;

// -------------------------------------------------------
// Groq Provider Implementation
// -------------------------------------------------------

export class GroqProvider implements AiProvider {
  readonly id: ProviderId = 'groq';
  readonly name = 'Groq';

  /** v339: without its key this provider cannot serve a request, so the chain skips it. */
  isConfigured(): boolean {
    return Boolean(process.env.GROQ_API_KEY && process.env.GROQ_API_KEY!.trim().length > 0);
  }

  private getApiKey(): string | null {
    return process.env.GROQ_API_KEY || null;
  }

  async chat(
    systemPrompt: string,
    userPrompt: string,
    options?: AiChatOptions,
  ): Promise<string> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      throw new AiProviderError('NOT_CONFIGURED', 'Groq API غير مفعّل', 'groq');
    }

    const truncatedUser = this.truncateContent(userPrompt);
    const timeoutMs = options?.timeoutMs ?? GROQ_TIMEOUT_MS;

    // Try each model in order until one works
    let lastError: AiProviderError | null = null;

    for (const model of GROQ_MODELS) {
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timeoutMs);

        const response = await fetch(GROQ_BASE_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${apiKey}`,
            // Groq needs no referer/title headers.
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: truncatedUser },
            ],
            temperature: options?.temperature ?? 0.4,
            // Groq's models cap output well below Gemini's ceiling.
            max_tokens: Math.min(options?.maxTokens ?? 4096, 8192),
          }),
          signal: controller.signal,
        });

        clearTimeout(timeout);

        if (!response.ok) {
          const errorText = await response.text().catch(() => '');
          const err = this.classifyHttpError(response.status, errorText);
          lastError = err;

          // If rate limited, try next model
          if (response.status === 429) continue;
          // If model not found, try next model
          if (response.status === 404) continue;

          throw err;
        }

        const data = await response.json();
        const text = data?.choices?.[0]?.message?.content || '';

        if (!text || text.trim().length === 0) {
          lastError = new AiProviderError('EMPTY_RESPONSE', 'لم يتمكن الذكاء الاصطناعي من إنشاء رد', 'groq');
          continue;
        }

        return text;
      } catch (error: unknown) {
        if (isAiError(error)) {
          lastError = error;
          continue;
        }
        lastError = this.classifyError(error);
        continue;
      }
    }

    throw lastError || new AiProviderError('UNKNOWN', 'فشل الاتصال بالذكاء الاصطناعي عبر Groq', 'groq');
  }

  private classifyHttpError(status: number, _errorText: string): AiProviderError {
    if (status === 429) {
      return new AiProviderError('RATE_LIMIT', 'تم تجاوز حد الطلبات', 'groq');
    }
    if (status === 401 || status === 403) {
      return new AiProviderError('AUTH_ERROR', 'خطأ في تكوين Groq', 'groq');
    }
    return new AiProviderError('UNKNOWN', `خطأ في الخادم (${status})`, 'groq');
  }

  private classifyError(error: unknown): AiProviderError {
    const errMsg = error instanceof Error ? error.message : String(error);
    const errStr = errMsg.toLowerCase();

    if (errStr.includes('abort') || errStr.includes('timeout')) {
      return new AiProviderError('TIMEOUT', 'انتهت مهلة الاتصال', 'groq', error);
    }
    if (errStr.includes('econnreset') || errStr.includes('network') || errStr.includes('fetch')) {
      return new AiProviderError('CONNECTION_ERROR', 'خطأ في الاتصال بالخادم', 'groq', error);
    }

    return new AiProviderError('UNKNOWN', `حدث خطأ: ${errMsg.substring(0, 100)}`, 'groq', error);
  }

  private truncateContent(content: string): string {
    if (content.length <= MAX_AI_CONTENT_LENGTH) return content;
    return content.substring(0, MAX_AI_CONTENT_LENGTH) + '\n\n[... تم تقليص المحتوى ...]';
  }

  async checkHealth(): Promise<ProviderHealth> {
    const apiKey = this.getApiKey();
    if (!apiKey) {
      return { status: 'not_configured', provider: 'groq', error: 'OPENROUTER_API_KEY not set' };
    }

    try {
      const startTime = Date.now();
      const result = await this.chat(
        'Reply with OK only.',
        'Say OK',
        { maxTokens: 5, temperature: 0, timeoutMs: 10000 },
      );
      return {
        status: result.trim().length > 0 ? 'ok' : 'error',
        provider: 'groq',
        model: GROQ_MODELS[0],
        latencyMs: Date.now() - startTime,
        activeKeys: 1,
        totalKeys: 1,
      };
    } catch (err) {
      return {
        status: 'error',
        provider: 'groq',
        model: GROQ_MODELS[0],
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  getHealthyKeyCount(): number {
    return this.getApiKey() ? 1 : 0;
  }

  getTotalKeyCount(): number {
    return this.getApiKey() ? 1 : 0;
  }

  reportKeyFailure(_keyIndex: number, _errorCode: AiErrorCode): void {
    // Single key — no rotation needed
  }

  reportKeySuccess(_keyIndex: number): void {
    // No-op
  }
}

export const groqProvider = new GroqProvider();

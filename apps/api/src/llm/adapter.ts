import type { z } from 'zod';
import type { AppEnv } from '../env.js';

export type SupportedLlmProvider = 'gemini' | 'groq';

export interface LlmCallOptions {
  systemPrompt: string;
  userPrompt: string;
  timeoutMs?: number;
  temperature?: number;
  maxOutputTokens?: number;
  onRateLimit?: (retryAfterMs: number) => void;
}

export interface LlmAdapter {
  readonly provider: SupportedLlmProvider | 'mock';
  readonly model: string;
  generateText(options: LlmCallOptions): Promise<string | null>;
  generateJson<T>(options: LlmCallOptions, schema: z.ZodType<T>): Promise<T | null>;
}

export interface HttpLlmAdapterConfig {
  provider: SupportedLlmProvider;
  apiKey: string;
  model: string;
  defaultTimeoutMs: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const DEFAULT_RETRY_AFTER_MS = 10_000;
const MAX_RETRY_AFTER_MS = 120_000;

/** Parses an HTTP `Retry-After` header (delta-seconds or HTTP-date) into milliseconds. */
export function parseRetryAfterMs(headerValue: string | null, nowMs: number = Date.now()): number {
  if (!headerValue) {
    return DEFAULT_RETRY_AFTER_MS;
  }
  const trimmed = headerValue.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const ms = Math.ceil(Number(trimmed) * 1000);
    return Math.min(Math.max(ms, 1000), MAX_RETRY_AFTER_MS);
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    const ms = Math.max(1000, parsedDate - nowMs);
    return Math.min(ms, MAX_RETRY_AFTER_MS);
  }
  return DEFAULT_RETRY_AFTER_MS;
}

function stripJsonCodeFence(text: string): string {
  const trimmed = text.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

interface GeminiResponseShape {
  candidates?: {
    content?: {
      parts?: { text?: string }[];
    };
  }[];
}

interface GroqResponseShape {
  choices?: {
    message?: {
      content?: string;
    };
  }[];
}

/**
 * Provider-agnostic HTTP LLM adapter supporting Gemini and Groq.
 * Enforces a hard AbortController timeout and returns `null` on any error or invalid output.
 */
export class HttpLlmAdapter implements LlmAdapter {
  readonly provider: SupportedLlmProvider;
  readonly model: string;
  private readonly apiKey: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;

  constructor(config: HttpLlmAdapterConfig) {
    this.provider = config.provider;
    this.apiKey = config.apiKey;
    this.model = config.model;
    this.defaultTimeoutMs = config.defaultTimeoutMs;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.now = config.now ?? (() => Date.now());
  }

  async generateText(options: LlmCallOptions): Promise<string | null> {
    return this.invoke(options, false);
  }

  async generateJson<T>(options: LlmCallOptions, schema: z.ZodType<T>): Promise<T | null> {
    const raw = await this.invoke(options, true);
    if (raw === null) {
      return null;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripJsonCodeFence(raw)) as unknown;
    } catch {
      return null;
    }

    const validated = schema.safeParse(parsedJson);
    return validated.success ? validated.data : null;
  }

  private async invoke(options: LlmCallOptions, jsonMode: boolean): Promise<string | null> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      if (this.provider === 'gemini') {
        return await this.callGemini(options, jsonMode, controller.signal);
      }
      return await this.callGroq(options, jsonMode, controller.signal);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async callGemini(
    options: LlmCallOptions,
    jsonMode: boolean,
    signal: AbortSignal,
  ): Promise<string | null> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const response = await this.fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: options.systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: options.userPrompt }] }],
        generationConfig: {
          temperature: options.temperature ?? 0.5,
          maxOutputTokens: options.maxOutputTokens ?? 120,
          ...(jsonMode ? { responseMimeType: 'application/json' } : {}),
        },
      }),
      signal,
    });

    if (response.status === 429) {
      options.onRateLimit?.(parseRetryAfterMs(response.headers.get('retry-after'), this.now()));
      return null;
    }
    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as GeminiResponseShape;
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
  }

  private async callGroq(
    options: LlmCallOptions,
    jsonMode: boolean,
    signal: AbortSignal,
  ): Promise<string | null> {
    const response = await this.fetchImpl('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        temperature: options.temperature ?? 0.5,
        max_tokens: options.maxOutputTokens ?? 120,
        ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
        messages: [
          { role: 'system', content: options.systemPrompt },
          { role: 'user', content: options.userPrompt },
        ],
      }),
      signal,
    });

    if (response.status === 429) {
      options.onRateLimit?.(parseRetryAfterMs(response.headers.get('retry-after'), this.now()));
      return null;
    }
    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as GroqResponseShape;
    const text = data.choices?.[0]?.message?.content;
    return typeof text === 'string' && text.trim().length > 0 ? text.trim() : null;
  }
}

export function createLlmAdapterFromEnv(env: AppEnv): LlmAdapter | null {
  if (!env.LLM_PROVIDER || !env.LLM_API_KEY || !env.LLM_MODEL) {
    return null;
  }
  if (env.LLM_PROVIDER !== 'gemini' && env.LLM_PROVIDER !== 'groq') {
    throw new Error(
      `Unsupported LLM_PROVIDER "${env.LLM_PROVIDER}" for HttpLlmAdapter (expected "gemini" or "groq")`,
    );
  }
  return new HttpLlmAdapter({
    provider: env.LLM_PROVIDER,
    apiKey: env.LLM_API_KEY,
    model: env.LLM_MODEL,
    defaultTimeoutMs: env.LLM_TIMEOUT_MS,
  });
}

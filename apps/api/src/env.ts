import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

const nodeEnvSchema = z.enum(['development', 'test', 'production']).default('development');
const llmProviderSchema = z.enum(['gemini', 'groq', 'openrouter']);

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().trim().min(1).optional(),
);

const rawEnvSchema = z.object({
  NODE_ENV: nodeEnvSchema,
  INSTANCE_ID: optionalNonEmptyString,
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().trim().min(1).default('0.0.0.0'),
  CORS_ORIGIN: z.string().trim().min(1).default('http://localhost:3000'),
  BODY_LIMIT: z.string().trim().min(1).default('100kb'),
  HEALTH_CHECK_TIMEOUT_MS: z.coerce.number().int().min(100).max(30000).default(2000),
  DATABASE_URL: optionalNonEmptyString,
  DATABASE_URL_UNPOOLED: optionalNonEmptyString,
  REDIS_URL: optionalNonEmptyString,
  JWT_SECRET: optionalNonEmptyString,
  JWT_EXPIRES_IN: z.string().trim().min(1).default('24h'),
  ADMIN_EMAIL: optionalNonEmptyString,
  ADMIN_PASSWORD: optionalNonEmptyString,
  ADMIN_NAME: z.string().trim().min(1).default('Match Admin'),
  ENABLE_SIMULATOR: z
    .enum(['true', 'false'])
    .default('true')
    .transform((value) => value === 'true'),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(200).max(3000).default(2500),
  DEMO_MATCH_ID: z.string().trim().min(1).default('demo'),
  DEMO_OVERS_PER_INNINGS: z.coerce.number().int().min(1).max(20).default(5),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  CHAT_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(10),
  LLM_PROVIDER: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    llmProviderSchema.optional(),
  ),
  LLM_API_KEY: optionalNonEmptyString,
  LLM_MODEL: optionalNonEmptyString,
  LLM_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(10000),
  VAPID_PUBLIC_KEY: optionalNonEmptyString,
  VAPID_PRIVATE_KEY: optionalNonEmptyString,
  VAPID_SUBJECT: optionalNonEmptyString,
});

export interface AppEnv {
  NODE_ENV: 'development' | 'test' | 'production';
  INSTANCE_ID: string;
  PORT: number;
  HOST: string;
  corsOrigins: string[];
  BODY_LIMIT: string;
  HEALTH_CHECK_TIMEOUT_MS: number;
  DATABASE_URL: string | undefined;
  DATABASE_URL_UNPOOLED: string | undefined;
  REDIS_URL: string | undefined;
  JWT_SECRET: string | undefined;
  JWT_EXPIRES_IN: string;
  ADMIN_EMAIL: string | undefined;
  ADMIN_PASSWORD: string | undefined;
  ADMIN_NAME: string;
  ENABLE_SIMULATOR: boolean;
  SIMULATOR_INTERVAL_MS: number;
  DEMO_MATCH_ID: string;
  DEMO_OVERS_PER_INNINGS: number;
  CHAT_RATE_LIMIT_MAX: number;
  CHAT_RATE_LIMIT_WINDOW_SECONDS: number;
  LLM_PROVIDER: 'gemini' | 'groq' | 'openrouter' | undefined;
  LLM_API_KEY: string | undefined;
  LLM_MODEL: string | undefined;
  LLM_TIMEOUT_MS: number;
  VAPID_PUBLIC_KEY: string | undefined;
  VAPID_PRIVATE_KEY: string | undefined;
  VAPID_SUBJECT: string | undefined;
}

/**
 * Loads `.env.local` then `.env` from cwd or workspace root without overriding
 * existing process env vars (so `.env.local` wins over `.env`, and shell env wins over both).
 */
export function loadDotEnv(): void {
  const dirs = [process.cwd(), path.resolve(process.cwd(), '../..')];
  const fileNames = ['.env.local', '.env'];
  for (const dir of dirs) {
    for (const fileName of fileNames) {
      const envPath = path.resolve(dir, fileName);
      if (fs.existsSync(envPath)) {
        dotenv.config({ path: envPath, override: false });
      }
    }
  }
}

export function parseCorsOrigins(raw: string): string[] {
  const origins = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (origins.length === 0) {
    throw new Error('CORS_ORIGIN must include at least one valid origin');
  }
  return origins;
}

/**
 * Parses and validates environment variables.
 * Fails fast in production when any required secret or connection variable is missing.
 */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): AppEnv {
  const parsed = rawEnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }

  const data = parsed.data;
  const corsOrigins = parseCorsOrigins(data.CORS_ORIGIN);

  if (data.NODE_ENV === 'production') {
    const missing: string[] = [];
    if (!data.DATABASE_URL) missing.push('DATABASE_URL');
    if (!data.REDIS_URL) missing.push('REDIS_URL');
    if (!data.JWT_SECRET) missing.push('JWT_SECRET');
    if (!data.ADMIN_EMAIL) missing.push('ADMIN_EMAIL');
    if (!data.ADMIN_PASSWORD) missing.push('ADMIN_PASSWORD');
    if (!data.LLM_PROVIDER) missing.push('LLM_PROVIDER');
    if (!data.LLM_API_KEY) missing.push('LLM_API_KEY');
    if (!data.LLM_MODEL) missing.push('LLM_MODEL');
    if (missing.length > 0) {
      throw new Error(`Missing required production environment variables: ${missing.join(', ')}`);
    }
    if (data.JWT_SECRET && data.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be at least 32 characters in production');
    }
    if (data.ADMIN_PASSWORD && data.ADMIN_PASSWORD.length < 12) {
      throw new Error('ADMIN_PASSWORD must be at least 12 characters in production');
    }
    if (corsOrigins.includes('*')) {
      throw new Error('CORS_ORIGIN must not contain "*" in production');
    }
  }

  if (Boolean(data.VAPID_PUBLIC_KEY) !== Boolean(data.VAPID_PRIVATE_KEY)) {
    throw new Error('Both VAPID_PUBLIC_KEY and VAPID_PRIVATE_KEY must be set together');
  }

  return {
    NODE_ENV: data.NODE_ENV,
    INSTANCE_ID: data.INSTANCE_ID ?? `${os.hostname()}-${String(process.pid)}`,
    PORT: data.PORT,
    HOST: data.HOST,
    corsOrigins,
    BODY_LIMIT: data.BODY_LIMIT,
    HEALTH_CHECK_TIMEOUT_MS: data.HEALTH_CHECK_TIMEOUT_MS,
    DATABASE_URL: data.DATABASE_URL,
    DATABASE_URL_UNPOOLED: data.DATABASE_URL_UNPOOLED,
    REDIS_URL: data.REDIS_URL,
    JWT_SECRET: data.JWT_SECRET,
    JWT_EXPIRES_IN: data.JWT_EXPIRES_IN,
    ADMIN_EMAIL: data.ADMIN_EMAIL,
    ADMIN_PASSWORD: data.ADMIN_PASSWORD,
    ADMIN_NAME: data.ADMIN_NAME,
    ENABLE_SIMULATOR: data.ENABLE_SIMULATOR,
    SIMULATOR_INTERVAL_MS: data.SIMULATOR_INTERVAL_MS,
    DEMO_MATCH_ID: data.DEMO_MATCH_ID,
    DEMO_OVERS_PER_INNINGS: data.DEMO_OVERS_PER_INNINGS,
    CHAT_RATE_LIMIT_MAX: data.CHAT_RATE_LIMIT_MAX,
    CHAT_RATE_LIMIT_WINDOW_SECONDS: data.CHAT_RATE_LIMIT_WINDOW_SECONDS,
    LLM_PROVIDER: data.LLM_PROVIDER,
    LLM_API_KEY: data.LLM_API_KEY,
    LLM_MODEL: data.LLM_MODEL,
    LLM_TIMEOUT_MS: data.LLM_TIMEOUT_MS,
    VAPID_PUBLIC_KEY: data.VAPID_PUBLIC_KEY,
    VAPID_PRIVATE_KEY: data.VAPID_PRIVATE_KEY,
    VAPID_SUBJECT: data.VAPID_SUBJECT,
  };
}

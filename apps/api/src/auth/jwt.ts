import crypto from 'node:crypto';
import { z } from 'zod';
import { roleSchema, type Role } from '@krikbuzz/shared';

const jwtHeaderSchema = z.object({
  alg: z.literal('HS256'),
  typ: z.literal('JWT'),
});

const jwtPayloadSchema = z.object({
  sub: z.string().uuid(),
  email: z.string().email(),
  role: roleSchema,
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
});

export type JwtClaims = z.infer<typeof jwtPayloadSchema>;

export interface SignTokenInput {
  userId: string;
  email: string;
  role: Role;
  secret: string;
  expiresIn: string;
  nowSeconds?: number;
}

const DURATION_MULTIPLIERS: Record<string, number> = {
  s: 1,
  m: 60,
  h: 60 * 60,
  d: 60 * 60 * 24,
};

/** Parses durations such as "24h", "7d", "3600s", or bare seconds into seconds. */
export function parseExpiresInSeconds(expiresIn: string): number {
  const trimmed = expiresIn.trim();
  const match = /^(\d+)([smhd])?$/.exec(trimmed);
  if (!match) {
    throw new Error(`Invalid JWT_EXPIRES_IN duration: "${expiresIn}"`);
  }
  const rawAmount = match[1];
  const unit = match[2] ?? 's';
  const multiplier = DURATION_MULTIPLIERS[unit];
  if (!rawAmount || multiplier === undefined) {
    throw new Error(`Invalid JWT_EXPIRES_IN duration: "${expiresIn}"`);
  }
  const seconds = Number(rawAmount) * multiplier;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) {
    throw new Error(`JWT_EXPIRES_IN must be a positive duration: "${expiresIn}"`);
  }
  return seconds;
}

function encodeBase64Url(input: string | Buffer): string {
  return Buffer.from(input).toString('base64url');
}

function decodeBase64UrlJson(segment: string): unknown {
  const decoded = Buffer.from(segment, 'base64url').toString('utf8');
  return JSON.parse(decoded) as unknown;
}

function signHmacSha256(signingInput: string, secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update(signingInput).digest();
}

export function signJwt(input: SignTokenInput): string {
  const iat = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const exp = iat + parseExpiresInSeconds(input.expiresIn);

  const headerSegment = encodeBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadSegment = encodeBase64Url(
    JSON.stringify({
      sub: input.userId,
      email: input.email,
      role: input.role,
      iat,
      exp,
    }),
  );

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signatureSegment = signHmacSha256(signingInput, input.secret).toString('base64url');
  return `${signingInput}.${signatureSegment}`;
}

export function verifyJwt(
  token: string,
  secret: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): JwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) {
    return null;
  }

  const [headerSegment, payloadSegment, signatureSegment] = parts;
  if (!headerSegment || !payloadSegment || !signatureSegment) {
    return null;
  }

  let rawHeader: unknown;
  let rawPayload: unknown;
  try {
    rawHeader = decodeBase64UrlJson(headerSegment);
    rawPayload = decodeBase64UrlJson(payloadSegment);
  } catch {
    return null;
  }

  const headerResult = jwtHeaderSchema.safeParse(rawHeader);
  if (!headerResult.success) {
    return null;
  }

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const expectedSignature = signHmacSha256(signingInput, secret);
  if (!/^[A-Za-z0-9_-]+$/.test(signatureSegment)) {
    return null;
  }
  const actualSignature = Buffer.from(signatureSegment, 'base64url');

  if (actualSignature.length !== expectedSignature.length) {
    return null;
  }
  if (!crypto.timingSafeEqual(actualSignature, expectedSignature)) {
    return null;
  }

  const payloadResult = jwtPayloadSchema.safeParse(rawPayload);
  if (!payloadResult.success) {
    return null;
  }

  if (payloadResult.data.exp <= nowSeconds) {
    return null;
  }

  return payloadResult.data;
}

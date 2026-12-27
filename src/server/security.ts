import type { Context, Next } from 'hono';
import { timingSafeEqual } from 'node:crypto';

const RATE_LIMIT_MAX_REQUESTS = 10;
const RATE_LIMIT_WINDOW_MS = 60_000;
const MIN_ACCESS_TOKEN_LENGTH = 16;

type RateBucket = {
  count: number;
  resetAt: number;
};

const buckets = new Map<string, RateBucket>();

export function geminiRoutesEnabled(): boolean {
  return process.env.ENABLE_GEMINI_ROUTES === 'true';
}

export function plainError(c: Context, status: number, error: string) {
  return c.json({ error }, status);
}

export function getGeminiApiKey(): string | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  return apiKey ? apiKey : null;
}

function tokensMatch(provided: string, expected: string): boolean {
  const providedBytes = new TextEncoder().encode(provided);
  const expectedBytes = new TextEncoder().encode(expected);
  return providedBytes.length === expectedBytes.length && timingSafeEqual(providedBytes, expectedBytes);
}

function clientKey(c: Context): string {
  const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
  return env?.incoming?.socket?.remoteAddress || 'unknown-client';
}

function takeRateLimit(key: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    if (buckets.size > 1000) {
      for (const [bucketKey, bucket] of buckets) {
        if (bucket.resetAt <= now) {
          buckets.delete(bucketKey);
        }
      }
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  existing.count += 1;
  if (existing.count > RATE_LIMIT_MAX_REQUESTS) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
    };
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export async function geminiGuard(c: Context, next: Next) {
  if (!geminiRoutesEnabled()) {
    return plainError(c, 403, 'Gemini routes are disabled by default because this app has no real sign-in.');
  }

  const configuredToken = process.env.GEMINI_ACCESS_TOKEN?.trim();
  if (!configuredToken || configuredToken.length < MIN_ACCESS_TOKEN_LENGTH) {
    return plainError(
      c,
      503,
      'Gemini routes are not configured: GEMINI_ACCESS_TOKEN must be set to a private value of at least 16 characters.'
    );
  }

  const authHeader = c.req.header('Authorization') || '';
  const match = /^Bearer (.+)$/i.exec(authHeader.trim());
  if (!match || !tokensMatch(match[1], configuredToken)) {
    return plainError(c, 401, 'Unauthorized caller.');
  }

  const limit = takeRateLimit(clientKey(c));
  if (!limit.allowed) {
    c.header('Retry-After', String(limit.retryAfterSeconds));
    return plainError(c, 429, 'Too many requests. Please wait before trying again.');
  }

  await next();
}

export class PayloadTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

export async function readLimitedJson(c: Context, maxBytes: number): Promise<unknown> {
  const declaredLength = Number(c.req.header('Content-Length') || '0');
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }

  const body = c.req.raw.body;
  const decoder = new TextDecoder();
  let text = '';

  if (body) {
    const reader = body.getReader();
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new PayloadTooLargeError(maxBytes);
        }
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally {
      reader.releaseLock();
    }
  }

  try {
    return JSON.parse(text);
  } catch {
    throw new SyntaxError('Invalid JSON body');
  }
}

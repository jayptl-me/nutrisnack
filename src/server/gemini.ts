export class GeminiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiTimeoutError';
  }
}

export class GeminiResponseTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Gemini response exceeds ${maxBytes} bytes`);
    this.name = 'GeminiResponseTooLargeError';
  }
}

const DEFAULT_GEMINI_TIMEOUT_MS = 20_000;
const MAX_GEMINI_TIMEOUT_MS = 120_000;
export const MAX_GEMINI_RESPONSE_BYTES = 1024 * 1024;

export interface GeminiResponse {
  ok: boolean;
  status: number;
  text: string;
}

export function geminiTimeoutMs(): number {
  const raw = Number(process.env.GEMINI_REQUEST_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.floor(raw), MAX_GEMINI_TIMEOUT_MS);
  }
  return DEFAULT_GEMINI_TIMEOUT_MS;
}

export function geminiModelUrl(model: string, apiKey: string): string {
  const baseUrl = (process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/models').replace(/\/$/, '');
  return `${baseUrl}/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;
}

async function readLimitedResponseText(
  response: Response,
  maxBytes: number,
  controller: AbortController
): Promise<string> {
  const body = response.body;
  if (!body) {
    const text = await response.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      throw new GeminiResponseTooLargeError(maxBytes);
    }
    return text;
  }

  const reader = body.getReader();
  const decoder = new TextDecoder();
  let totalBytes = 0;
  let text = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        controller.abort();
        await reader.cancel().catch(() => {});
        throw new GeminiResponseTooLargeError(maxBytes);
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch (error) {
    if (error instanceof GeminiResponseTooLargeError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new GeminiTimeoutError('Gemini request timed out');
    }
    throw error;
  } finally {
    reader.releaseLock();
  }
}

export async function fetchGemini(
  url: string,
  init: RequestInit,
  maxBytes: number = MAX_GEMINI_RESPONSE_BYTES
): Promise<GeminiResponse> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), geminiTimeoutMs());

  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const text = await readLimitedResponseText(response, maxBytes, controller);
    return { ok: response.ok, status: response.status, text };
  } catch (error) {
    if (error instanceof GeminiResponseTooLargeError) {
      throw error;
    }
    if (controller.signal.aborted) {
      throw new GeminiTimeoutError('Gemini request timed out');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

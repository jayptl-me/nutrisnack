export class GeminiTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiTimeoutError';
  }
}

const DEFAULT_GEMINI_TIMEOUT_MS = 20_000;
const MAX_GEMINI_TIMEOUT_MS = 120_000;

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

export async function fetchGemini(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), geminiTimeoutMs());

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new GeminiTimeoutError('Gemini request timed out');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { fetchGemini, GeminiResponseTooLargeError, GeminiTimeoutError, geminiModelUrl } from '../gemini';
import {
  geminiGuard,
  getGeminiApiKey,
  PayloadTooLargeError,
  plainError,
  readLimitedJson,
} from '../security';

interface CalorieResult {
  foodName: string;
  calories: number;
  nutrients: {
    protein: number;
    carbs: number;
    fat: number;
  };
  portionSize: string;
}

const MAX_CALORIE_BODY_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BASE64_CHARS = 1_500_000;
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const calorieRoutes = new Hono()
  .use(cors());

calorieRoutes.post('/analyze', geminiGuard, async (c) => {
  try {
    let body: unknown;
    try {
      body = await readLimitedJson(c, MAX_CALORIE_BODY_BYTES);
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return plainError(c, 413, 'Request body is too large.');
      }
      return plainError(c, 400, 'Invalid JSON body.');
    }

    const { base64Image, mimeType } = (body ?? {}) as {
      base64Image?: unknown;
      mimeType?: unknown;
    };

    if (typeof base64Image !== 'string' || typeof mimeType !== 'string' || !base64Image || !mimeType) {
      return plainError(c, 400, 'Missing required fields: base64Image or mimeType');
    }

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return plainError(c, 400, 'Unsupported image type. Use JPEG, PNG, or WebP.');
    }

    if (base64Image.length > MAX_IMAGE_BASE64_CHARS) {
      return plainError(c, 413, 'Image is too large.');
    }

    const apiKey = getGeminiApiKey();
    if (!apiKey) {
      return plainError(c, 503, 'Gemini API key is not configured.');
    }

    const payload = {
      contents: [{
        parts: [
          {
            text: "Analyze this food image and provide nutritional information. Return ONLY a valid JSON object with this exact structure (no markdown, no explanations): { \"foodName\": \"name of the food\", \"calories\": number, \"nutrients\": { \"protein\": number in grams, \"carbs\": number in grams, \"fat\": number in grams }, \"portionSize\": \"estimated portion size\" }"
          },
          {
            inline_data: {
              mime_type: mimeType,
              data: base64Image
            }
          }
        ]
      }]
    };

    const response = await fetchGemini(
      geminiModelUrl('gemini-2.0-flash', apiKey),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      }
    );

    if (!response.ok) {
      console.error('Gemini API error status:', response.status);
      return plainError(c, 502, 'Gemini service request failed.');
    }

    let data: { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    try {
      data = JSON.parse(response.text) as typeof data;
    } catch {
      console.error('Error parsing Gemini response');
      return plainError(c, 502, 'Failed to parse Gemini response.');
    }
    const textResponse = data.candidates?.[0]?.content?.parts?.[0]?.text;

    if (!textResponse) {
      return plainError(c, 502, 'Invalid response from Gemini service.');
    }

    try {
      const calorieResult: CalorieResult = JSON.parse(textResponse);
      return c.json(calorieResult);
    } catch {
      console.error('Error parsing Gemini response');
      return plainError(c, 502, 'Failed to parse Gemini response.');
    }
  } catch (error) {
    if (error instanceof GeminiTimeoutError) {
      return plainError(c, 503, 'Gemini request timed out.');
    }
    if (error instanceof GeminiResponseTooLargeError) {
      return plainError(c, 502, 'Gemini response is too large.');
    }
    console.error('Server error:', error instanceof Error ? error.message : 'Unknown error');
    return plainError(c, 500, 'Server error processing request.');
  }
});

import { Hono } from 'hono';
import { z } from 'zod';
import { fetchGemini, GeminiResponseTooLargeError, GeminiTimeoutError, geminiModelUrl } from '../gemini';
import {
  geminiGuard,
  getGeminiApiKey,
  PayloadTooLargeError,
  plainError,
  readLimitedJson,
} from '../security';

const MAX_CHAT_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_MESSAGES = 20;

const messageSchema = z.object({
  role: z.enum(['user', 'model']),
  parts: z.array(z.object({ text: z.string().max(MAX_MESSAGE_CHARS) })).min(1).max(4),
});

const chatRequestSchema = z.object({
  history: z.array(messageSchema).max(MAX_HISTORY_MESSAGES),
  message: z.string().min(1).max(MAX_MESSAGE_CHARS),
});

export const chatRoutes = new Hono();

chatRoutes.post('/', geminiGuard, async (c) => {
  let rawBody: unknown;
  try {
    rawBody = await readLimitedJson(c, MAX_CHAT_BODY_BYTES);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      return plainError(c, 413, 'Request body is too large.');
    }
    return plainError(c, 400, 'Invalid JSON body.');
  }

  const parsed = chatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return plainError(c, 400, 'Invalid chat request. Keep messages and history small.');
  }

  const { history, message } = parsed.data;
  const geminiApiKey = getGeminiApiKey();
  if (!geminiApiKey) {
    return plainError(c, 503, 'Gemini API key is not configured.');
  }

  const contents = [
    ...history,
    { role: 'user', parts: [{ text: message }] },
  ];

  const payload = {
    contents: contents,
    system_instruction: {
      parts: [{
        text: "You are a professional dietician and nutrition expert. Provide accurate, evidence-based advice about nutrition, diet plans, healthy eating habits, and food choices. Format your responses with clear structure: use **bold** for section titles, use numbered points, and use * for bullet points. Be helpful, concise, and personable while maintaining a professional tone. When uncertain, acknowledge limitations and avoid making definitive medical claims. Focus on general nutritional advice rather than specific medical recommendations."
      }]
    },
    generation_config: {
      temperature: 0.3,
      top_p: 0.8,
      top_k: 40,
      max_output_tokens: 1024,
    },
  };

  try {
    const response = await fetchGemini(
      geminiModelUrl('gemini-1.5-flash-latest', geminiApiKey),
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
      console.error('Error calling Gemini API: invalid JSON response');
      return plainError(c, 502, 'Invalid response from Gemini service.');
    }
    const responseText = data.candidates?.[0]?.content?.parts?.[0]?.text || "I'm sorry, I couldn't process your request. Please try again.";

    return c.json({ response: responseText });
  } catch (error) {
    if (error instanceof GeminiTimeoutError) {
      return plainError(c, 503, 'Gemini request timed out.');
    }
    if (error instanceof GeminiResponseTooLargeError) {
      return plainError(c, 502, 'Gemini response is too large.');
    }
    console.error('Error calling Gemini API:', error instanceof Error ? error.message : 'Unknown error');
    return plainError(c, 500, 'Failed to communicate with AI service.');
  }
});

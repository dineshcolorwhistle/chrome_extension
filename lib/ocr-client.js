/**
 * Verbatim Canvas Slide OCR fallback using OpenAI Vision (gpt-4o-mini).
 * Invoked only when DOM/ARIA extraction on a Google Slide finds no text
 * and the user has opted into the visual slide fallback in Settings.
 */
import { mapOpenAiError } from './openai-http.js';

const MAX_OCR_CACHE_ENTRIES = 30;
const ocrCache = new Map();

const VERBATIM_OCR_PROMPT = [
  'Transcribe ONLY the text visibly displayed inside this slide image, exactly as written, in natural reading order.',
  'Strict rules:',
  '- Output plain text lines only.',
  '- Do NOT add introductions, explanations, summaries, commentary, or slide numbers.',
  '- Do NOT describe charts, icons, photos, shapes, or layout.',
  '- Ignore any surrounding editor chrome if visible.',
  '- If no readable text appears in the slide, return an empty response.',
].join('\n');

function setCachedOcr(key, text) {
  if (!key) return;
  if (ocrCache.has(key)) ocrCache.delete(key);
  ocrCache.set(key, text);
  if (ocrCache.size > MAX_OCR_CACHE_ENTRIES) {
    const oldestKey = ocrCache.keys().next().value;
    ocrCache.delete(oldestKey);
  }
}

export function clearOcrCache() {
  ocrCache.clear();
}

/**
 * Crop a captured visible-tab JPEG to the active Google Slide stage bounding box
 * and downscale wide captures before sending to OpenAI Vision.
 */
export function cropDataUrlToStage(dataUrl, stageRect, maxWidth = 1280) {
  return new Promise((resolve) => {
    if (!dataUrl) {
      resolve(null);
      return;
    }

    const img = new Image();
    img.onload = () => {
      try {
        let sx = 0;
        let sy = 0;
        let sw = img.naturalWidth;
        let sh = img.naturalHeight;

        if (stageRect && stageRect.viewportWidth > 0 && stageRect.viewportHeight > 0) {
          const scaleX = img.naturalWidth / stageRect.viewportWidth;
          const scaleY = img.naturalHeight / stageRect.viewportHeight;
          const cx = Math.max(0, Math.round(stageRect.x * scaleX));
          const cy = Math.max(0, Math.round(stageRect.y * scaleY));
          const cw = Math.min(img.naturalWidth - cx, Math.round(stageRect.width * scaleX));
          const ch = Math.min(img.naturalHeight - cy, Math.round(stageRect.height * scaleY));
          if (cw >= 120 && ch >= 90) {
            sx = cx;
            sy = cy;
            sw = cw;
            sh = ch;
          }
        }

        const outScale = sw > maxWidth ? maxWidth / sw : 1;
        const dw = Math.max(1, Math.round(sw * outScale));
        const dh = Math.max(1, Math.round(sh * outScale));

        const canvas = document.createElement('canvas');
        canvas.width = dw;
        canvas.height = dh;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

export async function extractSlideTextWithOcr({ imageDataUrl, apiKey, cacheKey, signal }) {
  if (cacheKey && ocrCache.has(cacheKey)) {
    return ocrCache.get(cacheKey);
  }

  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('Add your OpenAI API key in Settings to read image/canvas slides.');
  }
  if (!imageDataUrl) {
    throw new Error('Could not capture slide image for visual text extraction.');
  }

  let res;
  try {
    res = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        temperature: 0,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: VERBATIM_OCR_PROMPT },
              {
                type: 'image_url',
                image_url: { url: imageDataUrl, detail: 'high' },
              },
            ],
          },
        ],
      }),
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Network error contacting OpenAI. Check your internet connection.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(mapOpenAiError(res.status, errText));
  }

  const data = await res.json();
  const raw = String(data?.choices?.[0]?.message?.content || '').trim();
  const text = raw === '""' || raw === "''" ? '' : raw;

  if (cacheKey) {
    setCachedOcr(cacheKey, text);
  }
  return text;
}

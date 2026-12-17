/**
 * Verbatim Canvas Slide OCR fallback routed through SlideVoice Backend.
 * Invoked only when DOM/ARIA extraction on a Google Slide finds no text
 * and the user has opted into the visual slide fallback in Settings.
 */
import { requestNarrateScript } from './backend-client.js';

const MAX_OCR_CACHE_ENTRIES = 30;
const ocrCache = new Map();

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
 * and downscale wide captures before sending to SlideVoice Backend Vision OCR.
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

export async function extractSlideTextWithOcr({
  imageDataUrl,
  backendUrl,
  authToken = '',
  slideMeta = {},
  cacheKey,
  signal,
}) {
  if (cacheKey && ocrCache.has(cacheKey)) {
    return ocrCache.get(cacheKey);
  }

  if (!backendUrl) {
    throw new Error('Configure SlideVoice Backend in Settings to read image/canvas slides.');
  }
  if (!imageDataUrl) {
    throw new Error('Could not capture slide image for visual text extraction.');
  }

  const data = await requestNarrateScript(
    backendUrl,
    authToken,
    {
      pageType: 'google-slides',
      mode: 'verbatim-ocr',
      title: String(slideMeta.title || 'Untitled').slice(0, 500),
      url: String(slideMeta.url || '').slice(0, 2000),
      slideId: slideMeta.slideId || null,
      slideIndex: slideMeta.slideIndex || 1,
      totalSlides: slideMeta.totalSlides || null,
      slideText: '',
      imageDataUrl,
      includeImages: true,
      includeNotes: false,
    },
    signal
  );

  const raw = String(data?.script || '').trim();
  const text = raw === '""' || raw === "''" ? '' : raw;

  if (cacheKey) {
    setCachedOcr(cacheKey, text);
  }
  return text;
}

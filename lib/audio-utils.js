/**
 * Browser-side image cropping, sentence chunking, WAV encoding, and hashing utilities
 */

export function parseDataUrl(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || '');
  if (!match) return null;
  return { mimeType: match[1], base64: match[2] };
}

export function base64ToBlob(base64, mimeType = 'audio/mpeg') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

/**
 * Crop a captured visible-tab JPEG to the active slide stage bounding box (if provided)
 * and downscale wide images to keep Vision payloads fast and low-cost.
 */
export function cropDataUrlToRect(dataUrl, stageRect, maxWidth = 1280) {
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
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/**
 * Split narration text into speakable sentence chunks for responsive streaming/prefetching.
 */
export function splitIntoSpeakableChunks(text, maxChars = 750) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxChars) return [cleaned];

  const sentences = cleaned.match(/[^.!?]+(?:[.!?]+|$)/g) || [cleaned];
  const chunks = [];
  let current = '';

  for (const rawSentence of sentences) {
    const sentence = rawSentence.trim();
    if (!sentence) continue;

    if (sentence.length > maxChars) {
      if (current) {
        chunks.push(current);
        current = '';
      }
      for (let i = 0; i < sentence.length; i += maxChars) {
        chunks.push(sentence.slice(i, i + maxChars).trim());
      }
      continue;
    }

    if ((current ? `${current} ${sentence}` : sentence).length > maxChars) {
      chunks.push(current);
      current = sentence;
    } else {
      current = current ? `${current} ${sentence}` : sentence;
    }
  }

  if (current) chunks.push(current);
  return chunks;
}

/**
 * Convert any browser-decodable audio Blob (WebM/Opus, MP3, M4A, WAV) into a clean
 * 16-bit PCM mono WAV Blob at targetSampleRate (24kHz by default for TTS cloning compatibility).
 */
export async function convertAudioBlobToWav(inputBlob, targetSampleRate = 24000) {
  const arrayBuffer = await inputBlob.arrayBuffer();
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const decodeCtx = new AudioCtx();
  let decoded;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer);
  } finally {
    await decodeCtx.close().catch(() => {});
  }

  const durationSec = decoded.duration || 0;
  const targetLength = Math.max(1, Math.round(durationSec * targetSampleRate));
  const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start(0);
  const rendered = await offlineCtx.startRendering();
  const monoData = rendered.getChannelData(0);

  const wavBuffer = encodeFloat32ToWavArrayBuffer(monoData, targetSampleRate);
  return {
    wavBlob: new Blob([wavBuffer], { type: 'audio/wav' }),
    durationSec,
    sampleRate: targetSampleRate,
  };
}

/**
 * Pure-JS 16-bit PCM WAV encoder (useful both in browser & unit tests).
 */
export function encodeFloat32ToWavArrayBuffer(samples, sampleRate = 24000) {
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }
  return buffer;
}

export async function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

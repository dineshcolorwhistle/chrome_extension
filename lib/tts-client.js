/**
 * Unified single-voice Text-to-Speech controller.
 * Supports:
 * - 'browser': Chrome's built-in single default voice (chrome.tts) with word-offset tracking
 * - 'openai':  Single fixed OpenAI natural voice ('coral' via gpt-audio-mini) with LRU audio caching
 *              and exact HTMLAudioElement timestamp pause/resume
 */
import { mapOpenAiError } from './openai-http.js';

export const OPENAI_DEFAULT_VOICE = 'coral';
export const OPENAI_AUDIO_MODEL = 'gpt-audio-mini';
const MAX_AUDIO_CACHE_ENTRIES = 50;

let currentToken = 0;
let activeState = null;
const audioCache = new Map();

function setCachedAudio(key, blob) {
  if (audioCache.has(key)) audioCache.delete(key);
  audioCache.set(key, blob);
  if (audioCache.size > MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioCache.keys().next().value;
    audioCache.delete(oldestKey);
  }
}

export function clearTtsAudioCache() {
  audioCache.clear();
}

function base64ToBlob(base64, mimeType = 'audio/mp3') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

function cleanupHtmlAudio(state) {
  if (state?.audio) {
    state.audio.onended = null;
    state.audio.onerror = null;
    state.audio.pause();
    state.audio.src = '';
    state.audio = null;
  }
  if (state?.audioUrl) {
    URL.revokeObjectURL(state.audioUrl);
    state.audioUrl = null;
  }
}

/**
 * Stop any active speech immediately (browser TTS or OpenAI audio) and return
 * the resume offset (character offset for browser TTS, playback seconds for OpenAI audio).
 */
export function stopSpeech() {
  currentToken += 1;
  const prev = activeState;
  activeState = null;

  let resumeOffset = 0;
  if (prev) {
    if (prev.engine === 'openai') {
      resumeOffset = prev.audio ? Number(prev.audio.currentTime || prev.lastResumeOffset || 0) : 0;
      prev.abortController?.abort();
      cleanupHtmlAudio(prev);
    } else {
      resumeOffset = prev.lastResumeOffset || 0;
      try {
        chrome?.tts?.stop?.();
      } catch {
        // Ignore errors when TTS engine is already idle
      }
    }

    if (!prev.settled) {
      prev.settled = true;
      prev.resolve({ status: 'cancelled', charIndex: resumeOffset, resumeOffset });
    }
  } else {
    try {
      chrome?.tts?.stop?.();
    } catch {
      // Ignore
    }
  }

  return resumeOffset;
}

function speakWithBrowser(cleanText, charOffset, token, onWord, onStatusChange) {
  const clampedOffset = Math.max(0, Math.min(charOffset, cleanText.length));
  const rawSlice = clampedOffset > 0 ? cleanText.slice(clampedOffset) : cleanText;
  const leadingSpaces = rawSlice.length - rawSlice.trimStart().length;
  const utteranceText = rawSlice.trimStart();
  const effectiveOffset = clampedOffset + leadingSpaces;

  if (!utteranceText) {
    return Promise.resolve({ status: 'ended', charIndex: cleanText.length, resumeOffset: 0 });
  }

  return new Promise((resolve, reject) => {
    if (!chrome?.tts?.speak) {
      reject(new Error('Browser text-to-speech (chrome.tts) is unavailable.'));
      return;
    }

    const state = {
      engine: 'browser',
      token,
      effectiveOffset,
      lastResumeOffset: effectiveOffset,
      settled: false,
      resolve,
      reject,
    };
    activeState = state;
    onStatusChange?.('Speaking');

    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      if (activeState === state) activeState = null;
      resolve({ status, charIndex: state.lastResumeOffset, resumeOffset: state.lastResumeOffset });
    };

    const fail = (message) => {
      if (state.settled) return;
      state.settled = true;
      if (activeState === state) activeState = null;
      reject(new Error(message || 'Speech playback error.'));
    };

    chrome.tts.speak(
      utteranceText,
      {
        enqueue: false,
        rate: 1.0,
        onEvent(event) {
          if (state.settled || token !== currentToken) {
            finish('cancelled');
            return;
          }

          if (event.type === 'word' && typeof event.charIndex === 'number') {
            state.lastResumeOffset = state.effectiveOffset + event.charIndex;
            onWord?.(state.lastResumeOffset);
            return;
          }

          if (event.type === 'end') {
            finish('ended');
            return;
          }

          if (event.type === 'interrupted' || event.type === 'cancelled') {
            finish('cancelled');
            return;
          }

          if (event.type === 'error') {
            fail(event.errorMessage);
          }
        },
      },
      () => {
        if (chrome.runtime.lastError && !state.settled) {
          fail(chrome.runtime.lastError.message);
        }
      }
    );
  });
}

async function synthesizeWithOpenAi(cleanText, apiKey, signal) {
  const cacheKey = `${OPENAI_DEFAULT_VOICE}|${cleanText}`;
  if (audioCache.has(cacheKey)) {
    return audioCache.get(cacheKey);
  }

  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('OpenAI API key is missing. Add it in Settings or switch to Built-in voice.');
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
        model: OPENAI_AUDIO_MODEL,
        modalities: ['text', 'audio'],
        audio: {
          voice: OPENAI_DEFAULT_VOICE,
          format: 'mp3',
        },
        messages: [
          {
            role: 'system',
            content:
              "You are a verbatim text-to-speech reader. Speak the user's exact text aloud word for word. Do not reply conversationally, do not summarize, and do not add or omit any words.",
          },
          {
            role: 'user',
            content: `Read this text verbatim:\n\n${cleanText}`,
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
  const base64Audio = data?.choices?.[0]?.message?.audio?.data;
  if (!base64Audio) {
    throw new Error('OpenAI audio response did not include audio data.');
  }

  const blob = base64ToBlob(base64Audio, 'audio/mp3');
  setCachedAudio(cacheKey, blob);
  return blob;
}

async function speakWithOpenAi(cleanText, apiKey, startTimeSec, token, onStatusChange) {
  const abortController = new AbortController();
  const state = {
    engine: 'openai',
    token,
    abortController,
    audio: null,
    audioUrl: null,
    lastResumeOffset: Math.max(0, Number(startTimeSec) || 0),
    settled: false,
    resolve: null,
    reject: null,
  };
  activeState = state;

  const cacheHit = audioCache.has(`${OPENAI_DEFAULT_VOICE}|${cleanText}`);
  if (!cacheHit) {
    onStatusChange?.('Synthesizing…');
  }

  let blob;
  try {
    blob = await synthesizeWithOpenAi(cleanText, apiKey, abortController.signal);
  } catch (err) {
    if (err?.name === 'AbortError' || token !== currentToken) {
      if (activeState === state) activeState = null;
      return { status: 'cancelled', charIndex: 0, resumeOffset: 0 };
    }
    if (activeState === state) activeState = null;
    throw err;
  }

  if (token !== currentToken) {
    if (activeState === state) activeState = null;
    return { status: 'cancelled', charIndex: 0, resumeOffset: 0 };
  }

  return new Promise((resolve, reject) => {
    state.resolve = resolve;
    state.reject = reject;

    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      cleanupHtmlAudio(state);
      if (activeState === state) activeState = null;
      resolve({ status, charIndex: 0, resumeOffset: 0 });
    };

    const fail = (message) => {
      if (state.settled) return;
      state.settled = true;
      cleanupHtmlAudio(state);
      if (activeState === state) activeState = null;
      reject(new Error(message || 'Audio playback failed in browser.'));
    };

    const url = URL.createObjectURL(blob);
    state.audioUrl = url;
    const audio = new Audio(url);
    state.audio = audio;

    const targetStart = Math.max(0, Number(startTimeSec) || 0);
    const startPlayback = () => {
      if (state.settled || token !== currentToken) {
        finish('cancelled');
        return;
      }
      if (targetStart > 0) {
        try {
          const maxSeek = Number.isFinite(audio.duration) ? Math.max(0, audio.duration - 0.15) : targetStart;
          audio.currentTime = Math.min(targetStart, maxSeek);
        } catch {
          // Ignore seek errors on short clips
        }
      }
      onStatusChange?.('Speaking');
      audio.play().catch((err) => {
        if (token !== currentToken) {
          finish('cancelled');
          return;
        }
        fail(err?.message || 'Could not play synthesized audio.');
      });
    };

    audio.onended = () => finish('ended');
    audio.onerror = () => fail('Audio playback failed in browser.');

    if (targetStart > 0 && audio.readyState < 1) {
      audio.onloadedmetadata = () => {
        audio.onloadedmetadata = null;
        startPlayback();
      };
    } else {
      startPlayback();
    }
  });
}

/**
 * Speak a single sentence using the configured voice engine ('browser' or 'openai').
 * Resolves with { status: 'ended' | 'cancelled', charIndex, resumeOffset }.
 */
export function speakSentence(
  text,
  {
    engine = 'browser',
    apiKey = '',
    charOffset = 0,
    resumeOffset,
    onWord,
    onStatusChange,
  } = {}
) {
  stopSpeech();

  const token = ++currentToken;
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return Promise.resolve({ status: 'ended', charIndex: 0, resumeOffset: 0 });
  }

  const effectiveResume = resumeOffset !== undefined ? resumeOffset : charOffset;
  if (engine === 'openai' && String(apiKey || '').trim()) {
    return speakWithOpenAi(cleanText, apiKey, effectiveResume, token, onStatusChange);
  }

  return speakWithBrowser(cleanText, Number(effectiveResume) || 0, token, onWord, onStatusChange);
}

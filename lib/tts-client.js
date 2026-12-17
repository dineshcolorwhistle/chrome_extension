/**
 * Unified Text-to-Speech controller (2-Mode Hybrid).
 * Supports:
 * - 'browser': Chrome's built-in voice (chrome.tts) with word-offset tracking
 * - 'backend': SlideVoice Backend (/api/tts/speak -> OpenAI, Kokoro, or Fish Audio cloned voice)
 *              with LRU audio caching, background prefetching, and timestamp pause/resume.
 */
import { requestSpeakAudio } from './backend-client.js';
import { DEFAULT_BACKEND_VOICE, normalizeBackendUrl, normalizePlaybackSpeed } from './storage.js';

const MAX_AUDIO_CACHE_ENTRIES = 60;

let currentToken = 0;
let activeState = null;
const audioCache = new Map();
const inFlightRequests = new Map();

function buildAudioCacheKey(backendUrl, voiceId, speed, cleanText) {
  const base = normalizeBackendUrl(backendUrl);
  const voice = String(voiceId || DEFAULT_BACKEND_VOICE).trim();
  const spd = normalizePlaybackSpeed(speed);
  return `${base}|${voice}|${spd}|${cleanText}`;
}

function setCachedAudio(key, entry) {
  if (audioCache.has(key)) audioCache.delete(key);
  audioCache.set(key, entry);
  if (audioCache.size > MAX_AUDIO_CACHE_ENTRIES) {
    const oldestKey = audioCache.keys().next().value;
    audioCache.delete(oldestKey);
  }
}

export function clearTtsAudioCache() {
  audioCache.clear();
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
 * Stop any active speech immediately (browser TTS or backend audio) and return
 * the resume offset (character offset for browser TTS, playback seconds for backend audio).
 */
export function stopSpeech() {
  currentToken += 1;
  const prev = activeState;
  activeState = null;

  let resumeOffset = 0;
  if (prev) {
    if (prev.engine === 'backend') {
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

function speakWithBrowser(cleanText, charOffset, speed, token, onWord, onStatusChange) {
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
        rate: normalizePlaybackSpeed(speed),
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

function awaitWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

async function synthesizeWithBackend(cleanText, { backendUrl, authToken, voiceId, speed }, signal) {
  const base = normalizeBackendUrl(backendUrl);
  if (!base) {
    throw new Error('SlideVoice Backend URL is missing. Check Settings or switch to Built-in voice.');
  }

  const normalizedVoice = String(voiceId || DEFAULT_BACKEND_VOICE).trim();
  const normalizedSpeed = normalizePlaybackSpeed(speed);
  const cacheKey = buildAudioCacheKey(base, normalizedVoice, normalizedSpeed, cleanText);

  if (audioCache.has(cacheKey)) {
    return audioCache.get(cacheKey);
  }

  if (inFlightRequests.has(cacheKey)) {
    return awaitWithAbort(inFlightRequests.get(cacheKey), signal);
  }

  const pending = requestSpeakAudio(
    base,
    authToken,
    { text: cleanText, voiceId: normalizedVoice, speed: normalizedSpeed },
    undefined
  )
    .then((result) => {
      const entry = { blob: result.blob, speedApplied: Boolean(result.speedApplied) };
      setCachedAudio(cacheKey, entry);
      return entry;
    })
    .finally(() => {
      inFlightRequests.delete(cacheKey);
    });

  inFlightRequests.set(cacheKey, pending);
  return awaitWithAbort(pending, signal);
}

/**
 * Quietly pre-synthesize the upcoming sentence into the cache so clicking Next feels instant.
 */
export function prefetchBackendSentence(
  text,
  { backendUrl = '', authToken = '', voiceId = DEFAULT_BACKEND_VOICE, speed = 1.0 } = {}
) {
  const cleanText = String(text || '').trim();
  const base = normalizeBackendUrl(backendUrl);
  if (!cleanText || !base) return;

  const normalizedVoice = String(voiceId || DEFAULT_BACKEND_VOICE).trim();
  const normalizedSpeed = normalizePlaybackSpeed(speed);
  const cacheKey = buildAudioCacheKey(base, normalizedVoice, normalizedSpeed, cleanText);
  if (audioCache.has(cacheKey) || inFlightRequests.has(cacheKey)) return;

  synthesizeWithBackend(cleanText, { backendUrl: base, authToken, voiceId: normalizedVoice, speed: normalizedSpeed }).catch(
    () => {
      // Prefetch failures are non-fatal; actual click will report any real error
    }
  );
}

async function speakWithBackend(
  cleanText,
  { backendUrl, authToken, voiceId, speed },
  startTimeSec,
  token,
  onStatusChange
) {
  const abortController = new AbortController();
  const state = {
    engine: 'backend',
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

  const cacheKey = buildAudioCacheKey(backendUrl, voiceId, speed, cleanText);
  if (!audioCache.has(cacheKey)) {
    onStatusChange?.('Synthesizing…');
  }

  let entry;
  try {
    entry = await synthesizeWithBackend(
      cleanText,
      { backendUrl, authToken, voiceId, speed },
      abortController.signal
    );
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

    const url = URL.createObjectURL(entry.blob);
    state.audioUrl = url;
    const audio = new Audio(url);
    audio.playbackRate = entry.speedApplied ? 1.0 : normalizePlaybackSpeed(speed);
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
 * Speak a single sentence using the configured voice engine ('browser' or 'backend').
 * Resolves with { status: 'ended' | 'cancelled', charIndex, resumeOffset }.
 */
export function speakSentence(
  text,
  {
    engine = 'browser',
    backendUrl = '',
    authToken = '',
    voiceId = DEFAULT_BACKEND_VOICE,
    speed = 1.0,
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
  if (engine === 'backend' && normalizeBackendUrl(backendUrl)) {
    return speakWithBackend(
      cleanText,
      { backendUrl, authToken, voiceId, speed },
      effectiveResume,
      token,
      onStatusChange
    );
  }

  return speakWithBrowser(cleanText, Number(effectiveResume) || 0, speed, token, onWord, onStatusChange);
}

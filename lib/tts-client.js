/**
 * Single-voice Chrome Text-to-Speech controller (chrome.tts)
 * Uses Chrome's built-in default voice with token-isolated callbacks
 * and word-offset tracking for instant, deterministic Pause/Resume/Stop.
 */

let currentToken = 0;
let activeState = null;

/**
 * Stop any active speech immediately and return the last spoken character offset.
 */
export function stopSpeech() {
  currentToken += 1;
  const prev = activeState;
  activeState = null;

  try {
    chrome?.tts?.stop?.();
  } catch {
    // Ignore errors when TTS engine is already idle
  }

  if (prev && !prev.settled) {
    prev.settled = true;
    prev.resolve({ status: 'cancelled', charIndex: prev.lastCharIndex });
  }

  return prev ? prev.lastCharIndex : 0;
}

/**
 * Speak a single sentence (or resume from charOffset) using Chrome's single default voice.
 * Resolves with { status: 'ended' | 'cancelled', charIndex }.
 */
export function speakSentence(text, { charOffset = 0, onWord } = {}) {
  stopSpeech();

  const token = ++currentToken;
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return Promise.resolve({ status: 'ended', charIndex: 0 });
  }

  const clampedOffset = Math.max(0, Math.min(charOffset, cleanText.length));
  const rawSlice = clampedOffset > 0 ? cleanText.slice(clampedOffset) : cleanText;
  const leadingSpaces = rawSlice.length - rawSlice.trimStart().length;
  const utteranceText = rawSlice.trimStart();
  const effectiveOffset = clampedOffset + leadingSpaces;

  if (!utteranceText) {
    return Promise.resolve({ status: 'ended', charIndex: cleanText.length });
  }

  return new Promise((resolve, reject) => {
    if (!chrome?.tts?.speak) {
      reject(new Error('Browser text-to-speech (chrome.tts) is unavailable.'));
      return;
    }

    const state = {
      token,
      effectiveOffset,
      lastCharIndex: effectiveOffset,
      settled: false,
      resolve,
      reject,
    };
    activeState = state;

    const finish = (status) => {
      if (state.settled) return;
      state.settled = true;
      if (activeState === state) {
        activeState = null;
      }
      resolve({ status, charIndex: state.lastCharIndex });
    };

    const fail = (message) => {
      if (state.settled) return;
      state.settled = true;
      if (activeState === state) {
        activeState = null;
      }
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
            state.lastCharIndex = state.effectiveOffset + event.charIndex;
            onWord?.(state.lastCharIndex);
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

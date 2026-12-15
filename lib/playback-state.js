/**
 * Pure playback state machine for sentence-by-sentence TTS navigation.
 * Kept DOM-free so state transitions and position preservation are unit-testable.
 */

export function createPlaybackState(sentences = []) {
  return {
    sentences: Array.isArray(sentences) ? [...sentences] : [],
    currentIndex: 0,
    pausedCharIndex: 0,
    status: 'idle', // 'idle' | 'playing' | 'paused' | 'stopped' | 'completed'
  };
}

export function getControlAvailability(state) {
  const count = state.sentences.length;
  const hasContent = count > 0;
  const { status, currentIndex } = state;

  return {
    play: hasContent && (status === 'idle' || status === 'stopped' || status === 'completed'),
    pause: hasContent && status === 'playing',
    resume: hasContent && status === 'paused',
    stop: hasContent && (status === 'playing' || status === 'paused'),
    prev: hasContent && currentIndex > 0,
    next: hasContent && currentIndex < count - 1,
  };
}

export function beginPlay(state) {
  if (state.sentences.length === 0) return state;
  const nextIndex = state.status === 'completed' ? 0 : state.currentIndex;
  return {
    ...state,
    currentIndex: nextIndex,
    pausedCharIndex: 0,
    status: 'playing',
  };
}

export function pauseAt(state, charIndex = 0) {
  if (state.status !== 'playing') return state;
  return {
    ...state,
    pausedCharIndex: Math.max(0, Number(charIndex) || 0),
    status: 'paused',
  };
}

export function resumePlay(state) {
  if (state.status !== 'paused' || state.sentences.length === 0) return state;
  return {
    ...state,
    status: 'playing',
  };
}

export function stopAtCurrentPosition(state) {
  if (state.sentences.length === 0) return state;
  return {
    ...state,
    pausedCharIndex: 0,
    status: 'stopped',
  };
}

export function completeCurrentSentence(state) {
  if (state.sentences.length === 0) return state;
  const isLast = state.currentIndex >= state.sentences.length - 1;
  return {
    ...state,
    pausedCharIndex: 0,
    status: isLast ? 'completed' : 'stopped',
  };
}

export function stepPrevious(state) {
  if (state.sentences.length === 0 || state.currentIndex <= 0) return state;
  return {
    ...state,
    currentIndex: state.currentIndex - 1,
    pausedCharIndex: 0,
    status: 'playing',
  };
}

export function stepNext(state) {
  if (state.sentences.length === 0 || state.currentIndex >= state.sentences.length - 1) {
    return state;
  }
  return {
    ...state,
    currentIndex: state.currentIndex + 1,
    pausedCharIndex: 0,
    status: 'playing',
  };
}

export function jumpToSentence(state, index) {
  if (index < 0 || index >= state.sentences.length) return state;
  return {
    ...state,
    currentIndex: index,
    pausedCharIndex: 0,
    status: 'playing',
  };
}

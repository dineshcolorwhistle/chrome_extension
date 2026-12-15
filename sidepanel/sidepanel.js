/**
 * SlideVoice Side Panel Controller
 * Orchestrates verbatim extraction of the active Google Slide or webpage,
 * sentence-by-sentence navigation, and position-preserving Play/Pause/Resume/Stop controls.
 */
import {
  beginPlay,
  completeCurrentSentence,
  createPlaybackState,
  getControlAvailability,
  jumpToSentence,
  pauseAt,
  resumePlay,
  stepNext,
  stepPrevious,
  stopAtCurrentPosition,
} from '../lib/playback-state.js';
import { splitIntoSentences } from '../lib/sentence-utils.js';
import { speakSentence, stopSpeech } from '../lib/tts-client.js';

const el = {
  refreshTabBtn: document.getElementById('refreshTabBtn'),
  modePill: document.getElementById('modePill'),
  contextCounter: document.getElementById('contextCounter'),
  pageTitle: document.getElementById('pageTitle'),

  permissionNotice: document.getElementById('permissionNotice'),
  permissionNoticeText: document.getElementById('permissionNoticeText'),
  grantPermissionBtn: document.getElementById('grantPermissionBtn'),

  errorBanner: document.getElementById('errorBanner'),
  errorText: document.getElementById('errorText'),
  dismissErrorBtn: document.getElementById('dismissErrorBtn'),

  statusBadge: document.getElementById('statusBadge'),
  sentenceProgress: document.getElementById('sentenceProgress'),
  playBtn: document.getElementById('playBtn'),
  pauseBtn: document.getElementById('pauseBtn'),
  resumeBtn: document.getElementById('resumeBtn'),
  stopBtn: document.getElementById('stopBtn'),
  prevBtn: document.getElementById('prevBtn'),
  nextBtn: document.getElementById('nextBtn'),

  contentHeading: document.getElementById('contentHeading'),
  sentenceList: document.getElementById('sentenceList'),
};

let activeTab = null;
let pageContent = null;
let pendingOriginPattern = null;
let activeContentSignature = '';

let playbackState = createPlaybackState([]);
let playbackToken = 0;
let lastWordCharIndex = 0;

function showError(message) {
  el.errorText.textContent = message;
  el.errorBanner.classList.remove('hidden');
}

function clearError() {
  el.errorBanner.classList.add('hidden');
  el.errorText.textContent = '';
}

async function sendBgMessage(payload) {
  const res = await chrome.runtime.sendMessage(payload);
  return res || { ok: false, error: 'No response from background service worker.' };
}

async function extractViaScriptingFallback(tabId) {
  await chrome.scripting.executeScript({
    target: { tabId },
    files: ['content/page-bridge.js'],
  });
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: () =>
      typeof window.__SLIDEVOICE_EXTRACT_CONTENT__ === 'function'
        ? window.__SLIDEVOICE_EXTRACT_CONTENT__()
        : null,
  });
  const payload = results?.[0]?.result;
  if (!payload?.ok) {
    throw new Error(payload?.error || 'Could not extract content after upgrading page script.');
  }
  return payload.content;
}

async function fetchTabContent(tabId) {
  const ensure = await sendBgMessage({ type: 'ENSURE_CONTENT_SCRIPT', tabId });
  if (!ensure?.ok) {
    if (ensure?.needsPermission && ensure.originPattern) {
      pendingOriginPattern = ensure.originPattern;
      el.permissionNoticeText.textContent = `Allow SlideVoice to read text on ${ensure.originPattern}.`;
      el.permissionNotice.classList.remove('hidden');
    }
    throw new Error(ensure?.error || 'Could not connect to active tab.');
  }

  if (ensure.legacyBridgePresent) {
    return extractViaScriptingFallback(tabId);
  }

  const res = await chrome.tabs.sendMessage(tabId, { type: 'EXTRACT_PAGE_CONTENT' });
  if (!res?.ok) {
    if (String(res?.error || '').includes('Unknown bridge command')) {
      return extractViaScriptingFallback(tabId);
    }
    throw new Error(res?.error || 'Could not read content from active tab.');
  }
  return res.content;
}

function buildContentSignature(content) {
  if (!content) return '';
  if (content.pageType === 'google-slides') {
    return `slides|${content.slideId}|${content.slideIndex}|${content.hasSelection}|${content.slideText}`;
  }
  return `web|${content.url}|${content.hasSelection}|${content.text}`;
}

function renderContextHeader() {
  if (!pageContent) return;

  el.pageTitle.textContent = pageContent.title || activeTab?.title || 'Untitled';

  if (pageContent.pageType === 'google-slides') {
    el.modePill.textContent = pageContent.hasSelection ? 'Slide Selection' : 'Google Slides';
    el.modePill.className = 'mode-pill';
    el.contextCounter.textContent = pageContent.totalSlides
      ? `Slide ${pageContent.slideIndex} / ${pageContent.totalSlides}`
      : `Slide ${pageContent.slideIndex}`;
    el.contentHeading.textContent = pageContent.hasSelection ? 'Selected Slide Text' : 'Slide Content';
  } else {
    el.modePill.textContent = pageContent.hasSelection ? 'Selected Text' : 'Webpage';
    el.modePill.className = 'mode-pill webpage';
    const total = playbackState.sentences.length;
    el.contextCounter.textContent = total ? `${total} sentence${total === 1 ? '' : 's'}` : '';
    el.contentHeading.textContent = pageContent.hasSelection ? 'Selected Text' : 'Page Content';
  }
}

function renderControls() {
  const total = playbackState.sentences.length;
  const currentNum = total > 0 ? playbackState.currentIndex + 1 : 0;
  el.sentenceProgress.textContent = `${currentNum} / ${total}`;

  const avail = getControlAvailability(playbackState);
  el.playBtn.disabled = !avail.play;
  el.pauseBtn.disabled = !avail.pause;
  el.resumeBtn.disabled = !avail.resume;
  el.stopBtn.disabled = !avail.stop;
  el.prevBtn.disabled = !avail.prev;
  el.nextBtn.disabled = !avail.next;

  // Visually highlight the primary next action
  el.playBtn.classList.toggle('btn-primary', avail.play);
  el.resumeBtn.classList.toggle('btn-resume-ready', avail.resume);

  const badgeLabels = {
    idle: total > 0 ? 'Ready' : 'No Text',
    playing: 'Speaking',
    paused: 'Paused',
    stopped: 'Stopped',
    completed: 'Finished',
  };

  el.statusBadge.textContent = badgeLabels[playbackState.status] || 'Ready';
  el.statusBadge.className = 'status-badge';
  if (playbackState.status === 'playing') {
    el.statusBadge.classList.add('active');
  } else if (playbackState.status === 'paused' || playbackState.status === 'stopped') {
    el.statusBadge.classList.add('paused');
  } else if (playbackState.status === 'completed') {
    el.statusBadge.classList.add('completed');
  }
}

function renderSentenceList(emptyMessage = null) {
  el.sentenceList.innerHTML = '';

  if (playbackState.sentences.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty-state';
    if (emptyMessage) {
      empty.textContent = emptyMessage;
    } else if (pageContent?.pageType === 'google-slides') {
      if (pageContent.hasCanvas && pageContent.svgTextCount === 0) {
        empty.textContent =
          'No selectable text DOM found on this slide (rendered on canvas without accessible text nodes).';
      } else {
        empty.textContent = 'No readable text found on the selected slide.';
      }
    } else {
      empty.textContent = 'No readable text found on this webpage.';
    }
    el.sentenceList.appendChild(empty);
    return;
  }

  playbackState.sentences.forEach((sentence, idx) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = `sentence-item${idx === playbackState.currentIndex ? ' active' : ''}`;
    item.textContent = sentence;
    item.setAttribute('aria-current', idx === playbackState.currentIndex ? 'true' : 'false');
    item.addEventListener('click', () => {
      handleJumpToSentence(idx);
    });
    el.sentenceList.appendChild(item);
  });

  const activeItem = el.sentenceList.children[playbackState.currentIndex];
  activeItem?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderAll(emptyMessage = null) {
  renderContextHeader();
  renderControls();
  renderSentenceList(emptyMessage);
}

function cancelActiveSpeech() {
  playbackToken += 1;
  return stopSpeech();
}

async function speakCurrentSentence(charOffset = 0) {
  if (playbackState.sentences.length === 0) return;
  clearError();

  const token = ++playbackToken;
  const text = playbackState.sentences[playbackState.currentIndex];
  lastWordCharIndex = charOffset;

  renderControls();
  renderSentenceList();

  try {
    const result = await speakSentence(text, {
      charOffset,
      onWord(idx) {
        if (token === playbackToken) {
          lastWordCharIndex = idx;
        }
      },
    });

    if (token !== playbackToken) return;

    if (result.status === 'ended') {
      lastWordCharIndex = 0;
      playbackState = completeCurrentSentence(playbackState);
      renderControls();
      renderSentenceList();
    }
  } catch (err) {
    if (token !== playbackToken) return;
    lastWordCharIndex = 0;
    playbackState = stopAtCurrentPosition(playbackState);
    renderControls();
    showError(err?.message || String(err));
  }
}

async function handlePlay() {
  if (playbackState.sentences.length === 0) return;
  playbackState = beginPlay(playbackState);
  await speakCurrentSentence(0);
}

function handlePause() {
  if (playbackState.status !== 'playing') return;
  playbackToken += 1;
  const stoppedChar = stopSpeech();
  const resumeOffset = Math.max(lastWordCharIndex, stoppedChar);
  playbackState = pauseAt(playbackState, resumeOffset);
  renderControls();
}

async function handleResume() {
  if (playbackState.status !== 'paused') return;
  const resumeOffset = playbackState.pausedCharIndex || 0;
  playbackState = resumePlay(playbackState);
  await speakCurrentSentence(resumeOffset);
}

function handleStop() {
  if (playbackState.status !== 'playing' && playbackState.status !== 'paused') return;
  cancelActiveSpeech();
  lastWordCharIndex = 0;
  playbackState = stopAtCurrentPosition(playbackState);
  renderControls();
}

async function handlePrev() {
  const nextState = stepPrevious(playbackState);
  if (nextState === playbackState) return;
  playbackState = nextState;
  await speakCurrentSentence(0);
}

async function handleNext() {
  const nextState = stepNext(playbackState);
  if (nextState === playbackState) return;
  playbackState = nextState;
  await speakCurrentSentence(0);
}

async function handleJumpToSentence(index) {
  const nextState = jumpToSentence(playbackState, index);
  if (nextState === playbackState) return;
  playbackState = nextState;
  await speakCurrentSentence(0);
}

async function loadActiveContent({ forceReset = false } = {}) {
  pendingOriginPattern = null;
  el.permissionNotice.classList.add('hidden');

  const tabRes = await sendBgMessage({ type: 'GET_ACTIVE_TAB' });
  activeTab = tabRes?.tab || null;

  if (!activeTab || tabRes?.restricted) {
    cancelActiveSpeech();
    pageContent = null;
    activeContentSignature = '';
    playbackState = createPlaybackState([]);
    el.modePill.textContent = 'Restricted Tab';
    el.modePill.className = 'mode-pill restricted';
    el.contextCounter.textContent = '';
    el.pageTitle.textContent = activeTab?.title || 'Open Google Slides or a webpage';
    el.contentHeading.textContent = 'Content';
    renderControls();
    renderSentenceList('This browser page cannot be read. Switch to Google Slides or a webpage.');
    return;
  }

  try {
    const content = await fetchTabContent(activeTab.id);
    const nextSignature = buildContentSignature(content);

    if (!forceReset && nextSignature === activeContentSignature) {
      pageContent = content;
      renderContextHeader();
      return;
    }

    cancelActiveSpeech();
    lastWordCharIndex = 0;
    pageContent = content;
    activeContentSignature = nextSignature;

    const rawText = content.pageType === 'google-slides' ? content.slideText : content.text;
    const sentences = splitIntoSentences(rawText);
    playbackState = createPlaybackState(sentences);

    clearError();
    renderAll();
  } catch (err) {
    cancelActiveSpeech();
    pageContent = null;
    activeContentSignature = '';
    playbackState = createPlaybackState([]);
    el.modePill.textContent = pendingOriginPattern ? 'Permission Needed' : 'Unavailable';
    el.modePill.className = 'mode-pill restricted';
    el.contextCounter.textContent = '';
    el.pageTitle.textContent = activeTab.title || activeTab.url || 'Webpage';
    renderControls();
    renderSentenceList(
      pendingOriginPattern
        ? 'Click Allow above to read content from this website.'
        : 'Unable to read content on this page.'
    );
    if (!pendingOriginPattern) {
      showError(err?.message || String(err));
    }
  }
}

function bindEvents() {
  el.refreshTabBtn.addEventListener('click', () => {
    clearError();
    loadActiveContent({ forceReset: true });
  });

  el.grantPermissionBtn.addEventListener('click', async () => {
    if (!pendingOriginPattern) return;
    try {
      const granted = await chrome.permissions.request({
        origins: [pendingOriginPattern],
      });
      if (granted) {
        clearError();
        await loadActiveContent({ forceReset: true });
      }
    } catch (err) {
      showError(err?.message || 'Permission request failed.');
    }
  });

  el.dismissErrorBtn.addEventListener('click', clearError);

  el.playBtn.addEventListener('click', handlePlay);
  el.pauseBtn.addEventListener('click', handlePause);
  el.resumeBtn.addEventListener('click', handleResume);
  el.stopBtn.addEventListener('click', handleStop);
  el.prevBtn.addEventListener('click', handlePrev);
  el.nextBtn.addEventListener('click', handleNext);

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'ACTIVE_TAB_UPDATED') {
      loadActiveContent({ forceReset: false });
    } else if (msg?.type === 'SLIDE_SELECTION_CHANGED') {
      loadActiveContent({ forceReset: false });
    } else if (msg?.type === 'WEBPAGE_SELECTION_CHANGED' && playbackState.status === 'idle') {
      loadActiveContent({ forceReset: false });
    }
  });

  window.addEventListener('pagehide', () => {
    cancelActiveSpeech();
  });
}

bindEvents();
loadActiveContent({ forceReset: true });

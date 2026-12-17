/**
 * SlideVoice Side Panel Controller
 * Orchestrates verbatim extraction of the active Google Slide or webpage,
 * 2-Mode Hybrid TTS (Built-in Browser Voice vs. SlideVoice Backend with OpenAI & Fish Audio),
 * Canvas OCR fallback via Backend, sentence-by-sentence navigation, and Next-sentence prefetching.
 */
import { fetchVoices } from '../lib/backend-client.js';
import { cropDataUrlToStage, extractSlideTextWithOcr } from '../lib/ocr-client.js';
import { mountSettingsView } from '../lib/settings-view.js';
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
import {
  DEFAULT_SETTINGS,
  getEffectiveVoiceEngine,
  isBackendMode,
  loadSettings,
  onSettingsChanged,
} from '../lib/storage.js';
import { prefetchBackendSentence, speakSentence, stopSpeech } from '../lib/tts-client.js';

const el = {
  readerView: document.getElementById('readerView'),
  settingsView: document.getElementById('settingsView'),
  backToReaderBtn: document.getElementById('backToReaderBtn'),
  settingsModePill: document.getElementById('settingsModePill'),
  settingsMount: document.getElementById('settingsMount'),

  refreshTabBtn: document.getElementById('refreshTabBtn'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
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
  activeVoiceBtn: document.getElementById('activeVoiceBtn'),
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

let settings = { ...DEFAULT_SETTINGS };
let voiceDisplayNames = new Map();
let activeTab = null;
let pageContent = null;
let pendingOriginPattern = null;
let activeContentSignature = '';

let playbackState = createPlaybackState([]);
let playbackToken = 0;
let lastWordCharIndex = 0;

let activeLoadId = 0;
let ocrAbortController = null;
let settingsController = null;
let settingsMountPromise = null;

function showError(message) {
  el.errorText.textContent = message;
  el.errorBanner.classList.remove('hidden');
}

function clearError() {
  el.errorBanner.classList.add('hidden');
  el.errorText.textContent = '';
}

function formatFallbackVoiceName(voiceId) {
  const id = String(voiceId || '').trim();
  if (id.startsWith('openai:')) {
    const raw = id.split(':')[1] || 'Coral';
    return `${raw.charAt(0).toUpperCase()}${raw.slice(1)} (Backend)`;
  }
  if (id.startsWith('kokoro:')) {
    return 'Kokoro Voice';
  }
  return id.startsWith('vc_') ? 'Cloned Voice' : id || 'Backend Voice';
}

function renderActiveVoiceChip() {
  const engine = getEffectiveVoiceEngine(settings);
  if (engine === 'backend') {
    const label = voiceDisplayNames.get(settings.selectedVoiceId) || formatFallbackVoiceName(settings.selectedVoiceId);
    el.activeVoiceBtn.textContent = label;
    el.activeVoiceBtn.className = 'voice-chip backend';
  } else {
    el.activeVoiceBtn.textContent = 'Built-in Voice';
    el.activeVoiceBtn.className = 'voice-chip';
  }
}

async function refreshBackendVoiceNames() {
  if (!isBackendMode(settings)) {
    renderActiveVoiceChip();
    return;
  }
  try {
    const voices = await fetchVoices(settings.backendUrl, settings.authToken);
    const map = new Map();
    for (const v of voices) {
      if (v?.id && v?.name) {
        map.set(v.id, v.isCloned ? `${v.name} (Cloned)` : v.name);
      }
    }
    voiceDisplayNames = map;
  } catch {
    // Keep fallback name formatting when backend is unreachable or offline
  }
  renderActiveVoiceChip();
}

function updateSettingsModePill({ engine, voiceLabel }) {
  if (engine === 'backend') {
    el.settingsModePill.textContent = voiceLabel || 'Backend';
    el.settingsModePill.className = 'settings-mode-pill backend';
  } else {
    el.settingsModePill.textContent = 'Built-in Voice';
    el.settingsModePill.className = 'settings-mode-pill';
  }
}

async function openSettingsView() {
  el.readerView.classList.add('hidden');
  el.settingsView.classList.remove('hidden');
  el.backToReaderBtn.focus();

  if (!settingsController) {
    if (!settingsMountPromise) {
      settingsMountPromise = mountSettingsView(el.settingsMount, {
        isSidePanel: true,
        onStatusUpdate: updateSettingsModePill,
      }).then((ctrl) => {
        settingsController = ctrl;
        return ctrl;
      });
    }
    await settingsMountPromise;
  } else {
    await settingsController.refresh();
  }
}

function closeSettingsView() {
  if (el.settingsView.classList.contains('hidden')) return;
  settingsController?.stopPendingMedia();
  el.settingsView.classList.add('hidden');
  el.readerView.classList.remove('hidden');
  renderActiveVoiceChip();
  el.openSettingsBtn.focus();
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

function renderControls(customStatusLabel = null) {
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

  el.playBtn.classList.toggle('btn-primary', avail.play);
  el.resumeBtn.classList.toggle('btn-resume-ready', avail.resume);

  const badgeLabels = {
    idle: total > 0 ? 'Ready' : 'No Text',
    playing: 'Speaking',
    paused: 'Paused',
    stopped: 'Stopped',
    completed: 'Finished',
  };

  el.statusBadge.textContent = customStatusLabel || badgeLabels[playbackState.status] || 'Ready';
  el.statusBadge.className = 'status-badge';
  if (customStatusLabel || playbackState.status === 'playing') {
    el.statusBadge.classList.add('active');
  } else if (playbackState.status === 'paused' || playbackState.status === 'stopped') {
    el.statusBadge.classList.add('paused');
  } else if (playbackState.status === 'completed') {
    el.statusBadge.classList.add('completed');
  }
}

function renderSentenceList(emptyMessage = null, showOcrHint = false) {
  el.sentenceList.innerHTML = '';

  if (playbackState.sentences.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';

    const msg = document.createElement('p');
    msg.style.margin = '0';
    if (emptyMessage) {
      msg.textContent = emptyMessage;
    } else if (pageContent?.pageType === 'google-slides') {
      if (pageContent.hasCanvas && pageContent.svgTextCount === 0) {
        msg.textContent = settings.canvasOcrFallback
          ? 'No readable text found on this slide.'
          : 'No selectable text DOM found on this slide (rendered on canvas).';
      } else {
        msg.textContent = 'No readable text found on the selected slide.';
      }
    } else {
      msg.textContent = 'No readable text found on this webpage.';
    }
    empty.appendChild(msg);

    if (showOcrHint) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn-link empty-action';
      btn.textContent = 'Enable SlideVoice Backend + visual slide fallback in Settings';
      btn.addEventListener('click', openSettingsView);
      empty.appendChild(btn);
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

function renderAll(emptyMessage = null, showOcrHint = false) {
  renderContextHeader();
  renderActiveVoiceChip();
  renderControls();
  renderSentenceList(emptyMessage, showOcrHint);
}

function cancelActiveSpeech() {
  playbackToken += 1;
  return stopSpeech();
}

function cancelPendingOcr() {
  if (ocrAbortController) {
    ocrAbortController.abort();
    ocrAbortController = null;
  }
}

async function speakCurrentSentence(resumeOffset = 0) {
  if (playbackState.sentences.length === 0) return;
  clearError();

  const token = ++playbackToken;
  const text = playbackState.sentences[playbackState.currentIndex];
  const engine = getEffectiveVoiceEngine(settings);
  lastWordCharIndex = engine === 'browser' ? resumeOffset : 0;

  renderControls();
  renderSentenceList();

  // Warm up the next sentence in background when in Backend mode so Next feels instant
  if (engine === 'backend' && playbackState.currentIndex + 1 < playbackState.sentences.length) {
    prefetchBackendSentence(playbackState.sentences[playbackState.currentIndex + 1], {
      backendUrl: settings.backendUrl,
      authToken: settings.authToken,
      voiceId: settings.selectedVoiceId,
      speed: settings.playbackSpeed,
    });
  }

  try {
    const result = await speakSentence(text, {
      engine,
      backendUrl: settings.backendUrl,
      authToken: settings.authToken,
      voiceId: settings.selectedVoiceId,
      speed: settings.playbackSpeed,
      resumeOffset,
      onWord(idx) {
        if (token === playbackToken) {
          lastWordCharIndex = idx;
        }
      },
      onStatusChange(statusLabel) {
        if (token === playbackToken && playbackState.status === 'playing') {
          renderControls(statusLabel);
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
  const stoppedOffset = stopSpeech();
  const engine = getEffectiveVoiceEngine(settings);
  const resumeOffset =
    engine === 'backend' ? stoppedOffset : Math.max(lastWordCharIndex, stoppedOffset);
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

async function tryCanvasOcrFallback(content, loadId) {
  if (!settings.canvasOcrFallback || !isBackendMode(settings)) return '';

  cancelPendingOcr();
  ocrAbortController = new AbortController();
  const signal = ocrAbortController.signal;

  renderContextHeader();
  renderControls('Reading slide image…');
  renderSentenceList('Extracting visible text from slide image via backend…');

  const cap = await sendBgMessage({ type: 'CAPTURE_VISIBLE_TAB', tabId: activeTab.id });
  if (loadId !== activeLoadId || signal.aborted) return '';

  if (!cap?.ok) {
    if (cap?.needsPermission && cap.originPattern) {
      pendingOriginPattern = cap.originPattern;
      el.permissionNoticeText.textContent = `Allow SlideVoice to capture slide image on ${cap.originPattern}.`;
      el.permissionNotice.classList.remove('hidden');
    }
    throw new Error(cap?.error || 'Could not capture slide image.');
  }

  const cropped = await cropDataUrlToStage(cap.dataUrl, content.stageRect, 1280);
  if (loadId !== activeLoadId || signal.aborted) return '';

  const cacheKey = `${content.url}|${content.slideId}|${content.slideIndex}`;
  return extractSlideTextWithOcr({
    imageDataUrl: cropped,
    backendUrl: settings.backendUrl,
    authToken: settings.authToken,
    slideMeta: content,
    cacheKey,
    signal,
  });
}

async function loadActiveContent({ forceReset = false } = {}) {
  const loadId = ++activeLoadId;
  pendingOriginPattern = null;
  el.permissionNotice.classList.add('hidden');

  const tabRes = await sendBgMessage({ type: 'GET_ACTIVE_TAB' });
  if (loadId !== activeLoadId) return;
  activeTab = tabRes?.tab || null;

  if (!activeTab || tabRes?.restricted) {
    cancelPendingOcr();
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
    if (loadId !== activeLoadId) return;

    const nextSignature = buildContentSignature(content);
    if (!forceReset && nextSignature === activeContentSignature) {
      pageContent = content;
      renderContextHeader();
      return;
    }

    cancelPendingOcr();
    cancelActiveSpeech();
    lastWordCharIndex = 0;
    pageContent = content;
    activeContentSignature = nextSignature;
    playbackState = createPlaybackState([]);

    let rawText = content.pageType === 'google-slides' ? content.slideText : content.text;

    if (
      content.pageType === 'google-slides' &&
      !String(rawText || '').trim() &&
      settings.canvasOcrFallback &&
      isBackendMode(settings)
    ) {
      rawText = await tryCanvasOcrFallback(content, loadId);
      if (loadId !== activeLoadId) return;
    }

    const sentences = splitIntoSentences(rawText);
    playbackState = createPlaybackState(sentences);

    const canSuggestOcr =
      content.pageType === 'google-slides' &&
      sentences.length === 0 &&
      !(settings.canvasOcrFallback && isBackendMode(settings));

    clearError();
    renderAll(null, canSuggestOcr);
  } catch (err) {
    if (err?.name === 'AbortError' || loadId !== activeLoadId) return;
    cancelActiveSpeech();
    activeContentSignature = '';
    if (!pageContent) {
      el.modePill.textContent = pendingOriginPattern ? 'Permission Needed' : 'Unavailable';
      el.modePill.className = 'mode-pill restricted';
      el.contextCounter.textContent = '';
      el.pageTitle.textContent = activeTab.title || activeTab.url || 'Webpage';
    }
    playbackState = createPlaybackState([]);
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

  el.openSettingsBtn.addEventListener('click', openSettingsView);
  el.activeVoiceBtn.addEventListener('click', openSettingsView);
  el.backToReaderBtn.addEventListener('click', closeSettingsView);

  window.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !el.settingsView.classList.contains('hidden')) {
      closeSettingsView();
    }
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

  onSettingsChanged((nextSettings) => {
    const prevEngine = getEffectiveVoiceEngine(settings);
    const prevOcr = settings.canvasOcrFallback;
    const prevUrl = settings.backendUrl;
    const prevVoice = settings.selectedVoiceId;
    const prevSpeed = settings.playbackSpeed;
    const prevToken = settings.authToken;

    settings = nextSettings;
    const nextEngine = getEffectiveVoiceEngine(nextSettings);

    const speechConfigChanged =
      prevEngine !== nextEngine ||
      prevUrl !== nextSettings.backendUrl ||
      prevVoice !== nextSettings.selectedVoiceId ||
      prevSpeed !== nextSettings.playbackSpeed ||
      prevToken !== nextSettings.authToken;

    if (speechConfigChanged && (playbackState.status === 'playing' || playbackState.status === 'paused')) {
      cancelActiveSpeech();
      lastWordCharIndex = 0;
      playbackState = stopAtCurrentPosition(playbackState);
      renderControls();
    }

    refreshBackendVoiceNames();

    if (
      pageContent?.pageType === 'google-slides' &&
      playbackState.sentences.length === 0 &&
      (prevOcr !== nextSettings.canvasOcrFallback || prevEngine !== nextEngine || prevUrl !== nextSettings.backendUrl)
    ) {
      loadActiveContent({ forceReset: true });
    }
  });

  window.addEventListener('pagehide', () => {
    settingsController?.stopPendingMedia();
    cancelPendingOcr();
    cancelActiveSpeech();
  });
}

async function init() {
  settings = await loadSettings();
  renderActiveVoiceChip();
  bindEvents();
  refreshBackendVoiceNames();
  await loadActiveContent({ forceReset: true });
}

init();

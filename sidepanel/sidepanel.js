/**
 * SlideVoice Side Panel Controller
 * Orchestrates voice selection on trigger, Google Slides slide-by-slide capture & stepping,
 * webpage section reading, Vision script generation, and chunked audio playback with prefetching.
 */
import {
  cropDataUrlToRect,
  sha256Hex,
  splitIntoSpeakableChunks,
} from '../lib/audio-utils.js';
import {
  generateNarrationScript,
  getVoicesForProvider,
  pauseBrowserTts,
  resumeBrowserTts,
  speakWithBrowserTts,
  stopBrowserTts,
  synthesizeSpeechAudio,
} from '../lib/api-client.js';
import { loadSettings, saveSettings } from '../lib/storage.js';

const el = {
  refreshTabBtn: document.getElementById('refreshTabBtn'),
  openSettingsBtn: document.getElementById('openSettingsBtn'),
  quickSettingsBtn: document.getElementById('quickSettingsBtn'),
  closeSettingsBtn: document.getElementById('closeSettingsBtn'),

  modePill: document.getElementById('modePill'),
  slideCounter: document.getElementById('slideCounter'),
  pageTitle: document.getElementById('pageTitle'),

  permissionNotice: document.getElementById('permissionNotice'),
  permissionNoticeText: document.getElementById('permissionNoticeText'),
  grantPermissionBtn: document.getElementById('grantPermissionBtn'),

  privacyBanner: document.getElementById('privacyBanner'),
  acceptPrivacyBtn: document.getElementById('acceptPrivacyBtn'),

  configNotice: document.getElementById('configNotice'),
  configNoticeTitle: document.getElementById('configNoticeTitle'),
  configNoticeText: document.getElementById('configNoticeText'),

  errorBanner: document.getElementById('errorBanner'),
  errorText: document.getElementById('errorText'),
  dismissErrorBtn: document.getElementById('dismissErrorBtn'),

  voicePromptView: document.getElementById('voicePromptView'),
  voicePromptHint: document.getElementById('voicePromptHint'),
  trainVoiceBtn: document.getElementById('trainVoiceBtn'),
  providerSelect: document.getElementById('providerSelect'),
  voiceGrid: document.getElementById('voiceGrid'),
  browserVoiceSelect: document.getElementById('browserVoiceSelect'),
  emptyVoicesHint: document.getElementById('emptyVoicesHint'),
  previewVoiceBtn: document.getElementById('previewVoiceBtn'),
  includeImagesToggle: document.getElementById('includeImagesToggle'),
  speakerNotesRow: document.getElementById('speakerNotesRow'),
  includeNotesToggle: document.getElementById('includeNotesToggle'),
  autoAdvanceRow: document.getElementById('autoAdvanceRow'),
  autoAdvanceToggle: document.getElementById('autoAdvanceToggle'),
  speedSelect: document.getElementById('speedSelect'),
  startReadingBtn: document.getElementById('startReadingBtn'),

  playerView: document.getElementById('playerView'),
  playerStatusBadge: document.getElementById('playerStatusBadge'),
  changeVoiceBtn: document.getElementById('changeVoiceBtn'),
  playerProgressTitle: document.getElementById('playerProgressTitle'),
  playerVoiceMeta: document.getElementById('playerVoiceMeta'),
  prevBtn: document.getElementById('prevBtn'),
  pauseResumeBtn: document.getElementById('pauseResumeBtn'),
  nextBtn: document.getElementById('nextBtn'),
  stopBtn: document.getElementById('stopBtn'),
  chunkIndicator: document.getElementById('chunkIndicator'),
  scriptOutput: document.getElementById('scriptOutput'),

  settingsView: document.getElementById('settingsView'),
  openaiKeyInput: document.getElementById('openaiKeyInput'),
  openaiVisionModelInput: document.getElementById('openaiVisionModelInput'),
  openaiAudioModelInput: document.getElementById('openaiAudioModelInput'),
  backendUrlInput: document.getElementById('backendUrlInput'),
  backendTokenInput: document.getElementById('backendTokenInput'),
  cloningUrlInput: document.getElementById('cloningUrlInput'),
  narrationStyleInput: document.getElementById('narrationStyleInput'),
  saveSettingsBtn: document.getElementById('saveSettingsBtn'),
  settingsSavedMsg: document.getElementById('settingsSavedMsg'),
};

let settings = null;
let currentVoices = [];
let activeTab = null;
let pageContext = null;
let pendingOriginPattern = null;

// Session & Playback state
let isReading = false;
let isPaused = false;
let sessionRunId = 0;
let sessionAbortController = null;
let currentAudio = null;
let currentAudioUrl = null;
let pauseResolver = null;

// Webpage sections & per-session narration cache
let webpageSections = [];
let currentSectionIdx = 0;
const narrationCache = new Map();

function showError(msg) {
  el.errorText.textContent = msg;
  el.errorBanner.classList.remove('hidden');
}

function clearError() {
  el.errorBanner.classList.add('hidden');
  el.errorText.textContent = '';
}

function showView(viewName) {
  el.voicePromptView.classList.toggle('hidden', viewName !== 'prompt');
  el.playerView.classList.toggle('hidden', viewName !== 'player');
  el.settingsView.classList.toggle('hidden', viewName !== 'settings');
}

function updatePrivacyBanner() {
  el.privacyBanner.classList.toggle('hidden', Boolean(settings?.privacyConsentAccepted));
}

function updateConfigNotice() {
  if (!settings) return;
  const p = settings.provider;
  if (p === 'openai' && !settings.openaiApiKey?.trim()) {
    el.configNoticeTitle.textContent = 'OpenAI API key needed for POC mode';
    el.configNoticeText.textContent =
      'Add your OpenAI key in Settings for Vision + Voices, or switch to Browser Built-in for instant free testing.';
    el.configNotice.classList.remove('hidden');
    return;
  }
  if (p === 'backend' && !settings.backendUrl?.trim()) {
    el.configNoticeTitle.textContent = 'Backend API URL needed';
    el.configNoticeText.textContent =
      'Enter your Hostinger FastAPI URL in Settings to load server voices and AI narration.';
    el.configNotice.classList.remove('hidden');
    return;
  }
  if (p === 'cloned' && currentVoices.length === 0) {
    el.configNoticeTitle.textContent = 'No trained voice yet';
    el.configNoticeText.textContent =
      'Click "+ Train My Voice" above to record or upload a 15–30 second sample.';
    el.configNotice.classList.remove('hidden');
    return;
  }
  el.configNotice.classList.add('hidden');
}

async function sendBgMessage(payload) {
  const res = await chrome.runtime.sendMessage(payload);
  return res || { ok: false, error: 'No response from background service worker.' };
}

async function sendTabMessage(tabId, payload) {
  const ensure = await sendBgMessage({ type: 'ENSURE_CONTENT_SCRIPT', tabId });
  if (!ensure?.ok) {
    if (ensure?.needsPermission && ensure.originPattern) {
      pendingOriginPattern = ensure.originPattern;
      el.permissionNotice.classList.remove('hidden');
    }
    throw new Error(ensure?.error || 'Could not attach content script to active tab.');
  }
  const res = await chrome.tabs.sendMessage(tabId, payload);
  if (!res?.ok) {
    throw new Error(res?.error || 'Tab did not return a valid response.');
  }
  return res;
}

async function detectActivePage() {
  pendingOriginPattern = null;
  el.permissionNotice.classList.add('hidden');

  const tabRes = await sendBgMessage({ type: 'GET_ACTIVE_TAB' });
  activeTab = tabRes?.tab || null;

  if (!activeTab || tabRes?.restricted) {
    pageContext = null;
    el.modePill.textContent = 'Restricted Tab';
    el.modePill.className = 'mode-pill restricted';
    el.slideCounter.textContent = '';
    el.pageTitle.textContent = activeTab?.title || 'Open Google Slides or a standard webpage';
    el.startReadingBtn.disabled = true;
    return;
  }

  try {
    const res = await sendTabMessage(activeTab.id, { type: 'DETECT_PAGE_CONTEXT' });
    pageContext = res.context;
    renderContextBanner();
    el.startReadingBtn.disabled = false;
  } catch (err) {
    pageContext = null;
    el.modePill.textContent = pendingOriginPattern ? 'Permission Needed' : 'Webpage';
    el.modePill.className = 'mode-pill webpage';
    el.slideCounter.textContent = '';
    el.pageTitle.textContent = activeTab.title || activeTab.url;
    el.startReadingBtn.disabled = Boolean(pendingOriginPattern);
    if (!pendingOriginPattern) {
      showError(err.message);
    }
  }
}

function renderContextBanner() {
  if (!pageContext) return;
  el.pageTitle.textContent = pageContext.title || activeTab?.title || 'Untitled';

  if (pageContext.pageType === 'google-slides') {
    el.modePill.textContent = 'Google Slides';
    el.modePill.className = 'mode-pill';
    el.slideCounter.textContent = pageContext.totalSlides
      ? `Slide ${pageContext.slideIndex} / ${pageContext.totalSlides}`
      : `Slide ${pageContext.slideIndex}`;
    el.voicePromptHint.textContent =
      'Select your preferred voice to read this presentation slide by slide.';
    el.speakerNotesRow.classList.remove('hidden');
    el.autoAdvanceRow.classList.remove('hidden');
    el.startReadingBtn.textContent = '▶ Start Reading Slides';
  } else {
    el.modePill.textContent = 'Webpage';
    el.modePill.className = 'mode-pill webpage';
    el.slideCounter.textContent = pageContext.totalSections
      ? `${pageContext.totalSections} sections`
      : '';
    el.voicePromptHint.textContent =
      'Select your preferred voice to read this webpage section by section.';
    el.speakerNotesRow.classList.add('hidden');
    el.autoAdvanceRow.classList.add('hidden');
    el.startReadingBtn.textContent = '▶ Start Reading Page';
  }
}

function getSelectedVoiceId() {
  return settings.selectedVoice?.[settings.provider] || '';
}

function getSelectedVoiceName() {
  const id = getSelectedVoiceId();
  const found = currentVoices.find((v) => v.id === id);
  return found?.name || id || 'Default';
}

async function renderVoices() {
  const provider = settings.provider;
  currentVoices = await getVoicesForProvider(provider, settings);

  // Ensure a valid selected voice ID
  let selectedId = getSelectedVoiceId();
  if (currentVoices.length > 0 && !currentVoices.some((v) => v.id === selectedId)) {
    selectedId = currentVoices[0].id;
    settings = await saveSettings({
      selectedVoice: { [provider]: selectedId },
    });
  }

  el.voiceGrid.innerHTML = '';
  el.browserVoiceSelect.innerHTML = '';
  el.emptyVoicesHint.classList.add('hidden');

  if (provider === 'browser') {
    el.voiceGrid.classList.add('hidden');
    el.browserVoiceSelect.classList.remove('hidden');
    if (currentVoices.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'System Default Voice';
      el.browserVoiceSelect.appendChild(opt);
    } else {
      for (const v of currentVoices) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = `${v.name} (${v.desc})`;
        if (v.id === selectedId) opt.selected = true;
        el.browserVoiceSelect.appendChild(opt);
      }
    }
  } else {
    el.browserVoiceSelect.classList.add('hidden');
    el.voiceGrid.classList.remove('hidden');

    if (currentVoices.length === 0) {
      el.emptyVoicesHint.classList.remove('hidden');
      el.emptyVoicesHint.textContent =
        provider === 'backend'
          ? 'Could not load voices from Backend URL yet. Check Settings or ensure your FastAPI server is running.'
          : 'No trained voice profiles yet. Click "+ Train My Voice" above to record or upload one.';
    } else {
      for (const v of currentVoices) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = `voice-card${v.id === selectedId ? ' selected' : ''}`;
        card.setAttribute('role', 'radio');
        card.setAttribute('aria-checked', String(v.id === selectedId));

        const title = document.createElement('span');
        title.className = 'voice-name';
        title.textContent = v.name;

        const desc = document.createElement('span');
        desc.className = 'voice-desc';
        desc.textContent = v.desc || '';

        card.appendChild(title);
        card.appendChild(desc);
        card.addEventListener('click', async () => {
          settings = await saveSettings({
            selectedVoice: { [provider]: v.id },
          });
          await renderVoices();
        });
        el.voiceGrid.appendChild(card);
      }
    }
  }

  updateConfigNotice();
}

function populateSettingsInputs() {
  el.openaiKeyInput.value = settings.openaiApiKey || '';
  el.openaiVisionModelInput.value = settings.openaiVisionModel || 'gpt-4o-mini';
  el.openaiAudioModelInput.value = settings.openaiAudioModel || 'gpt-audio-mini';
  el.backendUrlInput.value = settings.backendUrl || '';
  el.backendTokenInput.value = settings.backendToken || '';
  el.cloningUrlInput.value = settings.cloningUrl || '';
  el.narrationStyleInput.value = settings.narrationStyle || '';
}

function cleanupAudioElement() {
  if (currentAudio) {
    currentAudio.pause();
    currentAudio.src = '';
    currentAudio = null;
  }
  if (currentAudioUrl) {
    URL.revokeObjectURL(currentAudioUrl);
    currentAudioUrl = null;
  }
}

function releasePauseGate() {
  if (pauseResolver) {
    const r = pauseResolver;
    pauseResolver = null;
    r();
  }
}

async function waitIfPaused(runId) {
  while (isPaused && isReading && runId === sessionRunId) {
    await new Promise((resolve) => {
      pauseResolver = resolve;
    });
  }
}

function stopCurrentPlayback(returnToPrompt = false) {
  sessionRunId += 1;
  isReading = false;
  isPaused = false;
  releasePauseGate();
  if (sessionAbortController) {
    sessionAbortController.abort();
    sessionAbortController = null;
  }
  cleanupAudioElement();
  stopBrowserTts();
  el.pauseResumeBtn.textContent = '⏸ Pause';
  if (returnToPrompt) {
    showView('prompt');
  }
}

function playAudioBlob(blob, speed, runId, signal) {
  return new Promise((resolve, reject) => {
    cleanupAudioElement();
    const url = URL.createObjectURL(blob);
    currentAudioUrl = url;
    const audio = new Audio(url);
    audio.playbackRate = Math.max(0.5, Math.min(2.0, Number(speed) || 1));
    currentAudio = audio;

    const onAbort = () => {
      cleanupAudioElement();
      resolve('aborted');
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    audio.onended = () => {
      signal?.removeEventListener('abort', onAbort);
      cleanupAudioElement();
      resolve('ended');
    };
    audio.onerror = () => {
      signal?.removeEventListener('abort', onAbort);
      cleanupAudioElement();
      reject(new Error('Audio playback failed in browser.'));
    };

    if (runId !== sessionRunId) {
      onAbort();
      return;
    }

    audio.play().catch((err) => {
      signal?.removeEventListener('abort', onAbort);
      cleanupAudioElement();
      reject(err);
    });
  });
}

async function speakScriptChunks(script, runId, signal) {
  const chunks = splitIntoSpeakableChunks(script, settings.provider === 'browser' ? 500 : 750);
  const voiceId = getSelectedVoiceId();

  if (settings.provider === 'browser') {
    for (let i = 0; i < chunks.length; i += 1) {
      if (!isReading || runId !== sessionRunId) return;
      await waitIfPaused(runId);
      if (!isReading || runId !== sessionRunId) return;

      el.chunkIndicator.textContent = `Part ${i + 1} / ${chunks.length}`;
      el.playerStatusBadge.textContent = 'Speaking…';
      await speakWithBrowserTts(chunks[i], voiceId, settings.speed);
    }
    return;
  }

  // Prefetch next chunk audio while current chunk plays
  let nextPromise = synthesizeSpeechAudio(chunks[0], voiceId, settings, signal);

  for (let i = 0; i < chunks.length; i += 1) {
    if (!isReading || runId !== sessionRunId) return;
    await waitIfPaused(runId);
    if (!isReading || runId !== sessionRunId) return;

    el.chunkIndicator.textContent = `Part ${i + 1} / ${chunks.length}`;
    el.playerStatusBadge.textContent = i === 0 ? 'Generating audio…' : 'Buffering…';
    const blob = await nextPromise;

    if (!isReading || runId !== sessionRunId) return;
    await waitIfPaused(runId);
    if (!isReading || runId !== sessionRunId) return;

    if (i + 1 < chunks.length) {
      nextPromise = synthesizeSpeechAudio(chunks[i + 1], voiceId, settings, signal).catch(
        (err) => ({ __prefetchError: err })
      );
    }

    if (blob?.__prefetchError) {
      throw blob.__prefetchError;
    }

    el.playerStatusBadge.textContent = 'Speaking…';
    await playAudioBlob(blob, settings.speed, runId, signal);
  }
}

async function capturePreparedImage(stageRect = null) {
  if (!settings.includeImages || !activeTab) return null;
  const cap = await sendBgMessage({ type: 'CAPTURE_VISIBLE_TAB', tabId: activeTab.id });
  if (!cap?.ok) {
    if (cap?.needsPermission && cap.originPattern) {
      pendingOriginPattern = cap.originPattern;
      el.permissionNotice.classList.remove('hidden');
    }
    return null;
  }
  return cropDataUrlToRect(cap.dataUrl, stageRect, 1280);
}

async function runGoogleSlidesLoop(runId) {
  const signal = sessionAbortController.signal;

  while (isReading && runId === sessionRunId) {
    await waitIfPaused(runId);
    if (!isReading || runId !== sessionRunId) return;

    el.playerStatusBadge.textContent = 'Reading slide…';
    const slideRes = await sendTabMessage(activeTab.id, { type: 'EXTRACT_SLIDE' });
    const slide = slideRes.slide;
    pageContext = slide;
    renderContextBanner();

    const counterLabel = slide.totalSlides
      ? `Slide ${slide.slideIndex} of ${slide.totalSlides}`
      : `Slide ${slide.slideIndex}`;
    el.playerProgressTitle.textContent = counterLabel;
    el.playerVoiceMeta.textContent = `Voice: ${getSelectedVoiceName()}`;
    el.chunkIndicator.textContent = '';

    const cacheKey = await sha256Hex(
      JSON.stringify({
        url: slide.url,
        slideId: slide.slideId,
        text: slide.slideText,
        notes: settings.includeNotes ? slide.speakerNotes : '',
        includeImages: settings.includeImages,
        provider: settings.provider,
        style: settings.narrationStyle,
      })
    );

    let script = narrationCache.get(cacheKey);
    if (!script) {
      el.playerStatusBadge.textContent = settings.includeImages
        ? 'Analyzing slide text & visuals…'
        : 'Preparing narration…';
      el.scriptOutput.textContent = 'Extracting slide content…';
      const imageDataUrl = await capturePreparedImage(slide.stageRect);
      if (!isReading || runId !== sessionRunId) return;

      script = await generateNarrationScript(
        {
          ...slide,
          imageDataUrl,
        },
        settings,
        signal
      );
      narrationCache.set(cacheKey, script);
    }

    if (!isReading || runId !== sessionRunId) return;
    el.scriptOutput.textContent = script;

    await speakScriptChunks(script, runId, signal);
    if (!isReading || runId !== sessionRunId) return;

    if (!settings.autoAdvance) {
      el.playerStatusBadge.textContent = 'Slide finished';
      isReading = false;
      el.pauseResumeBtn.textContent = '▶ Replay';
      return;
    }

    el.playerStatusBadge.textContent = 'Advancing slide…';
    const stepRes = await sendTabMessage(activeTab.id, {
      type: 'STEP_SLIDE',
      direction: 'next',
    });

    if (!stepRes.moved || stepRes.atEnd) {
      el.playerStatusBadge.textContent = 'Presentation finished';
      isReading = false;
      el.pauseResumeBtn.textContent = '▶ Replay';
      return;
    }
  }
}

async function runWebpageLoop(runId) {
  const signal = sessionAbortController.signal;

  if (webpageSections.length === 0) {
    el.playerStatusBadge.textContent = 'Scanning webpage…';
    const res = await sendTabMessage(activeTab.id, { type: 'EXTRACT_WEBPAGE' });
    webpageSections = res.page?.sections || [];
    currentSectionIdx = 0;
  }

  if (webpageSections.length === 0) {
    throw new Error('No readable text or content found on this webpage.');
  }

  while (isReading && runId === sessionRunId && currentSectionIdx < webpageSections.length) {
    await waitIfPaused(runId);
    if (!isReading || runId !== sessionRunId) return;

    const section = webpageSections[currentSectionIdx];
    el.playerProgressTitle.textContent = `Section ${currentSectionIdx + 1} of ${webpageSections.length}: ${section.heading}`;
    el.playerVoiceMeta.textContent = `Voice: ${getSelectedVoiceName()}`;
    el.chunkIndicator.textContent = '';

    let imageDataUrl = null;
    if (settings.includeImages && section.imageHints?.length > 0) {
      await sendTabMessage(activeTab.id, {
        type: 'SCROLL_TO_SECTION',
        anchorIndex: section.anchorIndex,
      });
      imageDataUrl = await capturePreparedImage(null);
    }

    const cacheKey = await sha256Hex(
      JSON.stringify({
        url: activeTab.url,
        idx: currentSectionIdx,
        text: section.text,
        includeImages: Boolean(imageDataUrl),
        provider: settings.provider,
        style: settings.narrationStyle,
      })
    );

    let script = narrationCache.get(cacheKey);
    if (!script) {
      el.playerStatusBadge.textContent = imageDataUrl
        ? 'Analyzing section & images…'
        : 'Preparing narration…';
      el.scriptOutput.textContent = section.text || 'Analyzing section…';
      script = await generateNarrationScript(
        {
          pageType: 'webpage',
          title: pageContext?.title || activeTab.title || 'Webpage',
          heading: section.heading,
          sectionIndex: currentSectionIdx + 1,
          totalSections: webpageSections.length,
          text: section.text,
          imageHints: section.imageHints,
          imageDataUrl,
        },
        settings,
        signal
      );
      narrationCache.set(cacheKey, script);
    }

    if (!isReading || runId !== sessionRunId) return;
    el.scriptOutput.textContent = script;

    await speakScriptChunks(script, runId, signal);
    if (!isReading || runId !== sessionRunId) return;

    currentSectionIdx += 1;
  }

  if (runId === sessionRunId && isReading) {
    el.playerStatusBadge.textContent = 'Finished reading page';
    isReading = false;
    currentSectionIdx = 0;
    el.pauseResumeBtn.textContent = '▶ Replay';
  }
}

async function startReadingSession() {
  clearError();
  if (!settings.privacyConsentAccepted) {
    settings = await saveSettings({ privacyConsentAccepted: true });
    updatePrivacyBanner();
  }

  await detectActivePage();
  if (!activeTab || !pageContext) return;

  stopCurrentPlayback(false);
  isReading = true;
  isPaused = false;
  const runId = sessionRunId;
  sessionAbortController = new AbortController();
  el.pauseResumeBtn.textContent = '⏸ Pause';
  showView('player');

  try {
    if (pageContext.pageType === 'google-slides') {
      await runGoogleSlidesLoop(runId);
    } else {
      webpageSections = [];
      currentSectionIdx = 0;
      await runWebpageLoop(runId);
    }
  } catch (err) {
    if (err?.name === 'AbortError' || runId !== sessionRunId) return;
    isReading = false;
    el.playerStatusBadge.textContent = 'Stopped';
    el.pauseResumeBtn.textContent = '▶ Retry';
    showError(err.message || String(err));
  }
}

async function jumpSlideOrSection(direction) {
  clearError();
  if (!activeTab || !pageContext) return;

  if (pageContext.pageType === 'google-slides') {
    stopCurrentPlayback(false);
    const stepRes = await sendTabMessage(activeTab.id, {
      type: 'STEP_SLIDE',
      direction,
    });
    if (!stepRes.moved) {
      el.playerStatusBadge.textContent =
        direction === 'next' ? 'Already at last slide' : 'Already at first slide';
      return;
    }
    await startReadingSession();
    return;
  }

  const nextIdx = direction === 'next' ? currentSectionIdx + 1 : currentSectionIdx - 1;
  if (nextIdx < 0 || nextIdx >= webpageSections.length) return;
  stopCurrentPlayback(false);
  currentSectionIdx = nextIdx;
  isReading = true;
  isPaused = false;
  const runId = sessionRunId;
  sessionAbortController = new AbortController();
  el.pauseResumeBtn.textContent = '⏸ Pause';
  try {
    await runWebpageLoop(runId);
  } catch (err) {
    if (err?.name !== 'AbortError') showError(err.message);
  }
}

function bindEvents() {
  el.refreshTabBtn.addEventListener('click', () => {
    clearError();
    detectActivePage();
  });

  el.openSettingsBtn.addEventListener('click', () => {
    populateSettingsInputs();
    el.settingsSavedMsg.classList.add('hidden');
    showView('settings');
  });

  el.quickSettingsBtn.addEventListener('click', () => {
    populateSettingsInputs();
    el.settingsSavedMsg.classList.add('hidden');
    showView('settings');
  });

  el.closeSettingsBtn.addEventListener('click', async () => {
    showView(isReading ? 'player' : 'prompt');
    await renderVoices();
  });

  el.grantPermissionBtn.addEventListener('click', async () => {
    if (!pendingOriginPattern) return;
    try {
      const granted = await chrome.permissions.request({
        origins: [pendingOriginPattern],
      });
      if (granted) {
        clearError();
        await detectActivePage();
      }
    } catch (err) {
      showError(err.message || 'Permission request failed.');
    }
  });

  el.acceptPrivacyBtn.addEventListener('click', async () => {
    settings = await saveSettings({ privacyConsentAccepted: true });
    updatePrivacyBanner();
  });

  el.dismissErrorBtn.addEventListener('click', clearError);

  el.trainVoiceBtn.addEventListener('click', async () => {
    await sendBgMessage({ type: 'OPEN_ENROLL_TAB' });
  });

  el.providerSelect.addEventListener('change', async () => {
    settings = await saveSettings({ provider: el.providerSelect.value });
    await renderVoices();
  });

  el.browserVoiceSelect.addEventListener('change', async () => {
    settings = await saveSettings({
      selectedVoice: { browser: el.browserVoiceSelect.value },
    });
  });

  el.includeImagesToggle.addEventListener('change', async () => {
    settings = await saveSettings({ includeImages: el.includeImagesToggle.checked });
  });

  el.includeNotesToggle.addEventListener('change', async () => {
    settings = await saveSettings({ includeNotes: el.includeNotesToggle.checked });
  });

  el.autoAdvanceToggle.addEventListener('change', async () => {
    settings = await saveSettings({ autoAdvance: el.autoAdvanceToggle.checked });
  });

  el.speedSelect.addEventListener('change', async () => {
    settings = await saveSettings({ speed: Number(el.speedSelect.value) || 1 });
  });

  el.previewVoiceBtn.addEventListener('click', async () => {
    clearError();
    const sampleText = 'Hello! This is how I will read your slides and webpages aloud.';
    const origLabel = el.previewVoiceBtn.textContent;
    el.previewVoiceBtn.disabled = true;
    el.previewVoiceBtn.textContent = 'Testing…';
    try {
      if (settings.provider === 'browser') {
        await speakWithBrowserTts(sampleText, getSelectedVoiceId(), settings.speed);
      } else {
        const blob = await synthesizeSpeechAudio(sampleText, getSelectedVoiceId(), settings);
        await playAudioBlob(blob, settings.speed, sessionRunId);
      }
    } catch (err) {
      showError(err.message || String(err));
    } finally {
      el.previewVoiceBtn.disabled = false;
      el.previewVoiceBtn.textContent = origLabel;
    }
  });

  el.startReadingBtn.addEventListener('click', startReadingSession);

  el.changeVoiceBtn.addEventListener('click', () => {
    stopCurrentPlayback(true);
  });

  el.stopBtn.addEventListener('click', () => {
    stopCurrentPlayback(true);
  });

  el.prevBtn.addEventListener('click', () => jumpSlideOrSection('prev'));
  el.nextBtn.addEventListener('click', () => jumpSlideOrSection('next'));

  el.pauseResumeBtn.addEventListener('click', () => {
    if (!isReading) {
      startReadingSession();
      return;
    }
    isPaused = !isPaused;
    if (isPaused) {
      currentAudio?.pause();
      if (settings.provider === 'browser') pauseBrowserTts();
      el.playerStatusBadge.textContent = 'Paused';
      el.pauseResumeBtn.textContent = '▶ Resume';
    } else {
      currentAudio?.play().catch(() => {});
      if (settings.provider === 'browser') resumeBrowserTts();
      releasePauseGate();
      el.playerStatusBadge.textContent = 'Speaking…';
      el.pauseResumeBtn.textContent = '⏸ Pause';
    }
  });

  el.saveSettingsBtn.addEventListener('click', async () => {
    settings = await saveSettings({
      openaiApiKey: el.openaiKeyInput.value.trim(),
      openaiVisionModel: el.openaiVisionModelInput.value,
      openaiAudioModel: el.openaiAudioModelInput.value,
      backendUrl: el.backendUrlInput.value.trim(),
      backendToken: el.backendTokenInput.value.trim(),
      cloningUrl: el.cloningUrlInput.value.trim(),
      narrationStyle: el.narrationStyleInput.value.trim() || 'Clear, natural, engaging presenter tone',
    });
    el.settingsSavedMsg.classList.remove('hidden');
    await renderVoices();
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'ACTIVE_TAB_UPDATED' && !isReading) {
      detectActivePage();
    }
    if (msg?.type === 'VOICES_UPDATED') {
      renderVoices();
    }
  });
}

async function init() {
  settings = await loadSettings();

  el.providerSelect.value = settings.provider;
  el.includeImagesToggle.checked = Boolean(settings.includeImages);
  el.includeNotesToggle.checked = Boolean(settings.includeNotes);
  el.autoAdvanceToggle.checked = Boolean(settings.autoAdvance);
  el.speedSelect.value = String(settings.speed || 1);

  updatePrivacyBanner();
  bindEvents();
  await renderVoices();
  await detectActivePage();
}

init();

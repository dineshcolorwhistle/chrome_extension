/**
 * SlideVoice Dedicated Settings Controller
 * Manages single-voice selection ('browser' vs BYOK 'openai'), OpenAI API key
 * verification & local storage, and optional verbatim Canvas OCR fallback.
 */
import { clearOcrCache } from '../lib/ocr-client.js';
import {
  hasOpenAiHostPermission,
  requestOpenAiHostPermission,
  validateOpenAiApiKey,
} from '../lib/openai-http.js';
import {
  clearOpenAiKey,
  getEffectiveVoiceEngine,
  hasOpenAiKey,
  isStorageAvailable,
  loadSettings,
  saveSettings,
} from '../lib/storage.js';
import { clearTtsAudioCache, speakSentence, stopSpeech } from '../lib/tts-client.js';

const el = {
  activeEnginePill: document.getElementById('activeEnginePill'),
  statusAlert: document.getElementById('statusAlert'),
  testVoiceBtn: document.getElementById('testVoiceBtn'),
  browserCard: document.getElementById('browserCard'),
  openaiCard: document.getElementById('openaiCard'),
  engineBrowserRadio: document.getElementById('engineBrowserRadio'),
  engineOpenAiRadio: document.getElementById('engineOpenAiRadio'),
  openaiRadioDesc: document.getElementById('openaiRadioDesc'),
  openaiKeyInput: document.getElementById('openaiKeyInput'),
  toggleKeyBtn: document.getElementById('toggleKeyBtn'),
  saveKeyBtn: document.getElementById('saveKeyBtn'),
  removeKeyBtn: document.getElementById('removeKeyBtn'),
  canvasOcrRow: document.getElementById('canvasOcrRow'),
  canvasOcrToggle: document.getElementById('canvasOcrToggle'),
  canvasOcrDesc: document.getElementById('canvasOcrDesc'),
};

let settings = null;
let isTestingVoice = false;

function showAlert(message, type = 'info') {
  el.statusAlert.textContent = message;
  el.statusAlert.className = `alert ${type}`;
}

function hideAlert() {
  el.statusAlert.className = 'alert hidden';
  el.statusAlert.textContent = '';
}

function renderState() {
  const keySaved = hasOpenAiKey(settings);
  const effectiveEngine = getEffectiveVoiceEngine(settings);

  el.engineBrowserRadio.checked = effectiveEngine === 'browser';
  el.engineOpenAiRadio.checked = effectiveEngine === 'openai';
  el.engineOpenAiRadio.disabled = !keySaved;

  el.browserCard.classList.toggle('selected', effectiveEngine === 'browser');
  el.openaiCard.classList.toggle('selected', effectiveEngine === 'openai');
  el.openaiCard.classList.toggle('disabled', !keySaved);

  el.openaiRadioDesc.textContent = keySaved
    ? 'Uses a single natural OpenAI voice (Coral) for clear sentence reading.'
    : 'Uses a single natural OpenAI voice (Coral). Add and verify an OpenAI API key below to enable.';

  if (effectiveEngine === 'openai') {
    el.activeEnginePill.textContent = 'OpenAI Voice (Coral) Active';
    el.activeEnginePill.className = 'status-pill openai';
  } else {
    el.activeEnginePill.textContent = 'Built-in Voice Active';
    el.activeEnginePill.className = 'status-pill';
  }

  el.removeKeyBtn.disabled = !keySaved;

  el.canvasOcrToggle.disabled = !keySaved;
  el.canvasOcrToggle.checked = Boolean(keySaved && settings.canvasOcrFallback);
  el.canvasOcrRow.classList.toggle('disabled', !keySaved);
  el.canvasOcrDesc.textContent = keySaved
    ? 'Only runs when normal slide text extraction finds no text. Sends a cropped image of the active slide to OpenAI to transcribe visible words verbatim.'
    : 'Add an OpenAI API key above to enable visual slide text extraction for canvas/image slides.';
}

async function handleVoiceEngineChange(engine) {
  hideAlert();
  if (engine === 'openai' && !hasOpenAiKey(settings)) {
    renderState();
    showAlert('Save and verify your OpenAI API key first to use OpenAI Natural Voice.', 'info');
    el.openaiKeyInput.focus();
    return;
  }

  if (engine === 'openai' && !(await hasOpenAiHostPermission())) {
    const granted = await requestOpenAiHostPermission();
    if (!granted) {
      renderState();
      showAlert('Permission to contact api.openai.com is required to use OpenAI voice.', 'error');
      return;
    }
  }

  settings = await saveSettings({ voiceEngine: engine });
  renderState();
}

async function handleSaveAndVerifyKey() {
  hideAlert();
  const key = el.openaiKeyInput.value.trim();
  if (!key) {
    showAlert('Enter an OpenAI API key (starting with sk-...).', 'error');
    el.openaiKeyInput.focus();
    return;
  }

  el.saveKeyBtn.disabled = true;
  el.saveKeyBtn.textContent = 'Verifying…';

  try {
    const granted = await requestOpenAiHostPermission();
    if (!granted) {
      throw new Error('Browser permission for api.openai.com was denied.');
    }

    await validateOpenAiApiKey(key);

    const hadKeyBefore = hasOpenAiKey(settings);
    clearTtsAudioCache();
    clearOcrCache();

    settings = await saveSettings({
      openaiApiKey: key,
      voiceEngine: hadKeyBefore ? settings.voiceEngine : 'openai',
    });

    renderState();
    showAlert('OpenAI API key verified and saved locally to this Chrome profile.', 'success');
  } catch (err) {
    showAlert(err?.message || 'Could not verify OpenAI API key.', 'error');
  } finally {
    el.saveKeyBtn.disabled = false;
    el.saveKeyBtn.textContent = 'Save & Verify Key';
  }
}

async function handleRemoveKey() {
  hideAlert();
  stopSpeech();
  clearTtsAudioCache();
  clearOcrCache();
  settings = await clearOpenAiKey();
  el.openaiKeyInput.value = '';
  el.openaiKeyInput.type = 'password';
  el.toggleKeyBtn.textContent = 'Show';
  renderState();
  showAlert('OpenAI API key removed. Switched back to Built-in Browser Voice.', 'info');
}

async function handleTestVoice() {
  hideAlert();
  if (isTestingVoice) {
    stopSpeech();
    isTestingVoice = false;
    el.testVoiceBtn.textContent = '▶ Test Voice';
    return;
  }

  const engine = getEffectiveVoiceEngine(settings);
  if (engine === 'openai' && !(await hasOpenAiHostPermission())) {
    const granted = await requestOpenAiHostPermission();
    if (!granted) {
      showAlert('Permission to contact api.openai.com is required.', 'error');
      return;
    }
  }

  isTestingVoice = true;
  el.testVoiceBtn.textContent = '⏹ Stop Test';

  try {
    await speakSentence('This is your default SlideVoice reading voice.', {
      engine,
      apiKey: settings.openaiApiKey,
      onStatusChange(status) {
        if (isTestingVoice) {
          el.testVoiceBtn.textContent = status.startsWith('Synthesizing') ? 'Synthesizing…' : '⏹ Stop Test';
        }
      },
    });
  } catch (err) {
    showAlert(err?.message || 'Voice preview failed.', 'error');
  } finally {
    isTestingVoice = false;
    el.testVoiceBtn.textContent = '▶ Test Voice';
  }
}

async function init() {
  settings = await loadSettings();
  el.openaiKeyInput.value = settings.openaiApiKey || '';
  renderState();

  if (!isStorageAvailable()) {
    showAlert(
      'Extension permissions updated: go to chrome://extensions and click Reload on SlideVoice to save settings.',
      'info'
    );
  }

  el.engineBrowserRadio.addEventListener('change', () => {
    if (el.engineBrowserRadio.checked) handleVoiceEngineChange('browser');
  });

  el.engineOpenAiRadio.addEventListener('change', () => {
    if (el.engineOpenAiRadio.checked) handleVoiceEngineChange('openai');
  });

  el.toggleKeyBtn.addEventListener('click', () => {
    const showing = el.openaiKeyInput.type === 'text';
    el.openaiKeyInput.type = showing ? 'password' : 'text';
    el.toggleKeyBtn.textContent = showing ? 'Show' : 'Hide';
  });

  el.saveKeyBtn.addEventListener('click', handleSaveAndVerifyKey);
  el.removeKeyBtn.addEventListener('click', handleRemoveKey);
  el.testVoiceBtn.addEventListener('click', handleTestVoice);

  el.canvasOcrToggle.addEventListener('change', async () => {
    hideAlert();
    if (!hasOpenAiKey(settings)) {
      el.canvasOcrToggle.checked = false;
      showAlert('Save an OpenAI API key first to enable visual slide fallback.', 'info');
      return;
    }
    const enabled = el.canvasOcrToggle.checked;
    settings = await saveSettings({
      canvasOcrFallback: enabled,
      ocrPrivacyAccepted: enabled ? true : settings.ocrPrivacyAccepted,
    });
    renderState();
    showAlert(
      enabled
        ? 'Visual slide fallback enabled for canvas/image slides without selectable text.'
        : 'Visual slide fallback disabled.',
      'success'
    );
  });

  window.addEventListener('pagehide', () => stopSpeech());
}

init();

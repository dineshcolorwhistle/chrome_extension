/**
 * Shared SlideVoice Settings UI & Controller.
 * Mounted inside the Side Panel (primary in-panel view) and in settings/settings.html (Options tab).
 */
import {
  checkBackendHealth,
  cloneVoiceSample,
  deleteClonedVoice,
  fetchMyStatus,
  fetchVoices,
  hasBackendHostPermission,
  requestBackendHostPermission,
} from './backend-client.js';
import { clearOcrCache } from './ocr-client.js';
import {
  DEFAULT_BACKEND_VOICE,
  getEffectiveVoiceEngine,
  isBackendMode,
  isStorageAvailable,
  loadSettings,
  normalizeBackendUrl,
  normalizePlaybackSpeed,
  saveSettings,
} from './storage.js';
import { clearTtsAudioCache, speakSentence, stopSpeech } from './tts-client.js';
import { audioBlobTo24kWav } from './wav-encoder.js';

function getSettingsMarkup() {
  return `
    <div class="sv-alert hidden" data-sv="statusAlert" role="status">
      <span data-sv="statusAlertText"></span>
      <button type="button" class="sv-alert-close" data-sv="dismissAlertBtn" aria-label="Dismiss message">✕</button>
    </div>

    <!-- 1. Narrator Mode -->
    <section class="sv-card">
      <div class="sv-card-head">
        <div>
          <h2>Narrator Mode</h2>
          <p class="sv-sub">Free offline browser voice, or SlideVoice Backend for AI &amp; cloned voices.</p>
        </div>
        <button data-sv="testVoiceBtn" class="sv-btn-secondary sv-btn-sm" type="button">▶ Test Voice</button>
      </div>

      <div class="sv-radio-stack" role="radiogroup" aria-label="Narrator Voice Mode">
        <label class="sv-radio-card" data-sv="browserCard">
          <input type="radio" name="svVoiceEngine" value="browser" data-sv="engineBrowserRadio" checked />
          <div class="sv-radio-body">
            <div class="sv-radio-title">
              <span>Built-in Browser Voice</span>
              <span class="sv-tag sv-tag-free">Free • Offline</span>
            </div>
            <p class="sv-radio-desc">Instant playback with Chrome's default voice. No server or account needed.</p>
          </div>
        </label>

        <label class="sv-radio-card" data-sv="backendCard">
          <input type="radio" name="svVoiceEngine" value="backend" data-sv="engineBackendRadio" />
          <div class="sv-radio-body">
            <div class="sv-radio-title">
              <span>SlideVoice Backend</span>
              <span class="sv-tag">Natural + Cloned</span>
            </div>
            <p class="sv-radio-desc">Uses OpenAI voices, Fish Audio voice cloning, caching, and Vision OCR via your server.</p>
          </div>
        </label>
      </div>
    </section>

    <!-- 2. Backend Connection & Voice -->
    <section class="sv-card">
      <div class="sv-card-head">
        <div>
          <h2>Backend &amp; Voice</h2>
          <p class="sv-sub">Connect to your backend and pick a preset or cloned voice.</p>
        </div>
        <span class="sv-tag" data-sv="backendStatusBadge">Not checked</span>
      </div>

      <div class="sv-field-group">
        <label for="svBackendUrlInput">Backend API URL</label>
        <div class="sv-input-row">
          <input
            id="svBackendUrlInput"
            data-sv="backendUrlInput"
            type="url"
            class="sv-text-input"
            placeholder="http://localhost:8787"
            autocomplete="off"
            spellcheck="false"
          />
          <button data-sv="connectBackendBtn" class="sv-btn-primary" type="button">Connect</button>
        </div>
        <p class="sv-field-help" data-sv="backendMetaHelp">
          Local POC: <code>http://localhost:8787</code> • Production: <code>https://api.yourdomain.com</code>
        </p>
      </div>

      <div class="sv-two-col">
        <div class="sv-field-group">
          <label for="svVoiceSelect">Active Backend Voice</label>
          <div class="sv-input-row">
            <select id="svVoiceSelect" data-sv="voiceSelect" class="sv-text-input"></select>
            <button
              data-sv="deleteVoiceBtn"
              class="sv-btn-danger-outline"
              type="button"
              disabled
              title="Delete selected cloned voice"
            >Delete</button>
          </div>
        </div>

        <div class="sv-field-group">
          <label for="svSpeedSelect">Reading Speed</label>
          <select id="svSpeedSelect" data-sv="speedSelect" class="sv-text-input">
            <option value="0.75">0.75× (Slow)</option>
            <option value="0.9">0.90× (Relaxed)</option>
            <option value="1">1.00× (Normal)</option>
            <option value="1.15">1.15× (Brisk)</option>
            <option value="1.25">1.25× (Fast)</option>
            <option value="1.5">1.50× (Very Fast)</option>
          </select>
        </div>
      </div>

      <details class="sv-details" data-sv="authDetails">
        <summary>Production Auth Token (Optional for Local POC)</summary>
        <div class="sv-field-group sv-details-inner">
          <label for="svAuthTokenInput">Supabase Access Token (Bearer JWT)</label>
          <div class="sv-input-row">
            <input
              id="svAuthTokenInput"
              data-sv="authTokenInput"
              type="password"
              class="sv-text-input"
              placeholder="Paste JWT when AUTH_REQUIRED=true"
              autocomplete="off"
              spellcheck="false"
            />
            <button data-sv="toggleTokenBtn" class="sv-btn-secondary" type="button">Show</button>
            <button data-sv="saveTokenBtn" class="sv-btn-secondary" type="button">Save</button>
          </div>
          <p class="sv-field-help">Leave empty for local POC (<code>AUTH_REQUIRED=false</code>).</p>
        </div>
      </details>
    </section>

    <!-- 3. Train My Voice (Fish Audio Cloning) -->
    <section class="sv-card">
      <div>
        <h2>Train My Voice (Fish Audio)</h2>
        <p class="sv-sub">Record 30–60s of clear speech (3s–120s supported) or upload an audio file to clone a custom voice.</p>
      </div>

      <div class="sv-field-group">
        <label for="svCloneVoiceNameInput">Voice Name</label>
        <input
          id="svCloneVoiceNameInput"
          data-sv="cloneVoiceNameInput"
          type="text"
          class="sv-text-input"
          maxlength="80"
          placeholder="e.g. Client Presenter Voice"
          autocomplete="off"
        />
      </div>

      <div class="sv-sample-guide">
        <div class="sv-sample-guide-head">
          <strong>Suggested sample to read aloud</strong>
          <span class="sv-tag">~45–60s • Best quality</span>
        </div>
        <div class="sv-sample-script">
          <p>“Welcome to today’s presentation. Let’s walk through each slide clearly, one point at a time, so every detail is easy to follow.</p>
          <p>Over the past quarter, our team focused on three priorities: faster performance, simpler workflows, and reliable results across every project. Revenue grew by twenty-four percent, while average response times dropped from eighteen minutes to just under five. Those numbers show steady progress compared with last year’s baseline.</p>
          <p>So, what comes next? As we plan for the second half of the year, our goal isn’t just speed—it’s consistency, clarity, and thoughtful execution. Notice how each milestone builds on the last, connecting daily decisions with long-term value for our customers and partners.</p>
          <p>Take a brief moment to review the visual summary on screen, and feel free to pause whenever a new question comes up. Thank you for joining us today—now let’s explore the highlights together.”</p>
        </div>
        <p class="sv-sample-tip">
          Tip: Speak naturally in a quiet room at a steady pace. Even 30s works well, while 45–60s captures richer tone and cadence.
        </p>
      </div>

      <div class="sv-recorder-box">
        <div class="sv-btn-row">
          <button data-sv="recordBtn" class="sv-btn-secondary" type="button">🎙 Record Voice</button>
          <label class="sv-btn-secondary" for="svAudioFileInput">Upload File</label>
          <input id="svAudioFileInput" data-sv="audioFileInput" type="file" accept="audio/*" class="hidden" />
        </div>
        <span class="sv-record-status" data-sv="recordStatus">No audio sample selected (3s–120s required)</span>
        <div class="sv-mic-notice hidden" data-sv="micPermissionNotice">
          <p>Chrome requires granting microphone access in a full browser tab once before Side Panel recording works.</p>
          <div>
            <button data-sv="grantMicTabBtn" class="sv-btn-primary sv-btn-sm" type="button">Allow Microphone Access</button>
          </div>
        </div>
        <audio data-sv="samplePreviewAudio" class="sv-audio-preview hidden" controls></audio>
      </div>

      <label class="sv-toggle-row">
        <input type="checkbox" data-sv="consentCheckbox" />
        <div>
          <span class="sv-toggle-title">Voice Cloning Consent</span>
          <p class="sv-toggle-desc" data-sv="consentStatement">
            I confirm that this audio sample is my own voice or that I have explicit permission from the speaker to create and use this voice clone in SlideVoice.
          </p>
        </div>
      </label>

      <div class="sv-btn-row">
        <button data-sv="trainVoiceBtn" class="sv-btn-primary" type="button" disabled>Train &amp; Save Voice</button>
        <button data-sv="clearSampleBtn" class="sv-btn-secondary hidden" type="button">Clear Sample</button>
      </div>
    </section>

    <!-- 4. Visual Slide Text Fallback -->
    <section class="sv-card">
      <div>
        <h2>Visual Slide Text Fallback</h2>
        <p class="sv-sub">For Google Slides rendered as images or canvas without selectable text.</p>
      </div>

      <label class="sv-toggle-row" data-sv="canvasOcrRow">
        <input type="checkbox" data-sv="canvasOcrToggle" />
        <div>
          <span class="sv-toggle-title">Read text from canvas/image slides via Backend OCR</span>
          <p class="sv-toggle-desc" data-sv="canvasOcrDesc">
            Switch Narrator Mode to SlideVoice Backend above to enable visual slide OCR fallback.
          </p>
        </div>
      </label>
    </section>
  `;
}

export async function mountSettingsView(
  container,
  { isSidePanel = false, onStatusUpdate = null } = {}
) {
  container.classList.add('sv-settings-root');
  container.classList.toggle('sv-wide', !isSidePanel);
  container.innerHTML = getSettingsMarkup();

  const q = (name) => container.querySelector(`[data-sv="${name}"]`);
  const el = {
    statusAlert: q('statusAlert'),
    statusAlertText: q('statusAlertText'),
    dismissAlertBtn: q('dismissAlertBtn'),
    testVoiceBtn: q('testVoiceBtn'),
    browserCard: q('browserCard'),
    backendCard: q('backendCard'),
    engineBrowserRadio: q('engineBrowserRadio'),
    engineBackendRadio: q('engineBackendRadio'),
    backendStatusBadge: q('backendStatusBadge'),
    backendUrlInput: q('backendUrlInput'),
    connectBackendBtn: q('connectBackendBtn'),
    backendMetaHelp: q('backendMetaHelp'),
    voiceSelect: q('voiceSelect'),
    deleteVoiceBtn: q('deleteVoiceBtn'),
    speedSelect: q('speedSelect'),
    authDetails: q('authDetails'),
    authTokenInput: q('authTokenInput'),
    toggleTokenBtn: q('toggleTokenBtn'),
    saveTokenBtn: q('saveTokenBtn'),
    cloneVoiceNameInput: q('cloneVoiceNameInput'),
    recordBtn: q('recordBtn'),
    audioFileInput: q('audioFileInput'),
    recordStatus: q('recordStatus'),
    micPermissionNotice: q('micPermissionNotice'),
    grantMicTabBtn: q('grantMicTabBtn'),
    samplePreviewAudio: q('samplePreviewAudio'),
    consentCheckbox: q('consentCheckbox'),
    consentStatement: q('consentStatement'),
    trainVoiceBtn: q('trainVoiceBtn'),
    clearSampleBtn: q('clearSampleBtn'),
    canvasOcrRow: q('canvasOcrRow'),
    canvasOcrToggle: q('canvasOcrToggle'),
    canvasOcrDesc: q('canvasOcrDesc'),
  };

  let settings = await loadSettings();
  let voicesCatalog = [];
  let backendHealth = null;
  let backendAccount = null;
  let isTestingVoice = false;

  let mediaRecorder = null;
  let recordingStream = null;
  let recordedChunks = [];
  let recordTimerId = null;
  let recordStartMs = 0;
  let preparedWavBlob = null;
  let preparedDurationSec = 0;
  let preparedFileName = 'voice-sample.wav';
  let previewObjectUrl = null;
  let isTrainingVoice = false;

  function showAlert(message, type = 'info') {
    el.statusAlertText.textContent = message;
    el.statusAlert.className = `sv-alert ${type}`;
  }

  function hideAlert() {
    el.statusAlert.className = 'sv-alert hidden';
    el.statusAlertText.textContent = '';
  }

  function formatDuration(sec) {
    const whole = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(whole / 60)).padStart(2, '0');
    const s = String(whole % 60).padStart(2, '0');
    return `${m}:${s}`;
  }

  function getSelectedVoiceEntry() {
    return voicesCatalog.find((v) => v.id === settings?.selectedVoiceId) || null;
  }

  function populateVoiceSelect() {
    const select = el.voiceSelect;
    select.innerHTML = '';

    const cloned = voicesCatalog.filter((v) => v.isCloned);
    const presets = voicesCatalog.filter((v) => !v.isCloned);

    if (voicesCatalog.length === 0) {
      const opt = document.createElement('option');
      opt.value = settings?.selectedVoiceId || DEFAULT_BACKEND_VOICE;
      opt.textContent =
        settings?.selectedVoiceId === DEFAULT_BACKEND_VOICE
          ? 'Coral (Preset — click Connect to load all)'
          : `${settings?.selectedVoiceId} (Saved — click Connect)`;
      select.appendChild(opt);
      el.deleteVoiceBtn.disabled = true;
      return;
    }

    if (cloned.length > 0) {
      const grp = document.createElement('optgroup');
      grp.label = 'Your Cloned Voices (Fish Audio)';
      for (const v of cloned) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.desc ? `${v.name} — ${v.desc}` : v.name;
        grp.appendChild(opt);
      }
      select.appendChild(grp);
    }

    if (presets.length > 0) {
      const grp = document.createElement('optgroup');
      grp.label = 'Preset Voices';
      for (const v of presets) {
        const opt = document.createElement('option');
        opt.value = v.id;
        opt.textContent = v.desc ? `${v.name} — ${v.desc}` : v.name;
        grp.appendChild(opt);
      }
      select.appendChild(grp);
    }

    const targetId = settings?.selectedVoiceId || DEFAULT_BACKEND_VOICE;
    const exists = voicesCatalog.some((v) => v.id === targetId);
    select.value = exists ? targetId : voicesCatalog[0].id;
    if (!exists && voicesCatalog[0]) {
      saveSettings({ selectedVoiceId: voicesCatalog[0].id }).then((next) => {
        settings = next;
        renderState();
      });
    }

    const currentEntry = voicesCatalog.find((v) => v.id === select.value);
    el.deleteVoiceBtn.disabled = !currentEntry?.isCloned;
  }

  function updateCloneControlsState() {
    const hasName = Boolean(el.cloneVoiceNameInput.value.trim());
    const hasSample = Boolean(preparedWavBlob);
    const consented = Boolean(el.consentCheckbox.checked);
    el.trainVoiceBtn.disabled = isTrainingVoice || !(hasName && hasSample && consented);
    el.trainVoiceBtn.textContent = isTrainingVoice ? 'Training & Saving…' : 'Train & Save Voice';
    el.clearSampleBtn.classList.toggle('hidden', !hasSample || isTrainingVoice);
  }

  function renderBackendStatusSummary() {
    if (!backendHealth) {
      el.backendStatusBadge.textContent = 'Not checked';
      el.backendStatusBadge.className = 'sv-tag';
      return;
    }

    const cloningLabel = backendHealth.cloningProvider || 'local_only';
    const cloningState = backendHealth.cloningConfigured ? 'ready' : 'key missing';
    const openaiState = backendHealth.openaiConfigured ? 'OpenAI ready' : 'OpenAI key missing';
    const creditPart = backendAccount
      ? ` • Credits: ${backendAccount.creditsRemaining}/${backendAccount.creditsLimit}`
      : '';

    el.backendStatusBadge.textContent = backendHealth.ok ? 'Connected' : 'Issue';
    el.backendStatusBadge.className = backendHealth.ok ? 'sv-tag sv-tag-free' : 'sv-tag sv-tag-warn';
    el.backendMetaHelp.textContent = `${openaiState} • Cloning (${cloningLabel}): ${cloningState} • Storage: ${backendHealth.storageBackend}${creditPart}`;

    if (backendHealth.authRequired && !settings.authToken) {
      el.authDetails.open = true;
    }
  }

  function renderState() {
    const effectiveEngine = getEffectiveVoiceEngine(settings);
    const backendActive = isBackendMode(settings);

    el.engineBrowserRadio.checked = effectiveEngine === 'browser';
    el.engineBackendRadio.checked = effectiveEngine === 'backend';
    el.browserCard.classList.toggle('selected', effectiveEngine === 'browser');
    el.backendCard.classList.toggle('selected', effectiveEngine === 'backend');

    const voiceEntry = getSelectedVoiceEntry();
    const voiceLabel = voiceEntry ? voiceEntry.name : settings.selectedVoiceId;
    onStatusUpdate?.({ engine: effectiveEngine, voiceLabel });

    el.speedSelect.value = String(normalizePlaybackSpeed(settings.playbackSpeed));

    el.canvasOcrToggle.disabled = !backendActive;
    el.canvasOcrToggle.checked = Boolean(backendActive && settings.canvasOcrFallback);
    el.canvasOcrRow.classList.toggle('disabled', !backendActive);
    el.canvasOcrDesc.textContent = backendActive
      ? 'Runs when normal slide text extraction finds no text. Sends a cropped slide image to SlideVoice Backend to transcribe visible words verbatim.'
      : 'Switch Narrator Mode to SlideVoice Backend above to enable visual slide OCR fallback.';

    populateVoiceSelect();
    renderBackendStatusSummary();
    updateCloneControlsState();
  }

  async function syncBackend({ showSuccess = false } = {}) {
    const rawUrl = el.backendUrlInput.value.trim();
    const cleanUrl = normalizeBackendUrl(rawUrl);
    if (!cleanUrl) {
      throw new Error('Enter a valid Backend API URL (e.g. http://localhost:8787).');
    }

    if (!(await hasBackendHostPermission(cleanUrl))) {
      const granted = await requestBackendHostPermission(cleanUrl);
      if (!granted) {
        throw new Error(`Browser permission for ${cleanUrl} was denied.`);
      }
    }

    const health = await checkBackendHealth(cleanUrl);
    backendHealth = health;

    if (health.authRequired && !settings.authToken) {
      voicesCatalog = [];
      backendAccount = null;
      settings = await saveSettings({ backendUrl: cleanUrl });
      renderState();
      throw new Error('Backend requires authentication (AUTH_REQUIRED=true). Add a Bearer JWT token below.');
    }

    const [voices, me] = await Promise.all([
      fetchVoices(cleanUrl, settings.authToken),
      fetchMyStatus(cleanUrl, settings.authToken).catch(() => null),
    ]);

    voicesCatalog = voices;
    backendAccount = me;
    settings = await saveSettings({ backendUrl: cleanUrl });
    renderState();

    if (showSuccess) {
      const cloningNote =
        health.cloningProvider === 'fish_audio' && !health.cloningConfigured
          ? ' Note: FISH_AUDIO_API_KEY is still blank in backend .env.'
          : '';
      showAlert(
        `Connected to ${cleanUrl}. Loaded ${voices.length} voice(s).${cloningNote}`,
        health.cloningConfigured ? 'success' : 'info'
      );
    }
  }

  async function handleVoiceEngineChange(engine) {
    hideAlert();
    if (engine === 'backend') {
      const cleanUrl = normalizeBackendUrl(el.backendUrlInput.value.trim() || settings.backendUrl);
      if (!cleanUrl) {
        renderState();
        showAlert('Enter a valid Backend API URL first.', 'error');
        el.backendUrlInput.focus();
        return;
      }
      try {
        if (!(await hasBackendHostPermission(cleanUrl))) {
          const granted = await requestBackendHostPermission(cleanUrl);
          if (!granted) {
            renderState();
            showAlert(`Permission to access ${cleanUrl} is required for Backend mode.`, 'error');
            return;
          }
        }
        settings = await saveSettings({ voiceEngine: 'backend', backendUrl: cleanUrl });
        renderState();
        await syncBackend({ showSuccess: false });
      } catch (err) {
        showAlert(err?.message || 'Switched to Backend mode, but server check failed.', 'info');
      }
      return;
    }

    settings = await saveSettings({ voiceEngine: 'browser' });
    renderState();
  }

  async function handleConnectBackend() {
    hideAlert();
    el.connectBackendBtn.disabled = true;
    el.connectBackendBtn.textContent = 'Connecting…';
    try {
      await syncBackend({ showSuccess: true });
    } catch (err) {
      backendHealth = null;
      backendAccount = null;
      renderState();
      showAlert(err?.message || 'Could not connect to SlideVoice Backend.', 'error');
    } finally {
      el.connectBackendBtn.disabled = false;
      el.connectBackendBtn.textContent = 'Connect';
    }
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
    if (engine === 'backend' && !(await hasBackendHostPermission(settings.backendUrl))) {
      const granted = await requestBackendHostPermission(settings.backendUrl);
      if (!granted) {
        showAlert('Permission to contact the SlideVoice Backend is required.', 'error');
        return;
      }
    }

    isTestingVoice = true;
    el.testVoiceBtn.textContent = '⏹ Stop Test';

    try {
      await speakSentence('This is your active SlideVoice reading voice.', {
        engine,
        backendUrl: settings.backendUrl,
        authToken: settings.authToken,
        voiceId: settings.selectedVoiceId,
        speed: settings.playbackSpeed,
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

  function clearPreparedSample() {
    preparedWavBlob = null;
    preparedDurationSec = 0;
    preparedFileName = 'voice-sample.wav';
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      previewObjectUrl = null;
    }
    el.samplePreviewAudio.src = '';
    el.samplePreviewAudio.classList.add('hidden');
    el.audioFileInput.value = '';
    el.recordStatus.className = 'sv-record-status';
    el.recordStatus.textContent = 'No audio sample selected (3s–120s required)';
    updateCloneControlsState();
  }

  async function setPreparedSampleFromBlob(rawBlob, filename = 'voice-sample.wav') {
    el.recordStatus.className = 'sv-record-status';
    el.recordStatus.textContent = 'Converting audio to 24kHz WAV…';
    try {
      const { wavBlob, durationSec } = await audioBlobTo24kWav(rawBlob);
      if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
      }
      preparedWavBlob = wavBlob;
      preparedDurationSec = durationSec;
      preparedFileName = filename.replace(/\.[^.]+$/, '') + '.wav';
      previewObjectUrl = URL.createObjectURL(wavBlob);
      el.samplePreviewAudio.src = previewObjectUrl;
      el.samplePreviewAudio.classList.remove('hidden');
      el.recordStatus.textContent = `Ready: ${durationSec.toFixed(1)}s (24kHz WAV)`;
      updateCloneControlsState();
    } catch (err) {
      clearPreparedSample();
      showAlert(err?.message || 'Could not process audio sample.', 'error');
    }
  }

  function stopActiveRecordingTracks() {
    if (recordTimerId) {
      clearInterval(recordTimerId);
      recordTimerId = null;
    }
    if (recordingStream) {
      recordingStream.getTracks().forEach((t) => t.stop());
      recordingStream = null;
    }
  }

  async function handleToggleRecording() {
    hideAlert();
    el.micPermissionNotice.classList.add('hidden');

    if (mediaRecorder && mediaRecorder.state === 'recording') {
      mediaRecorder.stop();
      el.recordBtn.textContent = '🎙 Record Voice';
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showAlert('Microphone recording is unavailable in this view. Use "Upload File" instead.', 'error');
      return;
    }

    try {
      recordingStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          channelCount: 1,
        },
      });
    } catch (err) {
      const errName = String(err?.name || '');
      const errMsg = String(err?.message || '');
      if (
        isSidePanel &&
        (errName === 'NotAllowedError' ||
          errName === 'SecurityError' ||
          errMsg.toLowerCase().includes('dismissed'))
      ) {
        el.micPermissionNotice.classList.remove('hidden');
        return;
      }
      showAlert(err?.message || 'Microphone permission denied. Allow mic access or upload an audio file.', 'error');
      return;
    }

    recordedChunks = [];
    mediaRecorder = new MediaRecorder(recordingStream);
    mediaRecorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        recordedChunks.push(ev.data);
      }
    };
    mediaRecorder.onstop = async () => {
      const mimeType = mediaRecorder?.mimeType || 'audio/webm';
      stopActiveRecordingTracks();
      const rawBlob = new Blob(recordedChunks, { type: mimeType });
      mediaRecorder = null;
      await setPreparedSampleFromBlob(rawBlob, 'mic-recording.wav');
    };

    clearPreparedSample();
    recordStartMs = Date.now();
    el.recordBtn.textContent = '⏹ Stop Recording';
    el.recordStatus.className = 'sv-record-status recording';
    el.recordStatus.textContent = 'Recording 00:00…';

    recordTimerId = setInterval(() => {
      const elapsedSec = (Date.now() - recordStartMs) / 1000;
      el.recordStatus.textContent = `Recording ${formatDuration(elapsedSec)}…`;
      if (elapsedSec >= 115 && mediaRecorder?.state === 'recording') {
        mediaRecorder.stop();
        el.recordBtn.textContent = '🎙 Record Voice';
      }
    }, 250);

    mediaRecorder.start();
  }

  async function handleTrainVoice() {
    hideAlert();
    const voiceName = el.cloneVoiceNameInput.value.trim();
    if (!voiceName) {
      showAlert('Enter a name for the cloned voice.', 'error');
      el.cloneVoiceNameInput.focus();
      return;
    }
    if (!preparedWavBlob) {
      showAlert('Record or upload an audio sample (3s–120s) first.', 'error');
      return;
    }
    if (!el.consentCheckbox.checked) {
      showAlert('Confirm voice cloning consent before submitting.', 'error');
      return;
    }

    const cleanUrl = normalizeBackendUrl(el.backendUrlInput.value.trim() || settings.backendUrl);
    if (!cleanUrl) {
      showAlert('Enter a valid Backend API URL above first.', 'error');
      return;
    }

    if (!(await hasBackendHostPermission(cleanUrl))) {
      const granted = await requestBackendHostPermission(cleanUrl);
      if (!granted) {
        showAlert(`Browser permission for ${cleanUrl} was denied.`, 'error');
        return;
      }
    }

    isTrainingVoice = true;
    updateCloneControlsState();

    try {
      const res = await cloneVoiceSample(cleanUrl, settings.authToken, {
        name: voiceName,
        consentConfirmed: true,
        consentText: el.consentStatement.textContent.trim(),
        wavBlob: preparedWavBlob,
        filename: preparedFileName,
      });

      clearTtsAudioCache();
      settings = await saveSettings({
        voiceEngine: 'backend',
        backendUrl: cleanUrl,
        selectedVoiceId: res.voiceId,
      });

      el.cloneVoiceNameInput.value = '';
      el.consentCheckbox.checked = false;
      clearPreparedSample();

      await syncBackend({ showSuccess: false });
      showAlert(
        `Voice "${res.name}" trained via ${res.provider} (${preparedDurationSec.toFixed(1)}s) and selected as active voice.`,
        'success'
      );
    } catch (err) {
      showAlert(err?.message || 'Voice cloning failed.', 'error');
    } finally {
      isTrainingVoice = false;
      updateCloneControlsState();
    }
  }

  async function handleDeleteSelectedVoice() {
    hideAlert();
    const entry = getSelectedVoiceEntry();
    if (!entry?.isCloned) return;

    el.deleteVoiceBtn.disabled = true;
    try {
      await deleteClonedVoice(settings.backendUrl, settings.authToken, entry.id);
      clearTtsAudioCache();
      settings = await saveSettings({ selectedVoiceId: DEFAULT_BACKEND_VOICE });
      await syncBackend({ showSuccess: false });
      showAlert(`Deleted cloned voice "${entry.name}".`, 'info');
    } catch (err) {
      showAlert(err?.message || 'Could not delete cloned voice.', 'error');
    } finally {
      renderState();
    }
  }

  el.backendUrlInput.value = settings.backendUrl;
  el.authTokenInput.value = settings.authToken || '';
  renderState();

  if (!isStorageAvailable()) {
    showAlert(
      'Extension permissions updated: go to chrome://extensions and click Reload on SlideVoice to save settings.',
      'info'
    );
  }

  el.dismissAlertBtn.addEventListener('click', hideAlert);
  el.engineBrowserRadio.addEventListener('change', () => {
    if (el.engineBrowserRadio.checked) handleVoiceEngineChange('browser');
  });
  el.engineBackendRadio.addEventListener('change', () => {
    if (el.engineBackendRadio.checked) handleVoiceEngineChange('backend');
  });

  el.connectBackendBtn.addEventListener('click', handleConnectBackend);
  el.testVoiceBtn.addEventListener('click', handleTestVoice);

  el.voiceSelect.addEventListener('change', async () => {
    stopSpeech();
    settings = await saveSettings({ selectedVoiceId: el.voiceSelect.value });
    renderState();
  });

  el.speedSelect.addEventListener('change', async () => {
    stopSpeech();
    settings = await saveSettings({ playbackSpeed: Number(el.speedSelect.value) });
    renderState();
  });

  el.deleteVoiceBtn.addEventListener('click', handleDeleteSelectedVoice);

  el.toggleTokenBtn.addEventListener('click', () => {
    const showing = el.authTokenInput.type === 'text';
    el.authTokenInput.type = showing ? 'password' : 'text';
    el.toggleTokenBtn.textContent = showing ? 'Show' : 'Hide';
  });

  el.saveTokenBtn.addEventListener('click', async () => {
    hideAlert();
    clearTtsAudioCache();
    clearOcrCache();
    settings = await saveSettings({ authToken: el.authTokenInput.value.trim() });
    showAlert(settings.authToken ? 'Bearer token saved locally.' : 'Bearer token cleared.', 'info');
    try {
      await syncBackend({ showSuccess: false });
    } catch (err) {
      showAlert(err?.message || 'Token saved, but backend sync failed.', 'error');
    }
  });

  el.recordBtn.addEventListener('click', handleToggleRecording);
  el.grantMicTabBtn.addEventListener('click', () => {
    const url = chrome.runtime.getURL('settings/settings.html?grantMic=1');
    chrome.tabs?.create?.({ url });
  });

  el.audioFileInput.addEventListener('change', async () => {
    hideAlert();
    const file = el.audioFileInput.files?.[0];
    if (!file) return;
    await setPreparedSampleFromBlob(file, file.name);
  });
  el.clearSampleBtn.addEventListener('click', clearPreparedSample);
  el.cloneVoiceNameInput.addEventListener('input', updateCloneControlsState);
  el.consentCheckbox.addEventListener('change', updateCloneControlsState);
  el.trainVoiceBtn.addEventListener('click', handleTrainVoice);

  el.canvasOcrToggle.addEventListener('change', async () => {
    hideAlert();
    if (!isBackendMode(settings)) {
      el.canvasOcrToggle.checked = false;
      showAlert('Switch Narrator Mode to SlideVoice Backend first to enable visual slide OCR.', 'info');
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
        ? 'Visual slide fallback enabled via Backend Vision OCR.'
        : 'Visual slide fallback disabled.',
      'success'
    );
  });

  if (await hasBackendHostPermission(settings.backendUrl)) {
    syncBackend({ showSuccess: false }).catch(() => {
      // Backend might be offline while user opens settings; stay quiet until user clicks Connect
    });
  }

  return {
    async refresh() {
      settings = await loadSettings();
      el.backendUrlInput.value = settings.backendUrl;
      el.authTokenInput.value = settings.authToken || '';
      el.micPermissionNotice.classList.add('hidden');
      renderState();
      if (await hasBackendHostPermission(settings.backendUrl)) {
        syncBackend({ showSuccess: false }).catch(() => {});
      }
    },
    stopPendingMedia() {
      if (isTestingVoice) {
        stopSpeech();
        isTestingVoice = false;
        el.testVoiceBtn.textContent = '▶ Test Voice';
      }
      if (mediaRecorder?.state === 'recording') {
        mediaRecorder.stop();
        el.recordBtn.textContent = '🎙 Record Voice';
      }
      stopActiveRecordingTracks();
    },
  };
}

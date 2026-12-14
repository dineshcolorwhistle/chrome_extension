/**
 * SlideVoice "Train My Voice" Enrollment Controller
 * Runs in a full extension tab so Chrome MV3 microphone permissions work reliably.
 * Encodes microphone or uploaded audio to clean 24kHz 16-bit PCM WAV before saving/uploading.
 */
import { convertAudioBlobToWav } from '../lib/audio-utils.js';
import { registerTrainedVoice } from '../lib/api-client.js';
import { loadSettings, saveSettings } from '../lib/storage.js';
import { deleteLocalVoice, listLocalVoices } from '../lib/voice-db.js';

const MIN_DURATION_SEC = 10;

const el = {
  connectionModePill: document.getElementById('connectionModePill'),
  statusAlert: document.getElementById('statusAlert'),
  readingPromptText: document.getElementById('readingPromptText'),
  recordBtn: document.getElementById('recordBtn'),
  recordTimer: document.getElementById('recordTimer'),
  audioFileInput: document.getElementById('audioFileInput'),
  previewArea: document.getElementById('previewArea'),
  sampleSummary: document.getElementById('sampleSummary'),
  sampleMeta: document.getElementById('sampleMeta'),
  samplePlayer: document.getElementById('samplePlayer'),
  voiceNameInput: document.getElementById('voiceNameInput'),
  consentCheckbox: document.getElementById('consentCheckbox'),
  saveVoiceBtn: document.getElementById('saveVoiceBtn'),
  refreshVoicesBtn: document.getElementById('refreshVoicesBtn'),
  voicesList: document.getElementById('voicesList'),
};

let settings = null;
let mediaRecorder = null;
let mediaStream = null;
let recordedChunks = [];
let timerInterval = null;
let elapsedSeconds = 0;

let preparedWavBlob = null;
let preparedDurationSec = 0;
let previewObjectUrl = null;

function showAlert(message, type = 'warning') {
  el.statusAlert.textContent = message;
  el.statusAlert.className = `alert ${type}`;
}

function hideAlert() {
  el.statusAlert.className = 'alert hidden';
  el.statusAlert.textContent = '';
}

function formatTimer(secs) {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function updateSaveState() {
  const validSample = Boolean(preparedWavBlob && preparedDurationSec >= MIN_DURATION_SEC);
  const hasName = Boolean(el.voiceNameInput.value.trim());
  const hasConsent = el.consentCheckbox.checked;
  el.saveVoiceBtn.disabled = !(validSample && hasName && hasConsent);
}

function setPreparedSample(wavBlob, durationSec, label) {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
  }
  preparedWavBlob = wavBlob;
  preparedDurationSec = durationSec;
  previewObjectUrl = URL.createObjectURL(wavBlob);

  el.samplePlayer.src = previewObjectUrl;
  el.sampleSummary.textContent = label;
  const kb = Math.round(wavBlob.size / 1024);
  el.sampleMeta.textContent = `${durationSec.toFixed(1)}s • 24kHz WAV (${kb} KB)`;
  el.previewArea.classList.remove('hidden');

  if (durationSec < MIN_DURATION_SEC) {
    showAlert(
      `Sample is ${durationSec.toFixed(1)}s. Please record or upload at least ${MIN_DURATION_SEC} seconds for reliable voice cloning.`,
      'error'
    );
  } else {
    hideAlert();
  }
  updateSaveState();
}

function stopRecordingStream() {
  clearInterval(timerInterval);
  timerInterval = null;
  if (mediaStream) {
    mediaStream.getTracks().forEach((t) => t.stop());
    mediaStream = null;
  }
  el.recordBtn.textContent = '🎙 Start Recording';
  el.recordBtn.classList.remove('recording');
  el.recordTimer.classList.remove('recording');
}

async function toggleRecording() {
  hideAlert();

  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }

  try {
    // Request mic synchronously inside click handler
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    showAlert(
      `Microphone access was blocked or unavailable: ${err.message}. You can allow microphone access in Chrome site settings or upload an audio file instead.`,
      'error'
    );
    return;
  }

  recordedChunks = [];
  elapsedSeconds = 0;
  el.recordTimer.textContent = '00:00';
  el.recordTimer.classList.add('recording');
  el.recordBtn.textContent = '⏹ Stop Recording';
  el.recordBtn.classList.add('recording');

  mediaRecorder = new MediaRecorder(mediaStream);
  mediaRecorder.ondataavailable = (e) => {
    if (e.data?.size > 0) recordedChunks.push(e.data);
  };
  mediaRecorder.onstop = async () => {
    stopRecordingStream();
    try {
      const rawBlob = new Blob(recordedChunks, {
        type: mediaRecorder?.mimeType || 'audio/webm',
      });
      showAlert('Normalizing recorded sample to 24kHz WAV…', 'warning');
      const { wavBlob, durationSec } = await convertAudioBlobToWav(rawBlob, 24000);
      setPreparedSample(wavBlob, durationSec, 'Recorded microphone sample');
    } catch (err) {
      showAlert(`Could not process recording: ${err.message}`, 'error');
    }
  };

  mediaRecorder.start(250);
  timerInterval = setInterval(() => {
    elapsedSeconds += 1;
    el.recordTimer.textContent = formatTimer(elapsedSeconds);
  }, 1000);
}

async function handleFileUpload(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  hideAlert();
  try {
    showAlert(`Converting "${file.name}" to 24kHz WAV…`, 'warning');
    const { wavBlob, durationSec } = await convertAudioBlobToWav(file, 24000);
    setPreparedSample(wavBlob, durationSec, `Uploaded: ${file.name}`);
  } catch (err) {
    showAlert(`Could not read audio file: ${err.message}`, 'error');
  } finally {
    el.audioFileInput.value = '';
  }
}

async function renderConnectionBanner() {
  if (settings.cloningUrl?.trim()) {
    el.connectionModePill.textContent = `Cloning POC URL: ${settings.cloningUrl.trim()}`;
  } else if (settings.backendUrl?.trim()) {
    el.connectionModePill.textContent = `Backend: ${settings.backendUrl.trim()}`;
  } else {
    el.connectionModePill.textContent = 'Local Browser Storage Mode';
  }
}

async function renderVoicesList() {
  const voices = await listLocalVoices();
  el.voicesList.innerHTML = '';

  if (voices.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent =
      'No custom voices yet. Record or upload a 15–30s sample on the left to get started.';
    el.voicesList.appendChild(empty);
    return;
  }

  for (const voice of voices) {
    const item = document.createElement('div');
    item.className = 'voice-item';

    const top = document.createElement('div');
    top.className = 'voice-item-top';

    const titleWrap = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = voice.name;
    const meta = document.createElement('div');
    meta.className = 'voice-item-meta';
    const syncLabel = voice.remoteVoiceId
      ? `Synced (${voice.remoteProvider || 'backend'})`
      : 'Local sample ready';
    meta.textContent = `${(voice.durationSec || 0).toFixed(1)}s • ${syncLabel}`;
    titleWrap.appendChild(title);
    titleWrap.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'voice-item-actions';

    const useBtn = document.createElement('button');
    useBtn.type = 'button';
    useBtn.className = 'btn-primary-sm';
    useBtn.textContent = 'Use Voice';
    useBtn.addEventListener('click', async () => {
      settings = await saveSettings({
        provider: 'cloned',
        selectedVoice: { cloned: voice.id },
      });
      await chrome.runtime.sendMessage({ type: 'NOTIFY_VOICES_UPDATED' }).catch(() => {});
      showAlert(`"${voice.name}" selected as your active voice in the Side Panel!`, 'success');
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'btn-danger-sm';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', async () => {
      await deleteLocalVoice(voice.id);
      if (voice.remoteVoiceId && settings.backendUrl?.trim()) {
        const headers = {};
        if (settings.backendToken?.trim()) {
          headers.Authorization = `Bearer ${settings.backendToken.trim()}`;
        }
        fetch(
          `${settings.backendUrl.trim().replace(/\/+$/, '')}/api/voices/${encodeURIComponent(voice.remoteVoiceId)}`,
          { method: 'DELETE', headers }
        ).catch(() => {});
      }
      await chrome.runtime.sendMessage({ type: 'NOTIFY_VOICES_UPDATED' }).catch(() => {});
      await renderVoicesList();
    });

    actions.appendChild(useBtn);
    actions.appendChild(delBtn);

    top.appendChild(titleWrap);
    top.appendChild(actions);
    item.appendChild(top);

    if (voice.wavBlob) {
      const audio = document.createElement('audio');
      audio.controls = true;
      audio.src = URL.createObjectURL(voice.wavBlob);
      item.appendChild(audio);
    }

    el.voicesList.appendChild(item);
  }
}

async function handleSaveVoice() {
  const name = el.voiceNameInput.value.trim();
  if (!name || !preparedWavBlob || !el.consentCheckbox.checked) return;

  el.saveVoiceBtn.disabled = true;
  el.saveVoiceBtn.textContent = 'Saving…';

  try {
    const { record, syncWarning } = await registerTrainedVoice({
      name,
      consentConfirmed: true,
      consentText: el.readingPromptText.textContent.trim(),
      wavBlob: preparedWavBlob,
      durationSec: preparedDurationSec,
      settings,
    });

    settings = await saveSettings({
      provider: 'cloned',
      selectedVoice: { cloned: record.id },
    });
    await chrome.runtime.sendMessage({ type: 'NOTIFY_VOICES_UPDATED' }).catch(() => {});

    el.voiceNameInput.value = '';
    el.consentCheckbox.checked = false;
    preparedWavBlob = null;
    preparedDurationSec = 0;
    el.previewArea.classList.add('hidden');

    if (syncWarning) {
      showAlert(`Saved "${record.name}". ${syncWarning}`, 'warning');
    } else {
      showAlert(`Saved and synced "${record.name}"! Open the Side Panel to narrate with your voice.`, 'success');
    }

    await renderVoicesList();
  } catch (err) {
    showAlert(`Failed to save voice: ${err.message}`, 'error');
  } finally {
    el.saveVoiceBtn.textContent = 'Save Trained Voice';
    updateSaveState();
  }
}

async function init() {
  settings = await loadSettings();
  await renderConnectionBanner();
  await renderVoicesList();

  el.recordBtn.addEventListener('click', toggleRecording);
  el.audioFileInput.addEventListener('change', handleFileUpload);
  el.voiceNameInput.addEventListener('input', updateSaveState);
  el.consentCheckbox.addEventListener('change', updateSaveState);
  el.saveVoiceBtn.addEventListener('click', handleSaveVoice);
  el.refreshVoicesBtn.addEventListener('click', async () => {
    settings = await loadSettings();
    await renderConnectionBanner();
    await renderVoicesList();
  });
}

init();

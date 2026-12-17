/**
 * SlideVoice Options Tab Controller.
 * Reuses the shared Settings view module and supports one-time microphone permission setup (?grantMic=1).
 */
import { mountSettingsView } from '../lib/settings-view.js';

const el = {
  activeEnginePill: document.getElementById('activeEnginePill'),
  micHelperCard: document.getElementById('micHelperCard'),
  enableMicBtn: document.getElementById('enableMicBtn'),
  micHelperStatus: document.getElementById('micHelperStatus'),
  settingsMount: document.getElementById('settingsMount'),
};

function updateStatusPill({ engine, voiceLabel }) {
  if (engine === 'backend') {
    el.activeEnginePill.textContent = `Backend Active • ${voiceLabel}`;
    el.activeEnginePill.className = 'status-pill backend';
  } else {
    el.activeEnginePill.textContent = 'Built-in Voice Active';
    el.activeEnginePill.className = 'status-pill';
  }
}

async function handleGrantMicPermission() {
  el.enableMicBtn.disabled = true;
  el.micHelperStatus.textContent = 'Waiting for browser permission…';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    el.micHelperStatus.textContent = 'Microphone enabled! Returning to SlideVoice Side Panel…';
    setTimeout(() => {
      window.close();
    }, 900);
  } catch (err) {
    el.micHelperStatus.textContent = err?.message || 'Microphone permission was not granted.';
    el.enableMicBtn.disabled = false;
  }
}

async function init() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('grantMic') === '1') {
    el.micHelperCard.classList.remove('hidden');
    el.enableMicBtn.addEventListener('click', handleGrantMicPermission);
  }

  const controller = await mountSettingsView(el.settingsMount, {
    isSidePanel: false,
    onStatusUpdate: updateStatusPill,
  });

  window.addEventListener('pagehide', () => {
    controller.stopPendingMedia();
  });
}

init();

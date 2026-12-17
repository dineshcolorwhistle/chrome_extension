/**
 * Local settings storage wrapper (chrome.storage.local).
 * Implements 2-Mode Hybrid configuration ('browser' vs 'backend') without BYOK OpenAI keys.
 */

export const SETTINGS_STORAGE_KEY = 'slidevoice_settings';
export const DEFAULT_BACKEND_URL = 'http://localhost:8787';
export const DEFAULT_BACKEND_VOICE = 'openai:coral';

export const DEFAULT_SETTINGS = Object.freeze({
  voiceEngine: 'browser', // 'browser' | 'backend'
  backendUrl: DEFAULT_BACKEND_URL,
  selectedVoiceId: DEFAULT_BACKEND_VOICE,
  playbackSpeed: 1.0,
  canvasOcrFallback: false,
  ocrPrivacyAccepted: false,
  authToken: '',
});

export function normalizeBackendUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return '';
    }
    return parsed.origin + parsed.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

export function normalizePlaybackSpeed(rawSpeed) {
  const num = Number(rawSpeed);
  if (!Number.isFinite(num)) return 1.0;
  return Math.round(Math.max(0.5, Math.min(2.0, num)) * 100) / 100;
}

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const backendUrl = normalizeBackendUrl(src.backendUrl || DEFAULT_BACKEND_URL) || DEFAULT_BACKEND_URL;
  const selectedVoiceId =
    typeof src.selectedVoiceId === 'string' && src.selectedVoiceId.trim()
      ? src.selectedVoiceId.trim()
      : DEFAULT_BACKEND_VOICE;
  const voiceEngine = src.voiceEngine === 'backend' ? 'backend' : 'browser';
  const playbackSpeed = normalizePlaybackSpeed(src.playbackSpeed);
  const canvasOcrFallback = Boolean(src.canvasOcrFallback && voiceEngine === 'backend');
  const ocrPrivacyAccepted = Boolean(src.ocrPrivacyAccepted);
  const authToken = typeof src.authToken === 'string' ? src.authToken.trim() : '';

  return {
    voiceEngine,
    backendUrl,
    selectedVoiceId,
    playbackSpeed,
    canvasOcrFallback,
    ocrPrivacyAccepted,
    authToken,
  };
}

export function isBackendMode(settings) {
  return settings?.voiceEngine === 'backend' && Boolean(normalizeBackendUrl(settings?.backendUrl));
}

export function getEffectiveVoiceEngine(settings) {
  return isBackendMode(settings) ? 'backend' : 'browser';
}

export function isStorageAvailable() {
  return Boolean(chrome?.storage?.local);
}

export async function loadSettings() {
  if (!isStorageAvailable()) {
    return { ...DEFAULT_SETTINGS };
  }
  const stored = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  return normalizeSettings(stored?.[SETTINGS_STORAGE_KEY]);
}

export async function saveSettings(patch) {
  if (!isStorageAvailable()) {
    throw new Error('Extension storage is unavailable. Click Reload on SlideVoice in chrome://extensions.');
  }
  const current = await loadSettings();
  const next = normalizeSettings({
    ...current,
    ...(patch && typeof patch === 'object' ? patch : {}),
  });
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: next });
  return next;
}

export function onSettingsChanged(listener) {
  if (!chrome?.storage?.onChanged) return () => {};
  const handler = (changes, areaName) => {
    if (areaName !== 'local' || !changes[SETTINGS_STORAGE_KEY]) return;
    listener(normalizeSettings(changes[SETTINGS_STORAGE_KEY].newValue));
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}

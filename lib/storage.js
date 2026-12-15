/**
 * Local-only settings storage wrapper (chrome.storage.local).
 * Keeps user credentials and preferences isolated to the current Chrome profile.
 */

export const SETTINGS_STORAGE_KEY = 'slidevoice_settings';

export const DEFAULT_SETTINGS = Object.freeze({
  voiceEngine: 'browser', // 'browser' | 'openai'
  openaiApiKey: '',
  canvasOcrFallback: false,
  ocrPrivacyAccepted: false,
});

export function normalizeSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const openaiApiKey = typeof src.openaiApiKey === 'string' ? src.openaiApiKey.trim() : '';
  const voiceEngine = src.voiceEngine === 'openai' && openaiApiKey ? 'openai' : 'browser';
  const canvasOcrFallback = Boolean(src.canvasOcrFallback && openaiApiKey);
  const ocrPrivacyAccepted = Boolean(src.ocrPrivacyAccepted);

  return {
    voiceEngine,
    openaiApiKey,
    canvasOcrFallback,
    ocrPrivacyAccepted,
  };
}

export function hasOpenAiKey(settings) {
  return Boolean(settings?.openaiApiKey?.trim());
}

export function getEffectiveVoiceEngine(settings) {
  return settings?.voiceEngine === 'openai' && hasOpenAiKey(settings) ? 'openai' : 'browser';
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

export async function clearOpenAiKey() {
  return saveSettings({
    openaiApiKey: '',
    voiceEngine: 'browser',
    canvasOcrFallback: false,
  });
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

/**
 * Persistent settings & public consent storage wrapper (chrome.storage.local)
 */

export const DEFAULT_SETTINGS = {
  provider: 'openai', // 'openai' | 'backend' | 'cloned' | 'browser'
  selectedVoice: {
    openai: 'coral',
    backend: '',
    cloned: '',
    browser: '',
  },
  // OpenAI Direct (POC mode using user's paid OpenAI key)
  openaiApiKey: '',
  openaiVisionModel: 'gpt-4o-mini',
  openaiAudioModel: 'gpt-audio-mini',

  // Public Hostinger FastAPI + Supabase Backend mode
  backendUrl: 'http://localhost:8787',
  backendToken: '',
  backendUserEmail: '',

  // Optional standalone POC cloning server URL (e.g., Google Colab / local Qwen3-TTS FastAPI)
  cloningUrl: '',

  // Narration & playback preferences
  narrationStyle: 'Clear, natural, engaging presenter tone',
  includeImages: true,
  includeNotes: false,
  autoAdvance: true,
  speed: 1,

  // Public privacy disclosure acknowledgment
  privacyConsentAccepted: false,
};

export async function loadSettings() {
  const stored = await chrome.storage.local.get('slidevoice_settings');
  const raw = stored?.slidevoice_settings || {};
  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    selectedVoice: {
      ...DEFAULT_SETTINGS.selectedVoice,
      ...(raw.selectedVoice || {}),
    },
  };
}

export async function saveSettings(patch) {
  const current = await loadSettings();
  const next = {
    ...current,
    ...patch,
    selectedVoice: {
      ...current.selectedVoice,
      ...(patch.selectedVoice || {}),
    },
  };
  await chrome.storage.local.set({ slidevoice_settings: next });
  return next;
}

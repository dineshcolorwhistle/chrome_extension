/**
 * Unified Vision + TTS + Voice Cloning API Client
 * Supports:
 * 1. OpenAI Direct (POC mode with Paid OpenAI account: Vision + Chat Completions Audio / TTS)
 * 2. Backend API (Public Hostinger FastAPI + Supabase mode)
 * 3. My Trained Voice (Custom cloned voices via Hostinger Backend or Colab/Local Cloning URL)
 * 4. Browser Built-in (chrome.tts offline free tier)
 */
import { base64ToBlob } from './audio-utils.js';
import { buildSlideNarrationPrompt, buildWebpageNarrationPrompt } from './prompts.js';
import { getLocalVoice, listLocalVoices, saveLocalVoice } from './voice-db.js';

export const OPENAI_VOICES = [
  { id: 'coral', name: 'Coral', desc: 'Warm & natural' },
  { id: 'alloy', name: 'Alloy', desc: 'Balanced & neutral' },
  { id: 'ash', name: 'Ash', desc: 'Calm & articulate' },
  { id: 'ballad', name: 'Ballad', desc: 'Expressive & smooth' },
  { id: 'echo', name: 'Echo', desc: 'Clear & steady' },
  { id: 'sage', name: 'Sage', desc: 'Gentle & thoughtful' },
  { id: 'shimmer', name: 'Shimmer', desc: 'Light & bright' },
  { id: 'verse', name: 'Verse', desc: 'Dynamic presenter' },
  { id: 'marin', name: 'Marin', desc: 'Crisp & modern' },
  { id: 'cedar', name: 'Cedar', desc: 'Deep & grounded' },
];

export async function getBrowserVoices() {
  return new Promise((resolve) => {
    if (!chrome?.tts?.getVoices) {
      resolve([]);
      return;
    }
    chrome.tts.getVoices((voices) => {
      const list = (voices || [])
        .filter((v) => v.voiceName)
        .map((v) => ({
          id: v.voiceName,
          name: v.voiceName,
          desc: v.lang || 'System voice',
        }));
      resolve(list);
    });
  });
}

function buildBackendHeaders(settings, extra = {}) {
  const headers = { ...extra };
  if (settings.backendToken?.trim()) {
    headers.Authorization = `Bearer ${settings.backendToken.trim()}`;
  }
  return headers;
}

function normalizeBaseUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

export async function fetchBackendVoices(settings) {
  const baseUrl = normalizeBaseUrl(settings.backendUrl);
  if (!baseUrl) return [];
  const res = await fetch(`${baseUrl}/api/voices`, {
    headers: buildBackendHeaders(settings),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Backend voices request failed (${res.status}): ${errText}`);
  }
  const data = await res.json();
  return Array.isArray(data?.voices) ? data.voices : Array.isArray(data) ? data : [];
}

export async function getVoicesForProvider(provider, settings) {
  if (provider === 'openai') {
    return OPENAI_VOICES;
  }
  if (provider === 'browser') {
    return getBrowserVoices();
  }
  if (provider === 'backend') {
    try {
      const remote = await fetchBackendVoices(settings);
      if (remote.length > 0) return remote;
    } catch {
      // Return empty so UI shows helpful hint to start/configure Hostinger backend
    }
    return [];
  }
  if (provider === 'cloned') {
    const voices = [];
    const localList = await listLocalVoices();
    for (const v of localList) {
      voices.push({
        id: v.id,
        name: v.name,
        desc: v.remoteVoiceId
          ? `Synced (${v.remoteProvider || 'backend'})`
          : 'Saved locally (sample ready)',
        source: 'local',
        remoteVoiceId: v.remoteVoiceId || null,
      });
    }
    if (normalizeBaseUrl(settings.backendUrl)) {
      try {
        const remote = await fetchBackendVoices(settings);
        for (const rv of remote) {
          if (rv.isCloned && !voices.some((lv) => lv.remoteVoiceId === rv.id || lv.id === rv.id)) {
            voices.push({
              id: rv.id,
              name: rv.name,
              desc: rv.desc || 'Cloned voice (Backend)',
              source: 'backend',
              remoteVoiceId: rv.id,
            });
          }
        }
      } catch {
        // Backend offline in POC mode; keep local voices visible
      }
    }
    return voices;
  }
  return [];
}

export function buildFallbackTextScript(payload, includeNotes) {
  if (payload.pageType === 'google-slides') {
    const parts = [];
    if (payload.slideText) parts.push(payload.slideText);
    if (includeNotes && payload.speakerNotes) {
      parts.push(`Speaker notes: ${payload.speakerNotes}`);
    }
    if (parts.length === 0) {
      return `Slide ${payload.slideIndex}. No selectable text was found on this slide.`;
    }
    return parts.join('. ');
  }

  const parts = [];
  if (payload.heading) parts.push(payload.heading);
  if (payload.text) parts.push(payload.text);
  if (payload.imageHints?.length && payload.includeImages) {
    const altList = payload.imageHints
      .map((img) => img.caption || img.alt)
      .filter(Boolean);
    if (altList.length) {
      parts.push(`Images on this section: ${altList.join('. ')}`);
    }
  }
  return parts.join('. ') || 'No readable text found in this section.';
}

async function generateScriptWithOpenAI(promptText, imageDataUrl, settings, signal) {
  const key = settings.openaiApiKey?.trim();
  if (!key) {
    throw new Error('Add your OpenAI API key in Settings to use OpenAI Vision.');
  }

  const content = [{ type: 'text', text: promptText }];
  if (imageDataUrl) {
    content.push({
      type: 'image_url',
      image_url: { url: imageDataUrl, detail: 'auto' },
    });
  }

  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: settings.openaiVisionModel || 'gpt-4o-mini',
      temperature: 0.3,
      messages: [
        {
          role: 'user',
          content,
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI Vision error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const script = data?.choices?.[0]?.message?.content?.trim();
  if (!script) {
    throw new Error('OpenAI Vision returned an empty narration script.');
  }
  return script;
}

async function generateScriptWithBackend(payload, settings, signal) {
  const baseUrl = normalizeBaseUrl(settings.backendUrl);
  if (!baseUrl) {
    throw new Error('Configure your Backend API URL in Settings.');
  }

  const res = await fetch(`${baseUrl}/api/narrate/script`, {
    method: 'POST',
    signal,
    headers: buildBackendHeaders(settings, { 'Content-Type': 'application/json' }),
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Backend narration error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  if (!data?.script) {
    throw new Error('Backend did not return a narration script.');
  }
  return data.script.trim();
}

export async function generateNarrationScript(payload, settings, signal) {
  const hasImage = Boolean(settings.includeImages && payload.imageDataUrl);
  const canUseOpenAI = Boolean(settings.openaiApiKey?.trim());
  const canUseBackend =
    settings.provider === 'backend' ||
    (settings.provider === 'cloned' && normalizeBaseUrl(settings.backendUrl) && !canUseOpenAI);

  if (settings.provider === 'browser') {
    if (canUseOpenAI && hasImage) {
      // Optional upgrade: if user wants image descriptions even on browser voice and provided OpenAI key
      const prompt =
        payload.pageType === 'google-slides'
          ? buildSlideNarrationPrompt({ ...payload, includeImages: true, includeNotes: settings.includeNotes, style: settings.narrationStyle })
          : buildWebpageNarrationPrompt({ ...payload, includeImages: true, style: settings.narrationStyle });
      return generateScriptWithOpenAI(prompt, payload.imageDataUrl, settings, signal);
    }
    return buildFallbackTextScript(payload, settings.includeNotes);
  }

  if (canUseBackend && normalizeBaseUrl(settings.backendUrl)) {
    try {
      return await generateScriptWithBackend(
        {
          ...payload,
          includeImages: settings.includeImages,
          includeNotes: settings.includeNotes,
          style: settings.narrationStyle,
        },
        settings,
        signal
      );
    } catch (err) {
      if (!canUseOpenAI) throw err;
    }
  }

  if (canUseOpenAI) {
    const prompt =
      payload.pageType === 'google-slides'
        ? buildSlideNarrationPrompt({
            ...payload,
            includeImages: settings.includeImages,
            includeNotes: settings.includeNotes,
            style: settings.narrationStyle,
          })
        : buildWebpageNarrationPrompt({
            ...payload,
            includeImages: settings.includeImages,
            style: settings.narrationStyle,
          });
    return generateScriptWithOpenAI(
      prompt,
      hasImage ? payload.imageDataUrl : null,
      settings,
      signal
    );
  }

  return buildFallbackTextScript(payload, settings.includeNotes);
}

async function synthesizeWithOpenAI(text, voiceId, settings, signal) {
  const key = settings.openaiApiKey?.trim();
  if (!key) {
    throw new Error('Add your OpenAI API key in Settings.');
  }

  const audioModel = settings.openaiAudioModel || 'gpt-audio-mini';

  // Legacy /v1/audio/speech models (note: retiring Jan 6, 2027)
  if (audioModel === 'gpt-4o-mini-tts' || audioModel === 'tts-1' || audioModel === 'tts-1-hd') {
    const body = {
      model: audioModel,
      voice: voiceId || 'coral',
      input: text,
      response_format: 'mp3',
      speed: Number(settings.speed || 1),
    };
    if (audioModel === 'gpt-4o-mini-tts' && settings.narrationStyle) {
      body.instructions = `Speak in a ${settings.narrationStyle}`;
    }

    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      signal,
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`OpenAI Speech error (${res.status}): ${errText}`);
    }
    return await res.blob();
  }

  // Recommended Chat Completions Audio (gpt-audio-mini / gpt-4o-audio-preview)
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    signal,
    headers: {
      Authorization: `Bearer ${key}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: audioModel,
      modalities: ['text', 'audio'],
      audio: {
        voice: voiceId || 'coral',
        format: 'mp3',
      },
      messages: [
        {
          role: 'system',
          content:
            `You are a professional voice narrator. Read the user's exact text aloud verbatim, word for word, in a ${settings.narrationStyle || 'clear, natural presenter'} tone. Do not reply conversationally, do not summarize, and do not add or omit words.`,
        },
        {
          role: 'user',
          content: `Read this narration verbatim:\n\n${text}`,
        },
      ],
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI Audio error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const base64Audio = data?.choices?.[0]?.message?.audio?.data;
  if (!base64Audio) {
    throw new Error('OpenAI Audio response did not include audio bytes.');
  }
  return base64ToBlob(base64Audio, 'audio/mp3');
}

async function parseAudioResponse(res) {
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = await res.json();
    if (!json?.audioBase64) {
      throw new Error('Server JSON response missing audioBase64.');
    }
    return base64ToBlob(json.audioBase64, json.mimeType || 'audio/mpeg');
  }
  return await res.blob();
}

async function synthesizeWithBackend(text, voiceId, settings, signal) {
  const baseUrl = normalizeBaseUrl(settings.backendUrl);
  if (!baseUrl) {
    throw new Error('Backend URL is not configured in Settings.');
  }

  const res = await fetch(`${baseUrl}/api/tts/speak`, {
    method: 'POST',
    signal,
    headers: buildBackendHeaders(settings, { 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      text,
      voiceId,
      speed: Number(settings.speed || 1),
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Backend TTS error (${res.status}): ${errText}`);
  }
  return parseAudioResponse(res);
}

async function synthesizeWithClonedVoice(text, voiceId, settings, signal) {
  const localVoice = await getLocalVoice(voiceId);
  const cloningUrl = normalizeBaseUrl(settings.cloningUrl);
  const backendUrl = normalizeBaseUrl(settings.backendUrl);

  // 1. Prefer standalone POC cloning server URL if set (e.g., Colab T4 Qwen3-TTS / F5-TTS)
  if (cloningUrl) {
    const form = new FormData();
    form.append('text', text);
    form.append('voice_id', localVoice?.remoteVoiceId || voiceId);
    form.append('speed', String(settings.speed || 1));
    if (localVoice?.wavBlob) {
      form.append('reference_audio', localVoice.wavBlob, 'reference.wav');
    }

    const res = await fetch(`${cloningUrl}/tts`, {
      method: 'POST',
      signal,
      body: form,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Cloning server TTS error (${res.status}): ${errText}`);
    }
    return parseAudioResponse(res);
  }

  // 2. Next prefer Hostinger Backend if synced or backend-hosted voice
  if (backendUrl && (localVoice?.remoteVoiceId || !localVoice)) {
    return synthesizeWithBackend(
      text,
      localVoice?.remoteVoiceId || voiceId,
      settings,
      signal
    );
  }

  throw new Error(
    'Your voice sample is saved locally! To synthesize speech in your cloned voice, configure either a Hostinger Backend URL or a POC Cloning Server URL (e.g. Colab Qwen3-TTS) in Settings.'
  );
}

export async function synthesizeSpeechAudio(text, voiceId, settings, signal) {
  if (settings.provider === 'openai') {
    return synthesizeWithOpenAI(text, voiceId, settings, signal);
  }
  if (settings.provider === 'backend') {
    return synthesizeWithBackend(text, voiceId, settings, signal);
  }
  if (settings.provider === 'cloned') {
    return synthesizeWithClonedVoice(text, voiceId, settings, signal);
  }
  throw new Error(`Unsupported audio synthesis provider: ${settings.provider}`);
}

/**
 * Register a user-trained voice profile from enroll.html.
 * Saves locally in IndexedDB and uploads to Hostinger Backend or POC Cloning URL if reachable.
 */
export async function registerTrainedVoice({
  name,
  consentConfirmed,
  consentText,
  wavBlob,
  durationSec,
  settings,
}) {
  if (!consentConfirmed) {
    throw new Error('Voice cloning consent confirmation is required.');
  }

  const localId = `voice_${Date.now()}`;
  let remoteVoiceId = null;
  let remoteProvider = null;
  let syncWarning = null;

  const cloningUrl = normalizeBaseUrl(settings.cloningUrl);
  const backendUrl = normalizeBaseUrl(settings.backendUrl);

  const form = new FormData();
  form.append('name', name);
  form.append('consentConfirmed', 'true');
  form.append('consentText', consentText);
  form.append('audio', wavBlob, `${name.replace(/[^a-z0-9_-]/gi, '_')}.wav`);

  if (cloningUrl) {
    try {
      const res = await fetch(`${cloningUrl}/clone`, { method: 'POST', body: form });
      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Cloning server returned ${res.status}: ${msg}`);
      }
      const data = await res.json();
      remoteVoiceId = data.voice_id || data.id || localId;
      remoteProvider = data.provider || 'custom-cloning';
    } catch (err) {
      syncWarning = `Saved locally, but cloning server sync failed: ${err.message}`;
    }
  } else if (backendUrl) {
    try {
      const res = await fetch(`${backendUrl}/api/voices/clone`, {
        method: 'POST',
        headers: buildBackendHeaders(settings),
        body: form,
      });
      if (!res.ok) {
        const msg = await res.text().catch(() => '');
        throw new Error(`Backend returned ${res.status}: ${msg}`);
      }
      const data = await res.json();
      remoteVoiceId = data.voiceId || data.id || null;
      remoteProvider = data.provider || 'backend';
    } catch (err) {
      syncWarning = `Saved locally in browser; backend sync pending (${err.message}).`;
    }
  } else {
    syncWarning = 'Saved locally in browser. Connect your Hostinger Backend or Colab Cloning URL in Settings when ready to generate cloned speech.';
  }

  const record = {
    id: localId,
    name,
    consentConfirmed: true,
    consentText,
    durationSec,
    mimeType: 'audio/wav',
    wavBlob,
    remoteVoiceId,
    remoteProvider,
    createdAt: new Date().toISOString(),
  };

  await saveLocalVoice(record);
  return { record, syncWarning };
}

export function speakWithBrowserTts(text, voiceName, rate = 1) {
  return new Promise((resolve, reject) => {
    if (!chrome?.tts?.speak) {
      reject(new Error('chrome.tts API is unavailable.'));
      return;
    }

    let settled = false;
    const options = {
      rate: Math.max(0.5, Math.min(2.0, Number(rate) || 1)),
      enqueue: false,
      onEvent(event) {
        if (settled) return;
        if (event.type === 'end' || event.type === 'interrupted' || event.type === 'cancelled') {
          settled = true;
          resolve(event.type);
        } else if (event.type === 'error') {
          settled = true;
          reject(new Error(event.errorMessage || 'Browser TTS playback error'));
        }
      },
    };
    if (voiceName) {
      options.voiceName = voiceName;
    }

    chrome.tts.speak(text, options, () => {
      if (chrome.runtime.lastError && !settled) {
        settled = true;
        reject(new Error(chrome.runtime.lastError.message));
      }
    });
  });
}

export function pauseBrowserTts() {
  try {
    chrome.tts?.pause?.();
  } catch {
    // ignore
  }
}

export function resumeBrowserTts() {
  try {
    chrome.tts?.resume?.();
  } catch {
    // ignore
  }
}

export function stopBrowserTts() {
  try {
    chrome.tts?.stop?.();
  } catch {
    // ignore
  }
}

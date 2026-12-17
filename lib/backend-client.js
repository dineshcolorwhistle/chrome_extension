/**
 * HTTP client for SlideVoice Backend (FastAPI + Supabase + OpenAI + Fish Audio cloning).
 */
import { normalizeBackendUrl } from './storage.js';

export function getOriginPatternForUrl(rawUrl) {
  const clean = normalizeBackendUrl(rawUrl);
  if (!clean) return null;
  try {
    const parsed = new URL(clean);
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return null;
  }
}

export async function hasBackendHostPermission(backendUrl) {
  if (!chrome?.permissions?.contains) return true;
  const pattern = getOriginPatternForUrl(backendUrl);
  if (!pattern) return false;
  try {
    return await chrome.permissions.contains({ origins: [pattern] });
  } catch {
    return false;
  }
}

export async function requestBackendHostPermission(backendUrl) {
  if (!chrome?.permissions?.request) return true;
  const pattern = getOriginPatternForUrl(backendUrl);
  if (!pattern) {
    throw new Error('Enter a valid Backend URL starting with http:// or https://.');
  }
  return chrome.permissions.request({ origins: [pattern] });
}

function buildHeaders(authToken, extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const token = String(authToken || '').trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function parseErrorMessage(res) {
  const fallback = `Backend request failed (${res.status})`;
  let detail = '';
  try {
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const data = await res.json();
      detail = typeof data?.detail === 'string' ? data.detail : JSON.stringify(data?.detail || '');
    } else {
      detail = (await res.text()).slice(0, 200);
    }
  } catch {
    // ignore body parse failure
  }

  if (res.status === 401) {
    return detail || 'Authentication required by backend. Add a valid Bearer token in Settings.';
  }
  if (res.status === 402) {
    return detail || 'Monthly backend credit limit reached.';
  }
  if (res.status === 429) {
    return detail || 'Backend rate limit reached. Wait a moment before retrying.';
  }
  return detail || fallback;
}

async function requestBackend(backendUrl, path, { method = 'GET', authToken = '', body, headers = {}, signal } = {}) {
  const base = normalizeBackendUrl(backendUrl);
  if (!base) {
    throw new Error('Backend URL is invalid. Check SlideVoice Settings.');
  }

  let res;
  try {
    res = await fetch(`${base}${path}`, {
      method,
      signal,
      headers: buildHeaders(authToken, headers),
      body,
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error(`Could not reach SlideVoice Backend at ${base}. Ensure the server is running.`);
  }

  if (!res.ok) {
    throw new Error(await parseErrorMessage(res));
  }
  return res;
}

export async function checkBackendHealth(backendUrl, signal) {
  const res = await requestBackend(backendUrl, '/api/health', { signal });
  return res.json();
}

export async function fetchMyStatus(backendUrl, authToken, signal) {
  const res = await requestBackend(backendUrl, '/api/me', { authToken, signal });
  return res.json();
}

export async function fetchVoices(backendUrl, authToken, signal) {
  const res = await requestBackend(backendUrl, '/api/voices', { authToken, signal });
  const data = await res.json();
  return Array.isArray(data?.voices) ? data.voices : [];
}

export async function requestNarrateScript(backendUrl, authToken, payload, signal) {
  const res = await requestBackend(backendUrl, '/api/narrate/script', {
    method: 'POST',
    authToken,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
}

export async function requestSpeakAudio(backendUrl, authToken, { text, voiceId, speed = 1.0 }, signal) {
  const res = await requestBackend(backendUrl, '/api/tts/speak', {
    method: 'POST',
    authToken,
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, voiceId, speed }),
  });

  const blob = await res.blob();
  const cacheHeader = (res.headers.get('x-cache') || '').toUpperCase();
  const speedAppliedHeader = (res.headers.get('x-speed-applied') || '').toLowerCase();
  return {
    blob,
    cached: cacheHeader === 'HIT',
    speedApplied: speedAppliedHeader === 'true',
  };
}

export async function cloneVoiceSample(
  backendUrl,
  authToken,
  { name, consentConfirmed, consentText, wavBlob, filename = 'voice-sample.wav' },
  signal
) {
  const form = new FormData();
  form.append('name', name);
  form.append('consentConfirmed', consentConfirmed ? 'true' : 'false');
  form.append('consentText', consentText);
  form.append('audio', wavBlob, filename);

  const res = await requestBackend(backendUrl, '/api/voices/clone', {
    method: 'POST',
    authToken,
    signal,
    body: form,
  });
  return res.json();
}

export async function deleteClonedVoice(backendUrl, authToken, voiceId, signal) {
  const res = await requestBackend(backendUrl, `/api/voices/${encodeURIComponent(voiceId)}`, {
    method: 'DELETE',
    authToken,
    signal,
  });
  return res.json();
}

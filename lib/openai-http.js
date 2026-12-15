/**
 * Shared OpenAI HTTP error mapping, key validation, and optional permission helpers.
 */

export const OPENAI_ORIGIN_PATTERN = 'https://api.openai.com/*';

export function mapOpenAiError(status, detail = '') {
  if (status === 401) {
    return 'Your OpenAI API key is invalid or revoked. Check your key in Settings.';
  }
  if (status === 403) {
    return 'Your OpenAI API key does not have access to this model or endpoint.';
  }
  if (status === 429) {
    return 'OpenAI rate limit or billing quota reached. Check your OpenAI account limits.';
  }
  if (status >= 500) {
    return 'OpenAI service is temporarily unavailable. Please try again shortly.';
  }
  const suffix = detail ? `: ${detail.slice(0, 140)}` : '';
  return `OpenAI request failed (${status})${suffix}`;
}

export async function hasOpenAiHostPermission() {
  if (!chrome?.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: [OPENAI_ORIGIN_PATTERN] });
  } catch {
    return false;
  }
}

export async function requestOpenAiHostPermission() {
  if (!chrome?.permissions?.request) return true;
  return chrome.permissions.request({ origins: [OPENAI_ORIGIN_PATTERN] });
}

export async function validateOpenAiApiKey(apiKey, signal) {
  const key = String(apiKey || '').trim();
  if (!key) {
    throw new Error('Enter an OpenAI API key first.');
  }

  let res;
  try {
    res = await fetch('https://api.openai.com/v1/models', {
      method: 'GET',
      signal,
      headers: {
        Authorization: `Bearer ${key}`,
      },
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error('Could not reach OpenAI. Check your internet connection.');
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(mapOpenAiError(res.status, errText));
  }

  return true;
}

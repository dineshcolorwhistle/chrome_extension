/**
 * Browser-side audio decoder & 24kHz mono 16-bit PCM WAV encoder.
 * Converts microphone recordings (e.g. WebM/Opus) or uploaded audio files into
 * clean WAV bytes expected by POST /api/voices/clone.
 */

const TARGET_SAMPLE_RATE = 24000;
const MIN_VOICE_SECONDS = 3.0;
const MAX_VOICE_SECONDS = 120.0;

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i += 1) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function encodeMonoPcm16Wav(samples, sampleRate) {
  const numSamples = samples.length;
  const dataBytes = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM header size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let offset = 44;
  for (let i = 0; i < numSamples; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    offset += 2;
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

export async function audioBlobTo24kWav(sourceBlob) {
  if (!sourceBlob || sourceBlob.size === 0) {
    throw new Error('Recorded or uploaded audio is empty.');
  }

  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) {
    throw new Error('Web Audio API is unavailable in this browser.');
  }

  const ctx = new AudioCtx();
  let decoded;
  try {
    const arrayBuffer = await sourceBlob.arrayBuffer();
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
  } catch {
    throw new Error('Could not decode audio file. Use WAV, MP3, M4A, OGG, or record via microphone.');
  } finally {
    await ctx.close().catch(() => {});
  }

  const durationSec = Math.round(decoded.duration * 100) / 100;
  if (durationSec < MIN_VOICE_SECONDS) {
    throw new Error(`Audio sample is too short (${durationSec.toFixed(1)}s). Record at least 3 seconds.`);
  }
  if (durationSec > MAX_VOICE_SECONDS) {
    throw new Error(`Audio sample is too long (${durationSec.toFixed(1)}s). Keep under 120 seconds.`);
  }

  const frameCount = Math.max(1, Math.ceil(decoded.duration * TARGET_SAMPLE_RATE));
  const offline = new OfflineAudioContext(1, frameCount, TARGET_SAMPLE_RATE);
  const source = offline.createBufferSource();

  // Downmix multi-channel audio cleanly to mono before resampling
  if (decoded.numberOfChannels > 1) {
    const monoBuffer = offline.createBuffer(1, decoded.length, decoded.sampleRate);
    const out = monoBuffer.getChannelData(0);
    for (let ch = 0; ch < decoded.numberOfChannels; ch += 1) {
      const chData = decoded.getChannelData(ch);
      for (let i = 0; i < decoded.length; i += 1) {
        out[i] += chData[i] / decoded.numberOfChannels;
      }
    }
    source.buffer = monoBuffer;
  } else {
    source.buffer = decoded;
  }

  source.connect(offline.destination);
  source.start(0);
  const rendered = await offline.startRendering();
  const wavBlob = encodeMonoPcm16Wav(rendered.getChannelData(0), TARGET_SAMPLE_RATE);

  return { wavBlob, durationSec };
}

# SlideVoice — Slide & Page Reader (Chrome Extension)

A Manifest V3 Chrome extension for reading the selected **Google Slide** or **normal webpage** aloud **verbatim, sentence by sentence**, using a **2-Mode Hybrid** architecture:
1. **Built-in Browser Voice** (`chrome.tts` — zero setup, offline, free)
2. **SlideVoice Backend** (`d:\Projects\slidevoice-backend` — OpenAI Vision/Audio, Fish Audio custom voice cloning, SHA-256 caching, and optional Supabase auth/quotas)

## Features

- **Zero-Config Built-in Voice (Default):**
  - Uses Chrome's built-in default `chrome.tts` voice out of the box—no account, backend, or API key needed.
- **Hosted Backend Mode (`⚙ Settings` inside the Side Panel):**
  - Opens directly inside the Side Panel with a `← Back` header (and also works via right-click → **Options**).
  - Connects to `http://localhost:8787` (local POC) or `https://api.yourdomain.com` (production).
  - Keeps all OpenAI, Fish Audio, and Supabase service keys strictly on the backend server (no BYOK keys in extension).
  - Supports preset OpenAI voices + **Train My Voice** (record via microphone or upload audio → converted to 24kHz WAV → cloned via Fish Audio & stored in Supabase/local backend; includes a one-time Chrome mic permission helper if needed).
  - Prefetches the next sentence in the background so **Next** button clicks play smoothly.
  - Optional verbatim Canvas/Image slide OCR fallback routed through `POST /api/narrate/script` (`mode: "verbatim-ocr"`).
- **Selected Google Slide & Webpage Support (Verbatim):**
  - Reads only the active/selected slide's content or main webpage content (or highlighted selection).
  - Stops cleanly at every sentence boundary; **Previous** and **Next** step sentence by sentence.

## Project Structure

```text
d:\Projects\chrome_extension\
├── manifest.json               # Manifest V3 config (sidePanel, options_ui, activeTab, scripting, storage, tabs, tts)
├── icons/                      # Extension icons (16, 48, 128 px)
├── background/
│   └── service-worker.js       # Side Panel behavior, script injection, tab capture, tab events
├── content/
│   └── page-bridge.js          # Verbatim Google Slides & Webpage extractor + stage bounding box
├── lib/
│   ├── backend-client.js       # REST client for SlideVoice Backend (/api/health, /api/voices, /api/tts/speak, /api/voices/clone)
│   ├── ocr-client.js           # Slide stage cropping + Backend Vision OCR fallback (verbatim-ocr)
│   ├── playback-state.js       # Pure sentence navigation & playback state transitions
│   ├── sentence-utils.js       # Sentence segmentation (Intl.Segmenter + abbreviation handling)
│   ├── settings-view.js        # Shared in-Side-Panel & Options Settings UI + Train My Voice controller
│   ├── storage.js              # Local chrome.storage.local 2-Mode Hybrid settings wrapper
│   ├── tts-client.js           # Unified TTS adapter (chrome.tts + Backend audio + next-sentence prefetch)
│   └── wav-encoder.js          # Browser-side 24kHz mono 16-bit PCM WAV converter for voice cloning
├── settings/
│   ├── settings.html           # Extension Options tab & one-time mic permission helper
│   ├── settings.css            # Options tab wrapper styles
│   ├── settings-shared.css     # Shared Settings styles used in Side Panel and Options tab
│   └── settings.js             # Options tab mount & mic permission flow
└── sidepanel/
    ├── sidepanel.html          # Single-shell Side Panel with Reader and Settings views
    ├── sidepanel.css           # Side Panel styles
    └── sidepanel.js            # Side Panel controller (Reader + in-panel Settings switch)
```

## How to Load & Test Locally in Chrome

1. Start `d:\Projects\slidevoice-backend` on `http://localhost:8787` (with `OPENAI_API_KEY` and `FISH_AUDIO_API_KEY` in `.env`).
2. Open Chrome and navigate to `chrome://extensions`.
3. Turn on **Developer mode** (top right) → click **Load unpacked** → select `d:\Projects\chrome_extension`.
4. Open a **Google Slides** presentation or webpage and click the **SlideVoice** toolbar icon.
5. Use **Play / Pause / Resume / Stop / Previous / Next** sentence by sentence, or click **⚙** to switch to **SlideVoice Backend** and clone a voice under **Train My Voice**.

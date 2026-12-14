# SlideVoice — AI Page & Slide Narrator (Chrome Extension)

A Manifest V3 Chrome extension built from scratch to read **text and relevant image content** from Google Slides presentations and general webpages aloud in your selected voice — including support for **"Train My Voice"** custom voice cloning.

## Features

- **Persistent Side Panel with Voice Selection on Trigger:**
  - Opens Chrome's Side Panel when clicked, detects whether the active tab is a **Google Slides** deck or a **Webpage**, and prompts you to select your preferred voice (with a **Test Voice** preview button).
- **Google Slides Slide-by-Slide Narration:**
  - Captures the active slide stage cleanly and extracts SVG/DOM text + optional speaker notes.
  - Uses Vision AI to explain charts, diagrams, and visuals while skipping Google Slides toolbars and decorative icons.
  - Supports **Auto-advance slides**, **Prev / Next Slide**, **Pause / Resume**, **Change Voice**, and per-session caching.
- **General Webpage Reader:**
  - Extracts main article sections and meaningful images, scrolling sections into view when visual description is enabled.
- **Multi-Mode Architecture (POC → Public Production):**
  - **OpenAI AI (POC Mode):** Works immediately with your Paid OpenAI API key (`gpt-4o-mini` Vision + `gpt-audio-mini` / `gpt-4o-audio-preview` MP3 audio).
  - **Hostinger Backend (Public Production Mode):** Connects to a FastAPI + Supabase backend (`/api/voices`, `/api/narrate/script`, `/api/tts/speak`, `/api/voices/clone`).
  - **My Trained Voice (`enroll/enroll.html`):** Dedicated full-tab voice enrollment page with microphone recording (auto-encoded to 24kHz mono WAV), audio upload, speaker consent confirmation, and IndexedDB + backend/cloning-server sync.
  - **Browser Built-in (`chrome.tts`):** Zero-cost offline fallback.

---

## AI Models & Actions Used

### 1. OpenAI Direct (POC Mode)

Uses the two models configured under **⚙ Settings → OpenAI Direct (POC Mode)** (defined in `lib/storage.js` and `lib/api-client.js`):

| Step / Action | Function | Default Model | Other Options in Settings | Endpoint & Purpose |
| :--- | :--- | :--- | :--- | :--- |
| **Read Slide/Page Text + Images → Script** | `generateNarrationScript` | **`gpt-4o-mini`** | `gpt-4.1-mini` | Calls `POST https://api.openai.com/v1/chat/completions` with the cropped slide/section screenshot + extracted DOM/SVG text (+ speaker notes if enabled) and generates a clean spoken narration script while skipping toolbars/decorative icons. |
| **Convert Script → Spoken MP3 Audio** | `synthesizeWithOpenAI` | **`gpt-audio-mini`** | `gpt-4o-audio-preview`, `gpt-4o-mini-tts` | Calls `POST https://api.openai.com/v1/chat/completions` (`modalities: ["text", "audio"]`, MP3 output) — or `POST https://api.openai.com/v1/audio/speech` if `gpt-4o-mini-tts` is selected (scheduled for shutdown Jan 6, 2027) — using your selected voice (`coral`, `alloy`, `ash`, `ballad`, `echo`, `sage`, `shimmer`, `verse`, `marin`, `cedar`). |

### 2. Other Voice & Cloning Modes

- **Browser Built-in (`chrome.tts`):** Zero-cost offline playback using OS/Chrome voices (optional OpenAI Vision script enhancement if both an OpenAI key and image descriptions are enabled).
- **Hostinger Backend (`FastAPI + Supabase`):** Server-side orchestration (`GET /api/voices`, `POST /api/narrate/script`, `POST /api/tts/speak`, `POST /api/voices/clone`, `DELETE /api/voices/{voiceId}`), keeping API keys private on the server and supporting OpenAI, optional free CPU TTS (such as Kokoro-82M), and custom voice cloning.
- **My Trained Voice (`enroll/enroll.html`):** Records microphone audio or accepts uploaded audio, normalizes it to 24kHz mono 16-bit PCM WAV (`convertAudioBlobToWav`), saves the profile locally in IndexedDB (`slidevoice_voices_db`), and syncs with your **Hostinger Backend** or optional **POC Cloning Server URL** (e.g., Google Colab `Qwen3-TTS` / `F5-TTS`).

---

## Project Structure

```text
d:\Projects\chrome_extension\
├── manifest.json               # Manifest V3 config (CWS-friendly permissions)
├── icons/                      # Extension icons (16, 48, 128 px)
├── background/
│   └── service-worker.js       # Side Panel open behavior, tab capture, script injection, enroll tab
├── content/
│   └── page-bridge.js          # Google Slides & Webpage DOM/SVG extractor + slide navigation
├── lib/
│   ├── storage.js              # chrome.storage.local settings & privacy consent state
│   ├── voice-db.js             # IndexedDB store for local trained voice samples
│   ├── audio-utils.js          # Cropping, sentence chunking, 24kHz WAV encoder, SHA-256 hashing
│   ├── prompts.js              # Slide & Webpage Vision narration prompts
│   └── api-client.js           # Unified client (OpenAI Direct, FastAPI Backend, Cloning URL, chrome.tts)
├── sidepanel/
│   ├── sidepanel.html          # Side Panel markup (Voice Picker, Player, Settings)
│   ├── sidepanel.css           # Side Panel styles
│   └── sidepanel.js            # Playback loop, chunk prefetching, controls
└── enroll/
    ├── enroll.html             # Full-tab "Train My Voice" recording & upload UI
    ├── enroll.css              # Enrollment styles
    └── enroll.js               # MediaRecorder -> 24kHz WAV, consent, voice management
```

---

## How to Load & Test Locally in Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select `d:\Projects\chrome_extension`.
4. Open a **Google Slides** presentation (or any webpage) and click the **SlideVoice** toolbar icon.
5. Click **⚙ Settings** to enter your **OpenAI API key** for immediate POC testing (or select **Browser Built-in** for zero-key offline testing).
6. Click **+ Train My Voice** to test recording/uploading a voice sample and saving a custom profile.

---

## Backend API Contract (For Hostinger FastAPI + Supabase)

When connecting **Hostinger Backend** mode (`Backend API URL`), the extension expects:

- `GET /api/voices` → `{ "voices": [{ "id": "...", "name": "...", "desc": "...", "isCloned": false }] }`
- `POST /api/narrate/script` → `{ "script": "..." }`
- `POST /api/tts/speak` → Audio binary (`audio/mpeg` / `audio/wav`) or `{ "audioBase64": "...", "mimeType": "audio/mpeg" }`
- `POST /api/voices/clone` (`multipart/form-data`: `name`, `consentConfirmed`, `consentText`, `audio`) → `{ "voiceId": "...", "provider": "..." }`
- `DELETE /api/voices/{voiceId}` → `{ "ok": true }`

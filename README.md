# SlideVoice — Slide & Page Reader (Chrome Extension)

A clean, Manifest V3 Chrome extension for reading the selected **Google Slide** or **normal webpage** aloud **verbatim, sentence by sentence**, with zero setup out of the box and optional BYOK OpenAI voice & canvas OCR support in dedicated Settings.

## Features

- **Zero-Config Built-in Voice (Default):**
  - Uses Chrome's built-in default `chrome.tts` voice out of the box—no account, backend, or API key needed.
- **Dedicated Settings Page (`⚙`):**
  - Opens in a clean full browser tab (`settings/settings.html`) to manage:
    - Voice selection (**Built-in Browser Voice** vs. single fixed **OpenAI Natural Voice — Coral** via BYOK)
    - Optional OpenAI API key stored locally per Chrome profile (`chrome.storage.local`), with key verification & removal
    - Optional verbatim Canvas/Image slide OCR fallback when a Google Slide has no selectable DOM text
- **Selected Google Slide Only (Verbatim):**
  - Reads only the active/selected slide's content—no extra introductions, commentary, speaker notes, or automatic advance to other slides.
  - Updates automatically when you switch slides in Google Slides.
- **Normal Webpage Support:**
  - Reads main webpage content (or highlighted text if selected) verbatim without boilerplate navigation or commentary.
- **Sentence-by-Sentence Navigation & Playback Controls:**
  - Stops at every full stop / sentence boundary; **Previous** and **Next** step sentence by sentence.
  - **Play**, **Pause**, **Resume**, and **Stop** preserve your reading position cleanly.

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
│   ├── ocr-client.js           # Slide stage cropping + optional verbatim OpenAI Vision OCR fallback
│   ├── openai-http.js          # Shared OpenAI error mapping, key validation, and permission helpers
│   ├── playback-state.js       # Pure sentence navigation & playback state transitions
│   ├── sentence-utils.js       # Sentence segmentation (Intl.Segmenter + abbreviation handling)
│   ├── storage.js              # Local chrome.storage.local preferences & credential wrapper
│   └── tts-client.js           # Unified single-voice TTS adapter (chrome.tts + OpenAI gpt-audio-mini)
├── settings/
│   ├── settings.html           # Dedicated full-tab Settings UI
│   ├── settings.css            # Settings styles
│   └── settings.js             # Voice mode, OpenAI key verification/removal, Canvas OCR preferences
└── sidepanel/
    ├── sidepanel.html          # Clean single-view Side Panel UI
    ├── sidepanel.css           # Side Panel styles
    └── sidepanel.js            # Side Panel controller
```

## How to Load & Test Locally in Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select `d:\Projects\chrome_extension`.
4. Open a **Google Slides** presentation (select any slide) or any normal webpage and click the **SlideVoice** toolbar icon.
5. Click **Play**, **Pause**, **Resume**, **Stop**, **Previous**, and **Next** to read sentence by sentence.
6. Optionally click **⚙** in the Side Panel header to configure your OpenAI API key, switch to the OpenAI natural voice, or enable the visual slide fallback.

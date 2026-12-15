# SlideVoice — Slide & Page Reader (Chrome Extension)

A clean, Manifest V3 Chrome extension for reading the selected **Google Slide** or **normal webpage** aloud **verbatim, sentence by sentence**, using Chrome's built-in default voice.

## Features

- **Selected Google Slide Only (Verbatim):**
  - Reads only the visible textual content of the currently selected slide—no extra introductions, commentary, speaker notes, or automatic advancing to other slides.
  - Automatically updates when you switch slides in Google Slides.
- **Normal Webpage Support:**
  - Reads the main page content (or user-highlighted text if selected) verbatim without boilerplate navigation or added commentary.
- **Sentence-by-Sentence Navigation:**
  - Splits content cleanly at sentence boundaries / full stops while preserving headings and bullet points as discrete steps.
  - Stops after each sentence at the full stop; click **Next** to move forward and read the next sentence, or **Previous** to go back and read the previous sentence again.
- **Position-Preserving Playback Controls:**
  - **Play**, **Pause**, **Resume**, and **Stop** controls keep your current sentence position (and word offset while paused) intact.
- **Clean, Simplified UI:**
  - Single default voice (`chrome.tts`) with zero API keys, zero extra settings, and a focused single-panel layout showing the active sentence highlight.

## Project Structure

```text
d:\Projects\chrome_extension\
├── manifest.json               # Manifest V3 config (sidePanel, activeTab, scripting, tabs, tts)
├── icons/                      # Extension icons (16, 48, 128 px)
├── background/
│   └── service-worker.js       # Side Panel open behavior, script injection, tab change events
├── content/
│   └── page-bridge.js          # Verbatim Google Slides & Webpage text extractor
├── lib/
│   ├── playback-state.js       # Pure sentence navigation & playback state transitions
│   ├── sentence-utils.js       # Sentence segmentation (Intl.Segmenter + abbreviation handling)
│   └── tts-client.js           # Single-voice chrome.tts wrapper with word-offset tracking
└── sidepanel/
    ├── sidepanel.html          # Simplified Side Panel UI
    ├── sidepanel.css           # Side Panel styles
    └── sidepanel.js            # Side Panel controller
```

## How to Load & Test Locally in Chrome

1. Open Chrome and navigate to `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select `d:\Projects\chrome_extension`.
4. Open a **Google Slides** presentation (select any slide) or any normal webpage, then click the **SlideVoice** toolbar icon.
5. Use **Play**, **Pause**, **Resume**, **Stop**, **Previous**, and **Next** to control sentence-by-sentence reading.

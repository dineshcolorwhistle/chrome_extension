/**
 * SlideVoice Content Bridge (Google Slides & General Webpages)
 * - Detects Google Slides (edit, viewer/preview, present) vs standard webpage
 * - Extracts visible slide text, speaker notes, slide stage bounding box, and slide index/count
 * - Safely steps slides (prev/next) without typing into active textboxes
 * - Extracts structured main-content sections and meaningful visible images on webpages
 */
(() => {
  if (window.__SLIDEVOICE_BRIDGE_INSTALLED__) return;
  window.__SLIDEVOICE_BRIDGE_INSTALLED__ = true;

  const MAX_SECTION_CHARS = 1200;

  function isGoogleSlidesPage() {
    return (
      window.location.hostname === 'docs.google.com' &&
      window.location.pathname.startsWith('/presentation/')
    );
  }

  function detectSlidesMode() {
    const path = window.location.pathname;
    if (path.includes('/present') || document.querySelector('.punch-full-screen-element')) {
      return 'present';
    }
    if (path.includes('/preview') || path.includes('/pub') || path.includes('/embed')) {
      return 'viewer';
    }
    return 'edit';
  }

  function isElementVisible(el) {
    if (!el || !(el instanceof Element)) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function clampRectToViewport(rect) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(0, Math.round(rect.left));
    const top = Math.max(0, Math.round(rect.top));
    const right = Math.min(vw, Math.round(rect.right));
    const bottom = Math.min(vh, Math.round(rect.bottom));
    const width = right - left;
    const height = bottom - top;
    if (width < 180 || height < 110) return null;
    return {
      x: left,
      y: top,
      width,
      height,
      viewportWidth: vw,
      viewportHeight: vh,
      dpr: window.devicePixelRatio || 1,
    };
  }

  function findGoogleSlidesStageElement() {
    const selectors = [
      '.punch-viewer-svgpage-svgcontainer',
      '.punch-viewer-content',
      '.punch-present-iframe',
      '#canvas-container .sketchy-viewer-container',
      '#workspace-container svg',
      '#canvas-container svg',
      '#workspace-container',
      '#canvas-container',
    ];

    let bestEl = null;
    let bestArea = 0;

    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (!isElementVisible(el)) continue;
        const rect = el.getBoundingClientRect();
        const area = rect.width * rect.height;
        if (rect.width >= 220 && rect.height >= 140 && area > bestArea) {
          bestArea = area;
          bestEl = el;
        }
      }
      if (bestEl) break;
    }
    return bestEl;
  }

  function getFilmstripThumbnails() {
    const selectors = [
      '.punch-filmstrip-scroll [role="option"]',
      '.punch-filmstrip-scroll .punch-filmstrip-thumbnail',
      '[role="listbox"] [role="option"]',
    ];
    for (const sel of selectors) {
      const items = Array.from(document.querySelectorAll(sel)).filter(isElementVisible);
      if (items.length > 0) return items;
    }
    return [];
  }

  function detectSlidePosition() {
    // 1. Check filmstrip thumbnails in edit mode
    const thumbs = getFilmstripThumbnails();
    if (thumbs.length > 0) {
      let activeIdx = thumbs.findIndex((el) => el.getAttribute('aria-selected') === 'true');
      if (activeIdx === -1) {
        activeIdx = thumbs.findIndex((el) =>
          el.className?.toString().includes('selected')
        );
      }
      return {
        slideIndex: activeIdx >= 0 ? activeIdx + 1 : 1,
        totalSlides: thumbs.length,
        source: 'filmstrip',
      };
    }

    // 2. Check viewer/present slide counter text (e.g., "3 / 12" or "Slide 3 of 12")
    const counterCandidates = document.querySelectorAll(
      '.punch-viewer-nav-rounded-container, .punch-viewer-page-label, [aria-label*="Slide"], [role="status"]'
    );
    for (const el of counterCandidates) {
      const raw = `${el.getAttribute('aria-label') || ''} ${el.textContent || ''}`.trim();
      const m = raw.match(/(?:slide\s*)?(\d+)\s*(?:\/|of)\s*(\d+)/i);
      if (m) {
        return {
          slideIndex: parseInt(m[1], 10),
          totalSlides: parseInt(m[2], 10),
          source: 'counter',
        };
      }
    }

    // 3. Fallback: URL hash
    const hashMatch = window.location.hash.match(/slide=id\.([a-zA-Z0-9_-]+)/);
    return {
      slideIndex: 1,
      totalSlides: null,
      slideId: hashMatch ? hashMatch[1] : window.location.hash || '1',
      source: 'hash',
    };
  }

  function getSlideIdToken() {
    const hashMatch = window.location.hash.match(/slide=id\.([a-zA-Z0-9_-]+)/);
    if (hashMatch) return hashMatch[1];

    const selectedThumb = document.querySelector(
      '.punch-filmstrip-scroll [aria-selected="true"], [role="option"][aria-selected="true"]'
    );
    if (selectedThumb) {
      return (
        selectedThumb.id ||
        selectedThumb.getAttribute('aria-label') ||
        selectedThumb.textContent?.trim() ||
        ''
      );
    }

    const pos = detectSlidePosition();
    return `${pos.slideIndex}/${pos.totalSlides || '?'}`;
  }

  function cleanLines(lines) {
    const seen = new Set();
    const out = [];
    for (const raw of lines) {
      const text = String(raw || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 1) continue;
      if (seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  }

  function extractGoogleSlideText(stageEl) {
    const root = stageEl || document.querySelector('#workspace-container') || document.body;
    const collected = [];

    // 1. SVG text nodes and accessibility labels rendered in Google Slides canvas/SVG
    const svgTextNodes = root.querySelectorAll('svg text, svg tspan, [role="img"][aria-label], [aria-label]');
    for (const node of svgTextNodes) {
      if (!isElementVisible(node)) continue;
      // Skip toolbar/button chrome labels
      if (node.closest('[role="toolbar"], .punch-viewer-nav-rounded-container, .docs-menubar')) {
        continue;
      }
      const aria = node.getAttribute('aria-label');
      if (aria && !/^(slide|next|previous|play|pause|zoom|settings|present)/i.test(aria.trim())) {
        collected.push(aria);
      }
      if (node.tagName.toLowerCase() === 'text') {
        const txt = node.textContent;
        if (txt) collected.push(txt);
      }
    }

    // 2. HTML text blocks inside present/viewer containers
    const htmlBlocks = root.querySelectorAll(
      '.sketchy-text-content-text, .punch-viewer-svgpage-a11y-text, .punch-present-slide [role="heading"], .punch-present-slide p'
    );
    for (const block of htmlBlocks) {
      if (!isElementVisible(block)) continue;
      collected.push(block.textContent);
    }

    return cleanLines(collected).join('\n');
  }

  function extractSpeakerNotes() {
    const selectors = [
      '#speakernotes .sketchy-text-content-text',
      '#speakernotes',
      '.punch-speakernotes-text',
      '[aria-label="Speaker notes"] [contenteditable="true"]',
      '[aria-label="Speaker notes"]',
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (!el || !isElementVisible(el)) continue;
      const text = (el.innerText || el.textContent || '')
        .replace(/Click to add speaker notes/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) return text;
    }
    return '';
  }

  function extractGoogleSlideState() {
    const mode = detectSlidesMode();
    const stageEl = findGoogleSlidesStageElement();
    const stageRect = stageEl ? clampRectToViewport(stageEl.getBoundingClientRect()) : null;
    const pos = detectSlidePosition();
    const slideText = extractGoogleSlideText(stageEl);
    const speakerNotes = extractSpeakerNotes();
    const slideId = getSlideIdToken();

    return {
      pageType: 'google-slides',
      mode,
      title: document.title.replace(/\s*-\s*Google Slides\s*$/i, '').trim() || 'Google Slides',
      url: window.location.href,
      slideIndex: pos.slideIndex,
      totalSlides: pos.totalSlides,
      slideId,
      slideText,
      speakerNotes,
      stageRect,
    };
  }

  function blurEditableFocus() {
    const active = document.activeElement;
    if (!active) return;
    if (
      active instanceof HTMLInputElement ||
      active instanceof HTMLTextAreaElement ||
      active.isContentEditable ||
      active.getAttribute('role') === 'textbox'
    ) {
      active.blur();
    }
    if (document.body?.focus) {
      document.body.focus({ preventScroll: true });
    }
  }

  function getSlideSignature() {
    const state = extractGoogleSlideState();
    return `${state.slideId}|${state.slideIndex}|${state.slideText.slice(0, 140)}`;
  }

  async function waitForSlideChange(previousSig, timeoutMs = 900) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      await new Promise((r) => setTimeout(r, 110));
      const nextSig = getSlideSignature();
      if (nextSig !== previousSig) {
        // Allow brief settle for slide images/SVGs to finish painting
        await new Promise((r) => setTimeout(r, 220));
        return true;
      }
    }
    return false;
  }

  async function stepGoogleSlide(direction) {
    const beforeState = extractGoogleSlideState();
    const beforeSig = getSlideSignature();

    if (
      direction === 'next' &&
      beforeState.totalSlides &&
      beforeState.slideIndex >= beforeState.totalSlides
    ) {
      return { ok: true, moved: false, atEnd: true, state: beforeState };
    }
    if (direction === 'prev' && beforeState.slideIndex <= 1 && beforeState.totalSlides) {
      return { ok: true, moved: false, atStart: true, state: beforeState };
    }

    blurEditableFocus();

    // Strategy 1: Filmstrip thumbnails (cleanest in edit mode)
    const thumbs = getFilmstripThumbnails();
    if (thumbs.length > 0) {
      let currentIdx = thumbs.findIndex((el) => el.getAttribute('aria-selected') === 'true');
      if (currentIdx === -1 && beforeState.slideIndex >= 1) {
        currentIdx = beforeState.slideIndex - 1;
      }
      const targetIdx = direction === 'next' ? currentIdx + 1 : currentIdx - 1;
      if (targetIdx < 0) {
        return { ok: true, moved: false, atStart: true, state: beforeState };
      }
      if (targetIdx >= thumbs.length) {
        return { ok: true, moved: false, atEnd: true, state: beforeState };
      }
      const targetThumb = thumbs[targetIdx];
      targetThumb.scrollIntoView({ block: 'nearest' });
      targetThumb.click();
      const changed = await waitForSlideChange(beforeSig);
      if (changed) {
        return { ok: true, moved: true, state: extractGoogleSlideState() };
      }
    }

    // Strategy 2: Viewer/present next or previous buttons
    const buttonSelectors =
      direction === 'next'
        ? [
            '[aria-label*="Next slide" i]',
            '[data-tooltip*="Next" i]',
            '.punch-viewer-nav-next',
            '[aria-label="Next"]',
          ]
        : [
            '[aria-label*="Previous slide" i]',
            '[data-tooltip*="Previous" i]',
            '.punch-viewer-nav-prev',
            '[aria-label="Previous"]',
          ];

    for (const sel of buttonSelectors) {
      const btn = document.querySelector(sel);
      if (btn && isElementVisible(btn) && btn.getAttribute('aria-disabled') !== 'true') {
        btn.click();
        const changed = await waitForSlideChange(beforeSig);
        if (changed) {
          return { ok: true, moved: true, state: extractGoogleSlideState() };
        }
      }
    }

    // Strategy 3: Keyboard navigation outside textboxes
    const key = direction === 'next' ? 'PageDown' : 'PageUp';
    const keyCode = direction === 'next' ? 34 : 33;
    const target = findGoogleSlidesStageElement() || document.body || document.documentElement;
    for (const type of ['keydown', 'keyup']) {
      target.dispatchEvent(
        new KeyboardEvent(type, {
          key,
          code: key,
          keyCode,
          which: keyCode,
          bubbles: true,
          cancelable: true,
        })
      );
    }

    const changed = await waitForSlideChange(beforeSig);
    return {
      ok: true,
      moved: changed,
      atEnd: direction === 'next' && !changed,
      atStart: direction === 'prev' && !changed,
      state: extractGoogleSlideState(),
    };
  }

  // ---------- General Webpage Extraction ----------

  function isBoilerplateElement(el) {
    if (!el || !(el instanceof Element)) return true;
    const tag = el.tagName.toLowerCase();
    if (['nav', 'header', 'footer', 'aside', 'script', 'style', 'noscript', 'svg'].includes(tag)) {
      return true;
    }
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (['navigation', 'banner', 'complementary', 'dialog', 'alertdialog'].includes(role)) {
      return true;
    }
    const cls = `${el.id || ''} ${el.className || ''}`.toLowerCase();
    return /\b(nav|navbar|sidebar|footer|cookie|consent|popup|modal|ad-|advert|promo|breadcrumb)\b/.test(
      cls
    );
  }

  function findWebpageMainRoot() {
    const candidates = [
      document.querySelector('article'),
      document.querySelector('main'),
      document.querySelector('[role="main"]'),
      document.querySelector('.article-content, .post-content, .entry-content, #content'),
    ].filter((el) => el && isElementVisible(el));

    if (candidates.length > 0) {
      candidates.sort(
        (a, b) => (b.innerText || '').trim().length - (a.innerText || '').trim().length
      );
      if ((candidates[0].innerText || '').trim().length > 120) {
        return candidates[0];
      }
    }
    return document.body;
  }

  function getImageCaption(img) {
    const fig = img.closest('figure');
    const captionEl = fig?.querySelector('figcaption');
    if (captionEl) return (captionEl.textContent || '').replace(/\s+/g, ' ').trim();
    return (img.getAttribute('title') || '').trim();
  }

  function extractWebpageSections() {
    const root = findWebpageMainRoot();
    if (!root) {
      return {
        pageType: 'webpage',
        title: document.title || 'Webpage',
        url: window.location.href,
        sections: [],
      };
    }

    const blockSelector = 'h1, h2, h3, h4, p, li, blockquote, pre, td, th, img, figure';
    const elements = Array.from(root.querySelectorAll(blockSelector));

    const sections = [];
    let currentHeading = document.title || 'Page Content';
    let bufferText = [];
    let bufferImages = [];
    let firstAnchorIndex = -1;
    let charCount = 0;

    // Assign temporary markers on section anchor elements so we can scroll them into view later
    const anchorNodes = [];

    function flushSection() {
      const text = bufferText.join('\n').trim();
      if (!text && bufferImages.length === 0) return;
      sections.push({
        index: sections.length + 1,
        heading: currentHeading,
        text,
        imageHints: bufferImages.slice(0, 4),
        anchorIndex: firstAnchorIndex,
      });
      bufferText = [];
      bufferImages = [];
      firstAnchorIndex = -1;
      charCount = 0;
    }

    for (const el of elements) {
      if (!isElementVisible(el)) continue;
      // Avoid double-reading nested elements (e.g., p inside li or img inside figure)
      if (el.closest('nav, header, footer, aside') || isBoilerplateElement(el)) continue;

      const tag = el.tagName.toLowerCase();

      if (tag === 'img') {
        const rect = el.getBoundingClientRect();
        const natW = el.naturalWidth || rect.width;
        const natH = el.naturalHeight || rect.height;
        // Skip tiny icons, avatars, and spacer images
        if (natW < 140 || natH < 100 || rect.width < 100 || rect.height < 80) continue;

        const alt = (el.getAttribute('alt') || '').trim();
        const caption = getImageCaption(el);
        const anchorId = anchorNodes.length;
        anchorNodes.push(el);
        el.dataset.slidevoiceAnchor = String(anchorId);
        if (firstAnchorIndex === -1) firstAnchorIndex = anchorId;

        bufferImages.push({
          alt,
          caption,
          src: el.currentSrc || el.src || '',
          anchorIndex: anchorId,
        });
        continue;
      }

      if (tag === 'figure') {
        continue; // Child img & figcaption are handled directly
      }

      // Skip if nested inside another matched p/li/blockquote already processed
      if (el.parentElement?.closest('p, li, blockquote, pre')) continue;

      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length < 3) continue;

      if (/^h[1-4]$/.test(tag)) {
        if (charCount > 180 || bufferImages.length > 0) {
          flushSection();
        }
        currentHeading = text;
        const anchorId = anchorNodes.length;
        anchorNodes.push(el);
        el.dataset.slidevoiceAnchor = String(anchorId);
        if (firstAnchorIndex === -1) firstAnchorIndex = anchorId;
        bufferText.push(text);
        charCount += text.length + 1;
        continue;
      }

      if (charCount + text.length > MAX_SECTION_CHARS && charCount > 150) {
        flushSection();
      }

      if (firstAnchorIndex === -1) {
        const anchorId = anchorNodes.length;
        anchorNodes.push(el);
        el.dataset.slidevoiceAnchor = String(anchorId);
        firstAnchorIndex = anchorId;
      }

      bufferText.push(text);
      charCount += text.length + 1;
    }

    flushSection();

    // Fallback: if structured query missed text on a custom JS site, grab clean innerText
    if (sections.length === 0) {
      const raw = (root.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
      if (raw) {
        for (let i = 0; i < raw.length; i += MAX_SECTION_CHARS) {
          sections.push({
            index: sections.length + 1,
            heading: document.title || 'Page Content',
            text: raw.slice(i, i + MAX_SECTION_CHARS),
            imageHints: [],
            anchorIndex: -1,
          });
        }
      }
    }

    return {
      pageType: 'webpage',
      title: document.title || 'Webpage',
      url: window.location.href,
      sections,
    };
  }

  async function scrollSectionIntoView(anchorIndex) {
    if (anchorIndex === undefined || anchorIndex === null || anchorIndex < 0) {
      return { ok: true, scrolled: false };
    }
    const target = document.querySelector(`[data-slidevoice-anchor="${anchorIndex}"]`);
    if (!target) return { ok: true, scrolled: false };
    target.scrollIntoView({ behavior: 'instant', block: 'center' });
    await new Promise((r) => setTimeout(r, 150));
    return { ok: true, scrolled: true };
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    (async () => {
      try {
        switch (message?.type) {
          case 'SLIDEVOICE_PING':
            sendResponse({ ok: true });
            break;

          case 'DETECT_PAGE_CONTEXT': {
            if (isGoogleSlidesPage()) {
              const state = extractGoogleSlideState();
              sendResponse({ ok: true, context: state });
            } else {
              const page = extractWebpageSections();
              sendResponse({
                ok: true,
                context: {
                  pageType: 'webpage',
                  title: page.title,
                  url: page.url,
                  totalSections: page.sections.length,
                  hasImages: page.sections.some((s) => s.imageHints?.length > 0),
                },
              });
            }
            break;
          }

          case 'EXTRACT_SLIDE': {
            if (!isGoogleSlidesPage()) {
              throw new Error('Active tab is not a Google Slides presentation.');
            }
            sendResponse({ ok: true, slide: extractGoogleSlideState() });
            break;
          }

          case 'STEP_SLIDE': {
            if (!isGoogleSlidesPage()) {
              throw new Error('Active tab is not a Google Slides presentation.');
            }
            const res = await stepGoogleSlide(message.direction === 'prev' ? 'prev' : 'next');
            sendResponse(res);
            break;
          }

          case 'EXTRACT_WEBPAGE': {
            sendResponse({ ok: true, page: extractWebpageSections() });
            break;
          }

          case 'SCROLL_TO_SECTION': {
            const res = await scrollSectionIntoView(message.anchorIndex);
            sendResponse(res);
            break;
          }

          default:
            sendResponse({ ok: false, error: `Unknown bridge command: ${message?.type}` });
        }
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  });
})();

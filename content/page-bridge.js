/**
 * SlideVoice Content Bridge (Google Slides & General Webpages)
 * - Extracts ONLY the active/selected Google Slide's visible textual content verbatim
 * - Extracts main visible content (or user-highlighted selection) on normal webpages verbatim
 * - Notifies the Side Panel when the selected Google Slide or webpage text selection changes
 */
(() => {
  const BRIDGE_VERSION = 4;
  if (window.__SLIDEVOICE_BRIDGE_VERSION__ === BRIDGE_VERSION) return;
  if (typeof window.__SLIDEVOICE_CLEANUP__ === 'function') {
    try {
      window.__SLIDEVOICE_CLEANUP__();
    } catch {
      // Ignore cleanup errors from older bridge instances
    }
  }
  window.__SLIDEVOICE_BRIDGE_VERSION__ = BRIDGE_VERSION;
  window.__SLIDEVOICE_BRIDGE_INSTALLED__ = true;

  const SLIDE_CHROME_SELECTOR = [
    '#speakernotes',
    '.punch-speakernotes-container',
    '.punch-filmstrip-scroll',
    '[role="toolbar"]',
    '[role="menubar"]',
    '[role="menu"]',
    '[role="listbox"]',
    '[role="complementary"]',
    '[role="dialog"]',
    '[role="alertdialog"]',
    '[role="tooltip"]',
    '[role="status"]',
    '.docs-menubar',
    '.docs-titlebar-buttons',
    '#docs-header',
    '#docs-chrome',
    '.docs-titlebar-container',
    '.punch-viewer-nav-rounded-container',
    '.punch-viewer-toolbox',
    '.sketchy-ruler',
    '.docs-companion-app-switcher-container',
  ].join(', ');

  const WEBPAGE_BLOCK_SELECTOR = 'h1, h2, h3, h4, h5, h6, p, li, blockquote, pre, dt, dd, td, th';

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

  function isElementVisible(el, doc = document, stopAt = null) {
    if (!el || !(el instanceof Element)) return false;
    const win = doc.defaultView || window;
    const style = win.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
      return false;
    }
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;

    // Check ancestor opacity (SVG <g> opacity:0 does not inherit to child getComputedStyle)
    let parent = el.parentElement;
    while (parent && parent !== stopAt && parent !== doc.documentElement) {
      if (win.getComputedStyle(parent).opacity === '0') {
        return false;
      }
      parent = parent.parentElement;
    }
    return true;
  }

  function isInViewport(el, doc = document) {
    const win = doc.defaultView || window;
    const rect = el.getBoundingClientRect();
    return (
      rect.right > 0 &&
      rect.left < win.innerWidth &&
      rect.bottom > 0 &&
      rect.top < win.innerHeight
    );
  }

  function getActiveSlideDocumentAndStage() {
    // Present/embed mode often renders the active presentation inside a same-origin iframe
    const presentIframe = document.querySelector('.punch-present-iframe');
    if (presentIframe && isElementVisible(presentIframe)) {
      try {
        const iframeDoc = presentIframe.contentDocument;
        if (iframeDoc?.body) {
          const candidates = findStageCandidates(iframeDoc);
          return { doc: iframeDoc, candidates: candidates.length ? candidates : [iframeDoc.body] };
        }
      } catch {
        // Cross-origin iframe fallback; stay in top document
      }
    }

    return {
      doc: document,
      candidates: findStageCandidates(document),
    };
  }

  function findStageCandidates(doc) {
    const selectors = [
      '.punch-viewer-svgpage-svgcontainer',
      '.punch-viewer-svgpage',
      '.punch-viewer-content',
      '#canvas-container .sketchy-viewer-container',
      '#canvas-container',
      '#pages',
      '#workspace-container',
    ];

    const seen = new Set();
    const candidates = [];

    for (const sel of selectors) {
      const nodes = Array.from(doc.querySelectorAll(sel))
        .filter((el) => {
          if (seen.has(el) || el.closest(SLIDE_CHROME_SELECTOR)) return false;
          if (!isElementVisible(el, doc) || !isInViewport(el, doc)) return false;
          const rect = el.getBoundingClientRect();
          return rect.width >= 200 && rect.height >= 120;
        })
        .sort((a, b) => {
          const ra = a.getBoundingClientRect();
          const rb = b.getBoundingClientRect();
          return rb.width * rb.height - ra.width * ra.height;
        });

      for (const el of nodes) {
        seen.add(el);
        candidates.push(el);
      }
    }

    if (doc.body && !seen.has(doc.body)) {
      candidates.push(doc.body);
    }
    return candidates;
  }

  function getElementClassString(el) {
    if (!el) return '';
    return el.getAttribute?.('class') || (typeof el.className === 'string' ? el.className : el.className?.baseVal || '');
  }

  function getFilmstripThumbnails() {
    const selectors = [
      '.punch-filmstrip-scroll [role="option"]',
      '.punch-filmstrip-scroll .punch-filmstrip-thumbnail',
      '.punch-filmstrip-thumbnail',
      '[role="listbox"] [role="option"]',
    ];
    for (const sel of selectors) {
      const items = Array.from(document.querySelectorAll(sel)).filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });
      if (items.length > 0) return items;
    }
    return [];
  }

  function isThumbnailSelected(el) {
    if (!el) return false;
    if (el.getAttribute('aria-selected') === 'true' || el.getAttribute('aria-current') === 'true') {
      return true;
    }
    const cls = getElementClassString(el);
    if (/\b(?:punch-filmstrip-thumbnail-selected|selected|active)\b/i.test(cls)) {
      return true;
    }
    if (el.closest('[aria-selected="true"], [aria-current="true"]')) {
      return true;
    }
    if (
      el.querySelector(
        '[aria-selected="true"], [aria-current="true"], [class*="thumbnail-selected"], [class*="selected"]'
      )
    ) {
      return true;
    }
    // Check blue selection border stroke on SVG filmstrip thumbnail
    const borderRect = el.querySelector('.punch-filmstrip-thumbnail-border, rect[stroke]');
    if (borderRect) {
      const stroke = (borderRect.getAttribute('stroke') || '').toLowerCase();
      const strokeWidth = parseFloat(borderRect.getAttribute('stroke-width') || '0');
      if ((stroke === '#1a73e8' || stroke === '#4285f4' || stroke.includes('26, 115, 232')) && strokeWidth >= 1.5) {
        return true;
      }
    }
    return false;
  }

  function extractSlideIdFromUrl() {
    const hashMatch = window.location.hash.match(/slide=id\.([a-zA-Z0-9_-]+)/);
    if (hashMatch) return hashMatch[1];
    const searchMatch = window.location.search.match(/slide=id\.([a-zA-Z0-9_-]+)/);
    return searchMatch ? searchMatch[1] : null;
  }

  function detectSlidePosition(doc = document) {
    // 1. Check ARIA posinset/setsize on active filmstrip option first (works even when hidden for a11y)
    const ariaSelected = document.querySelector(
      '.punch-filmstrip-scroll [aria-selected="true"], [role="listbox"] [role="option"][aria-selected="true"]'
    );
    if (ariaSelected) {
      const posVal = parseInt(ariaSelected.getAttribute('aria-posinset') || '', 10);
      const sizeVal = parseInt(ariaSelected.getAttribute('aria-setsize') || '', 10);
      if (Number.isFinite(posVal) && posVal >= 1) {
        return {
          slideIndex: posVal,
          totalSlides: Number.isFinite(sizeVal) && sizeVal >= posVal ? sizeVal : null,
          source: 'aria-posinset',
        };
      }
    }

    const thumbs = getFilmstripThumbnails();
    if (thumbs.length > 0) {
      let activeIdx = thumbs.findIndex(isThumbnailSelected);
      if (activeIdx === -1) {
        const tabIndexed = thumbs.filter((el) => el.getAttribute('tabindex') === '0');
        if (tabIndexed.length === 1) {
          activeIdx = thumbs.indexOf(tabIndexed[0]);
        }
      }
      return {
        slideIndex: activeIdx >= 0 ? activeIdx + 1 : 1,
        totalSlides: thumbs.length,
        source: 'filmstrip',
      };
    }

    const counterCandidates = doc.querySelectorAll(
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

    const urlSlideId = extractSlideIdFromUrl();
    return {
      slideIndex: 1,
      totalSlides: null,
      slideId: urlSlideId || window.location.hash || '1',
      source: 'hash',
    };
  }

  function getSlideIdToken(doc = document) {
    const urlSlideId = extractSlideIdFromUrl();
    if (urlSlideId) return urlSlideId;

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

    const pos = detectSlidePosition(doc);
    return `${pos.slideIndex}/${pos.totalSlides || '?'}`;
  }

  function normalizeTextFragment(raw) {
    return String(raw || '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function stripLeadingBulletGlyph(line) {
    // Remove purely decorative bullet markers so TTS doesn't speak "bullet" before list items
    return line.replace(/^[\u2022\u25e6\u25aa\u25ab\u25cf\u25cb\u2023\u2043▪▫•◦‣⁃]\s*/, '').trim();
  }

  /**
   * Group visible SVG <text> items geometrically so inline spans on one line stay together,
   * wrapped continuation lines inside the same paragraph join with a space, and distinct
   * paragraphs/textboxes preserve line breaks.
   */
  function extractSvgTextBlocks(root, doc, { allowZeroOpacity = false, ignoreViewport = false } = {}) {
    const svgTextNodes = Array.from(
      root.tagName?.toLowerCase() === 'svg'
        ? root.querySelectorAll('text')
        : root.querySelectorAll('svg text')
    );
    const items = [];

    for (const node of svgTextNodes) {
      if (node.closest(SLIDE_CHROME_SELECTOR)) continue;
      if (allowZeroOpacity) {
        const win = doc.defaultView || window;
        const style = win.getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
          continue;
        }
        if (!ignoreViewport && !isInViewport(node, doc)) continue;
      } else {
        if (!isElementVisible(node, doc, root)) continue;
        if (!ignoreViewport && !isInViewport(node, doc)) continue;
      }

      const raw = String(node.textContent || '').replace(/\u00a0/g, ' ');
      const trimmed = raw.replace(/\s+/g, ' ').trim();
      if (!trimmed) continue;

      const rect = node.getBoundingClientRect();
      // Skip duplicate overlapping text shadow/clone nodes rendered at virtually the same spot
      const isDuplicateAtSameSpot = items.some(
        (prev) =>
          prev.trimmed === trimmed &&
          Math.abs(prev.rect.left - rect.left) <= 4 &&
          Math.abs(prev.rect.top - rect.top) <= 4
      );
      if (isDuplicateAtSameSpot) continue;

      items.push({
        raw,
        trimmed,
        rect,
        groupEl: node.closest('.sketchy-text-content-text') || node.closest('g'),
      });
    }

    if (items.length === 0) return [];

    // First merge spans sitting on the same visual line
    const lines = [];
    for (const item of items) {
      const prevLine = lines[lines.length - 1];
      if (prevLine) {
        const prevMidY = prevLine.rect.top + prevLine.rect.height / 2;
        const currMidY = item.rect.top + item.rect.height / 2;
        const lineTol = Math.max(prevLine.rect.height, item.rect.height) * 0.45;
        const sameLine = Math.abs(currMidY - prevMidY) <= lineTol && item.rect.left >= prevLine.rect.left - 4;

        if (sameLine) {
          const gap = item.rect.left - prevLine.rect.right;
          const minHeight = Math.min(prevLine.rect.height, item.rect.height);
          const hasExplicitSpace = /\s$/.test(prevLine.raw) || /^\s/.test(item.raw);
          const separator = hasExplicitSpace || gap > minHeight * 0.15 ? ' ' : '';
          prevLine.text = `${prevLine.text}${separator}${item.trimmed}`.replace(/\s+/g, ' ').trim();
          prevLine.raw = `${prevLine.raw}${separator}${item.raw}`;
          prevLine.rect = {
            left: Math.min(prevLine.rect.left, item.rect.left),
            top: Math.min(prevLine.rect.top, item.rect.top),
            right: Math.max(prevLine.rect.right, item.rect.right),
            bottom: Math.max(prevLine.rect.bottom, item.rect.bottom),
            height: Math.max(prevLine.rect.height, item.rect.height),
          };
          continue;
        }
      }

      lines.push({
        text: item.trimmed,
        raw: item.raw,
        rect: {
          left: item.rect.left,
          top: item.rect.top,
          right: item.rect.right,
          bottom: item.rect.bottom,
          height: item.rect.height,
        },
        groupEl: item.groupEl,
      });
    }

    // Merge wrapped lines belonging to the same paragraph/textbox while keeping paragraph breaks
    const blocks = [];
    for (const line of lines) {
      const cleanLine = stripLeadingBulletGlyph(line.text);
      if (!cleanLine) continue;

      const prevBlock = blocks[blocks.length - 1];
      if (prevBlock) {
        const verticalGap = line.rect.top - prevBlock.lastRect.bottom;
        const avgHeight = (prevBlock.lastRect.height + line.rect.height) / 2;
        const sameGroup = Boolean(prevBlock.groupEl && prevBlock.groupEl === line.groupEl);
        const prevEndsSentence = /[.!?]["')\]]*$/.test(prevBlock.text);
        const startsWithBullet = /^[\u2022\u25e6\u25aa\u25ab\u25cf\u25cb\u2023\u2043▪▫•◦‣⁃\-*]\s/.test(
          line.text
        );
        const isTightWrap = verticalGap >= -avgHeight * 0.3 && verticalGap <= avgHeight * 0.75;

        if ((sameGroup || isTightWrap) && !prevEndsSentence && !startsWithBullet) {
          prevBlock.text = `${prevBlock.text} ${cleanLine}`.replace(/\s+/g, ' ').trim();
          prevBlock.lastRect = line.rect;
          prevBlock.groupEl = line.groupEl;
          continue;
        }
      }

      blocks.push({
        text: cleanLine,
        lastRect: line.rect,
        groupEl: line.groupEl,
      });
    }

    return blocks.map((b) => b.text);
  }

  const NON_CONTENT_ARIA_RE =
    /^(?:slide(?:\s+\d+)?(?:\s+of\s+\d+)?|page(?:\s+\d+)?|text\s*box|shape|rectangle|rounded\s*rectangle|oval|circle|ellipse|triangle|line|arrow|group|image|picture|photo|chart|table|diagram|connector|canvas|selection|resize(?:\s+\w+)*|rotate(?:\s+\w+)*|drag|move|close|menu|more|options?|help|zoom|undo|redo|comments?|speaker\s*notes|present|slideshow|enhance\s+this\s+slide|ask\s+google)$/i;

  const ARIA_SHAPE_PREFIX_RE = /^(?:text\s*box|title|subtitle|body|shape|placeholder)\s*:\s*/i;

  function extractAriaLabelBlocks(root) {
    const nodes = Array.from(root.querySelectorAll('[aria-label]'));
    const collected = [];

    for (const node of nodes) {
      if (node.closest(SLIDE_CHROME_SELECTOR)) continue;
      if (
        node.closest(
          '[role="button"], [role="menuitem"], [role="option"], [role="tab"], [role="slider"], [role="scrollbar"], [role="combobox"], [role="spinbutton"], [role="searchbox"], button, input, textarea, select, .docs-title-input'
        )
      ) {
        continue;
      }
      const cls = getElementClassString(node);
      if (/\b(?:handle|resize|rotate|cursor|ruler|docs-ui|goog-)\b/i.test(cls)) continue;

      let label = normalizeTextFragment(node.getAttribute('aria-label'));
      if (!label) continue;
      if (NON_CONTENT_ARIA_RE.test(label)) continue;

      label = label.replace(ARIA_SHAPE_PREFIX_RE, '').trim();
      label = stripLeadingBulletGlyph(label);
      if (!label || NON_CONTENT_ARIA_RE.test(label)) continue;

      const isNestedDuplicate = collected.some(
        (item) => item.text === label || (item.node.contains(node) && item.text.includes(label))
      );
      if (isNestedDuplicate) continue;

      collected.push({ node, text: label });
    }

    return collected.map((item) => item.text);
  }

  function extractFromSingleStage(root, doc) {
    if (!root) return '';

    // 1. Primary: Visible SVG <text> nodes from active slide stage
    const svgBlocks = extractSvgTextBlocks(root, doc);
    if (svgBlocks.length > 0) {
      return svgBlocks.join('\n');
    }

    // 2. HTML/A11y text blocks inside present/viewer/sketchy containers
    const htmlBlocks = Array.from(
      root.querySelectorAll(
        '.punch-present-slide h1, .punch-present-slide h2, .punch-present-slide p, .punch-present-slide li, .punch-viewer-svgpage-a11y-text, .punch-viewer-svgpage-a11yelement, .sketchy-text-content-text'
      )
    );
    const collected = [];
    for (const block of htmlBlocks) {
      if (block.closest(SLIDE_CHROME_SELECTOR)) continue;
      const childTextNodes = Array.from(block.querySelectorAll('text, span, p, li'));
      const rawText =
        childTextNodes.length > 0
          ? childTextNodes.map((n) => normalizeTextFragment(n.textContent)).filter(Boolean).join(' ')
          : normalizeTextFragment(block.innerText || block.textContent);
      const txt = stripLeadingBulletGlyph(rawText);
      if (txt && !collected.includes(txt)) collected.push(txt);
    }
    if (collected.length > 0) {
      return collected.join('\n');
    }

    // 3. Transparent or offscreen SVG <text> accessibility overlay
    const overlayBlocks = extractSvgTextBlocks(root, doc, {
      allowZeroOpacity: true,
      ignoreViewport: true,
    });
    if (overlayBlocks.length > 0) {
      return overlayBlocks.join('\n');
    }

    // 4. Accessibility aria-label text (for path-outlined fonts or canvas-rendered slides)
    const ariaBlocks = extractAriaLabelBlocks(root);
    if (ariaBlocks.length > 0) {
      return ariaBlocks.join('\n');
    }

    return '';
  }

  function extractGoogleSlideText(doc, candidates) {
    const stageList =
      Array.isArray(candidates) && candidates.length > 0
        ? candidates
        : [doc.querySelector('#canvas-container') || doc.body].filter(Boolean);

    for (const stage of stageList) {
      const text = extractFromSingleStage(stage, doc);
      if (text) return text;
    }

    return '';
  }

  function getSelectedTextIfInsideSlide(doc) {
    try {
      const sel = doc.defaultView?.getSelection?.() || window.getSelection();
      if (!sel || sel.isCollapsed) return '';
      const anchorEl =
        sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode?.parentElement;
      if (anchorEl && anchorEl.closest(SLIDE_CHROME_SELECTOR)) {
        return '';
      }
      return String(sel.toString() || '').replace(/\r\n/g, '\n').trim();
    } catch {
      return '';
    }
  }

  function clampStageRect(stageEl, doc) {
    if (!stageEl) return null;
    const rect = stageEl.getBoundingClientRect();
    let offsetX = 0;
    let offsetY = 0;
    if (doc !== document) {
      const iframe = document.querySelector('.punch-present-iframe');
      if (iframe) {
        const ir = iframe.getBoundingClientRect();
        offsetX = ir.left;
        offsetY = ir.top;
      }
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const left = Math.max(0, Math.round(rect.left + offsetX));
    const top = Math.max(0, Math.round(rect.top + offsetY));
    const right = Math.min(vw, Math.round(rect.right + offsetX));
    const bottom = Math.min(vh, Math.round(rect.bottom + offsetY));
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
    };
  }

  function extractGoogleSlideState() {
    const mode = detectSlidesMode();
    const { doc, candidates } = getActiveSlideDocumentAndStage();
    const pos = detectSlidePosition(doc);
    const slideId = getSlideIdToken(doc);
    const selectedText = getSelectedTextIfInsideSlide(doc);
    const slideText = selectedText || extractGoogleSlideText(doc, candidates);
    const primaryStage = doc.querySelector('#canvas-container, #workspace-container') || candidates?.[0] || doc.body;
    const stageRect = clampStageRect(candidates?.[0] || primaryStage, doc);
    const hasCanvas = Boolean(primaryStage?.querySelector?.('canvas'));
    const svgTextCount = primaryStage?.querySelectorAll?.('svg text')?.length || 0;

    return {
      pageType: 'google-slides',
      mode,
      hasSelection: Boolean(selectedText),
      hasCanvas,
      svgTextCount,
      stageRect,
      title: document.title.replace(/\s*-\s*Google Slides\s*$/i, '').trim() || 'Google Slides',
      url: window.location.href,
      slideIndex: pos.slideIndex,
      totalSlides: pos.totalSlides,
      slideId,
      slideText,
    };
  }

  // ---------- General Webpage Extraction ----------

  function isBoilerplateElement(el) {
    if (!el || !(el instanceof Element)) return true;
    const tag = el.tagName.toLowerCase();
    if (['nav', 'footer', 'aside', 'script', 'style', 'noscript', 'svg'].includes(tag)) {
      return true;
    }
    // Skip site-wide <header>, but allow article <header> containing the main title
    if (tag === 'header' && !el.closest('article, main, [role="main"]')) {
      return true;
    }
    if (el.getAttribute('aria-hidden') === 'true') {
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

  function hasBoilerplateAncestor(el, root) {
    let cur = el;
    while (cur && cur !== root && cur !== document.body) {
      if (isBoilerplateElement(cur)) return true;
      cur = cur.parentElement;
    }
    return false;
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
      if ((candidates[0].innerText || '').trim().length > 100) {
        return candidates[0];
      }
    }
    return document.body;
  }

  function getWebpageSelectionText() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return '';
    return String(sel.toString() || '').replace(/\r\n/g, '\n').trim();
  }

  function extractWebpageContent() {
    const selectedText = getWebpageSelectionText();
    if (selectedText) {
      return {
        pageType: 'webpage',
        hasSelection: true,
        title: document.title || 'Webpage',
        url: window.location.href,
        text: selectedText,
      };
    }

    const root = findWebpageMainRoot();
    if (!root) {
      return {
        pageType: 'webpage',
        hasSelection: false,
        title: document.title || 'Webpage',
        url: window.location.href,
        text: '',
      };
    }

    const elements = Array.from(root.querySelectorAll(WEBPAGE_BLOCK_SELECTOR));
    const blocks = [];

    for (const el of elements) {
      if (hasBoilerplateAncestor(el, root)) continue;
      if (!isElementVisible(el, document, root)) continue;

      // Skip inner elements whose ancestor block is already being read
      if (el.parentElement?.closest(WEBPAGE_BLOCK_SELECTOR)) continue;

      const text = stripLeadingBulletGlyph(normalizeTextFragment(el.innerText || el.textContent));
      if (!text) continue;
      blocks.push(text);
    }

    let finalText = blocks.join('\n');

    // Fallback for custom JS pages that don't use semantic paragraph/heading tags
    if (!finalText) {
      finalText = String(root.innerText || '')
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    }

    return {
      pageType: 'webpage',
      hasSelection: false,
      title: document.title || 'Webpage',
      url: window.location.href,
      text: finalText,
    };
  }

  // ---------- Live Change Notifications ----------

  let lastSlideKey = '';
  let lastHasSelection = false;
  let notifyTimer = null;
  const cleanupCallbacks = [];

  function scheduleNotify(type, delayMs = 200) {
    clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      chrome.runtime.sendMessage({ type }).catch(() => {});
    }, delayMs);
  }

  function extractCurrentPageContent() {
    if (isGoogleSlidesPage()) {
      const slide = extractGoogleSlideState();
      lastSlideKey = `${slide.slideId}|${slide.slideIndex}`;
      return slide;
    }
    const page = extractWebpageContent();
    lastHasSelection = page.hasSelection;
    return page;
  }

  // Expose direct hook for scripting fallback when an older v1 bridge listener is still attached
  window.__SLIDEVOICE_EXTRACT_CONTENT__ = () => ({
    ok: true,
    content: extractCurrentPageContent(),
  });

  function setupObservers() {
    if (isGoogleSlidesPage()) {
      const getQuickSlideKey = () => {
        let doc = document;
        try {
          const iframe = document.querySelector('.punch-present-iframe');
          if (iframe?.contentDocument) doc = iframe.contentDocument;
        } catch {
          // Cross-origin iframe fallback
        }
        const pos = detectSlidePosition(doc);
        return `${getSlideIdToken(doc)}|${pos.slideIndex}`;
      };
      lastSlideKey = getQuickSlideKey();

      let checkScheduled = false;
      const checkSlideTransition = () => {
        if (checkScheduled) return;
        checkScheduled = true;
        setTimeout(() => {
          checkScheduled = false;
          const nextKey = getQuickSlideKey();
          if (nextKey !== lastSlideKey) {
            lastSlideKey = nextKey;
            scheduleNotify('SLIDE_SELECTION_CHANGED', 240);
          }
        }, 80);
      };

      window.addEventListener('hashchange', checkSlideTransition);
      cleanupCallbacks.push(() => window.removeEventListener('hashchange', checkSlideTransition));

      const observerTarget =
        document.querySelector('.punch-filmstrip-scroll, #canvas-container, #workspace-container') ||
        document.body;
      if (observerTarget) {
        const observer = new MutationObserver(checkSlideTransition);
        observer.observe(observerTarget, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['aria-selected', 'class'],
        });
        cleanupCallbacks.push(() => observer.disconnect());
      }
      return;
    }

    const onSelectionChange = () => {
      const hasSel = Boolean(getWebpageSelectionText());
      if (hasSel || lastHasSelection) {
        lastHasSelection = hasSel;
        scheduleNotify('WEBPAGE_SELECTION_CHANGED', 280);
      }
    };
    document.addEventListener('selectionchange', onSelectionChange);
    cleanupCallbacks.push(() => document.removeEventListener('selectionchange', onSelectionChange));
  }

  setupObservers();

  const onRuntimeMessage = (message, _sender, sendResponse) => {
    try {
      switch (message?.type) {
        case 'SLIDEVOICE_PING':
          sendResponse({ ok: true, version: BRIDGE_VERSION });
          break;

        case 'EXTRACT_PAGE_CONTENT':
          sendResponse({ ok: true, content: extractCurrentPageContent() });
          break;

        default:
          sendResponse({ ok: false, error: `Unknown bridge command: ${message?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
    return false;
  };

  chrome.runtime.onMessage.addListener(onRuntimeMessage);
  cleanupCallbacks.push(() => chrome.runtime.onMessage.removeListener(onRuntimeMessage));

  window.__SLIDEVOICE_CLEANUP__ = () => {
    clearTimeout(notifyTimer);
    for (const fn of cleanupCallbacks) {
      try {
        fn();
      } catch {
        // ignore
      }
    }
  };
})();

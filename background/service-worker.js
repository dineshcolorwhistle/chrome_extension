/**
 * SlideVoice Background Service Worker (Manifest V3)
 * - Opens Side Panel when toolbar icon is clicked
 * - Handles on-demand content script injection & optional origin permission detection
 * - Captures visible tab screenshots for Vision narration
 * - Opens dedicated full-tab enrollment page for mic recording
 */

function configureSidePanel() {
  if (!chrome.sidePanel?.setPanelBehavior) return;
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.error('Failed to set sidePanel behavior:', err));
}

chrome.runtime.onInstalled.addListener(() => {
  configureSidePanel();
});

chrome.runtime.onStartup.addListener(() => {
  configureSidePanel();
});

configureSidePanel();

function isRestrictedUrl(url = '') {
  return (
    !url ||
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('view-source:') ||
    url.startsWith('https://chromewebstore.google.com/') ||
    url.startsWith('https://chrome.google.com/webstore')
  );
}

function getOriginPattern(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return `${parsed.origin}/*`;
  } catch {
    return null;
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

async function ensureContentScript(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!tab || isRestrictedUrl(tab.url)) {
    throw new Error('This browser page cannot be read by extensions. Switch to a webpage or Google Slides tab.');
  }

  try {
    const ping = await chrome.tabs.sendMessage(tabId, { type: 'SLIDEVOICE_PING' });
    if (ping?.ok) return { ok: true, tab };
  } catch {
    // Bridge not injected yet; inject programmatically
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content/page-bridge.js'],
    });
    return { ok: true, tab };
  } catch (err) {
    const msg = String(err?.message || err);
    if (msg.includes('Cannot access') || msg.includes('permission') || msg.includes('manifest must request')) {
      return {
        ok: false,
        needsPermission: true,
        originPattern: getOriginPattern(tab.url),
        error: 'Permission needed to access this website.',
      };
    }
    throw err;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    try {
      switch (message?.type) {
        case 'GET_ACTIVE_TAB': {
          const tab = await getActiveTab();
          sendResponse({
            ok: true,
            tab,
            restricted: tab ? isRestrictedUrl(tab.url) : true,
            originPattern: tab ? getOriginPattern(tab.url) : null,
          });
          break;
        }

        case 'ENSURE_CONTENT_SCRIPT': {
          const targetTabId = message.tabId || (await getActiveTab())?.id;
          if (!targetTabId) throw new Error('No active browser tab found.');
          const result = await ensureContentScript(targetTabId);
          sendResponse(result);
          break;
        }

        case 'CAPTURE_VISIBLE_TAB': {
          const tab = message.tabId ? await chrome.tabs.get(message.tabId) : await getActiveTab();
          if (!tab) throw new Error('No active tab available to capture.');
          if (isRestrictedUrl(tab.url)) {
            throw new Error('Cannot capture restricted browser pages.');
          }
          if (!tab.active) {
            await chrome.tabs.update(tab.id, { active: true });
            await new Promise((r) => setTimeout(r, 180));
          }
          try {
            const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
              format: 'jpeg',
              quality: 85,
            });
            sendResponse({ ok: true, dataUrl, tabId: tab.id });
          } catch (err) {
            const msg = String(err?.message || err);
            if (msg.includes('permission') || msg.includes('activeTab')) {
              sendResponse({
                ok: false,
                needsPermission: true,
                originPattern: getOriginPattern(tab.url),
                error: 'Site permission needed to capture visible slide/page image.',
              });
              break;
            }
            throw err;
          }
          break;
        }

        case 'OPEN_ENROLL_TAB': {
          const enrollUrl = chrome.runtime.getURL('enroll/enroll.html');
          const existing = await chrome.tabs.query({ url: enrollUrl });
          if (existing?.length) {
            const target = existing[0];
            await chrome.tabs.update(target.id, { active: true });
            if (target.windowId) {
              await chrome.windows.update(target.windowId, { focused: true });
            }
            sendResponse({ ok: true, tabId: target.id });
            break;
          }
          const created = await chrome.tabs.create({ url: enrollUrl });
          sendResponse({ ok: true, tabId: created.id });
          break;
        }

        case 'NOTIFY_VOICES_UPDATED': {
          chrome.runtime.sendMessage({ type: 'VOICES_UPDATED' }).catch(() => {});
          sendResponse({ ok: true });
          break;
        }

        default:
          sendResponse({ ok: false, error: `Unknown message type: ${message?.type}` });
      }
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  })();
  return true;
});

function broadcastTabChange(tabId) {
  chrome.runtime.sendMessage({ type: 'ACTIVE_TAB_UPDATED', tabId }).catch(() => {});
}

chrome.tabs.onActivated.addListener((activeInfo) => {
  broadcastTabChange(activeInfo.tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && changeInfo.status === 'complete') {
    broadcastTabChange(tabId);
  }
});

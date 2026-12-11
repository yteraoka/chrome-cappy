// Service worker: starts the recording of a tab, relays the popup's and keyboard shortcuts'
// requests to the offscreen document, and shows the state on the toolbar badge and in
// notifications.

import { t } from './lib/l10n.js';
import { loadSettings } from './lib/settings.js';
import { dbGet } from './lib/db.js';
import { defaultCliBase, transcribeCommand } from './lib/session.js';

const OFFSCREEN_URL = 'src/engine/offscreen.html';
const ICON = 'icons/icon128.png';

// ---------------------------------------------------------------------------------------------
// Offscreen document

let creating = null;

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT'],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_URL)],
  });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  creating ??= chrome.offscreen
    .createDocument({
      url: OFFSCREEN_URL,
      reasons: ['USER_MEDIA'],
      justification: 'Record the audio of a tab and the microphone for meeting transcription',
    })
    .finally(() => {
      creating = null;
    });
  await creating;
}

async function toOffscreen(msg) {
  await ensureOffscreen();
  const r = await chrome.runtime.sendMessage({ ...msg, target: 'offscreen' });
  if (!r) throw new Error('The recorder did not answer');
  if (!r.ok) {
    const err = new Error(r.error);
    err.code = r.code;
    throw err;
  }
  return r;
}

async function engineStatus() {
  if (!(await hasOffscreen())) return { state: 'idle' };
  try {
    return await toOffscreen({ type: 'status' });
  } catch {
    return { state: 'idle' };
  }
}

async function closeOffscreenIfIdle() {
  const s = await engineStatus();
  if (s.state === 'idle' && (await hasOffscreen())) {
    await chrome.offscreen.closeDocument().catch(() => {});
  }
}

// ---------------------------------------------------------------------------------------------
// Badge and notifications

async function setBadge(state, muted) {
  const badges = {
    recording: muted ? { text: 'MUTE', color: '#e37400' } : { text: 'REC', color: '#d93025' },
    saving: { text: '…', color: '#1a73e8' },
    unfinished: { text: '!', color: '#e37400' },
    idle: { text: '', color: '#5f6368' },
  };
  const b = badges[state] ?? badges.idle;
  await chrome.action.setBadgeText({ text: b.text });
  await chrome.action.setBadgeBackgroundColor({ color: b.color });
  const titles = {
    recording: muted ? t('chrome-cappy: recording (microphone muted)', 'chrome-cappy: 録音中（マイクはミュート）') : t('chrome-cappy: recording', 'chrome-cappy: 録音中'),
    saving: t('chrome-cappy: saving', 'chrome-cappy: 保存中'),
    unfinished: t('chrome-cappy: a recording was not saved', 'chrome-cappy: 保存されていない録音があります'),
    idle: 'chrome-cappy',
  };
  await chrome.action.setTitle({ title: titles[state] ?? titles.idle });
}

async function refreshBadge() {
  const s = await engineStatus();
  if (s.state === 'recording') return setBadge('recording', s.muted);
  if (s.state !== 'idle') return setBadge('saving');
  return setBadge((await dbGet('active')) ? 'unfinished' : 'idle');
}

function notify(message, title = 'chrome-cappy') {
  chrome.notifications.create({ type: 'basic', iconUrl: chrome.runtime.getURL(ICON), title, message, priority: 0 });
}

// ---------------------------------------------------------------------------------------------
// Actions

async function startRecording(tabId, { streamId, name } = {}) {
  const s = await engineStatus();
  if (s.state !== 'idle') throw new Error(t('Already recording', 'すでに録音中です'));
  const tab = await chrome.tabs.get(tabId);
  streamId ??= await chrome.tabCapture.getMediaStreamId({ targetTabId: tabId });
  const settings = await loadSettings();
  const { os } = await chrome.runtime.getPlatformInfo();
  const r = await toOffscreen({
    type: 'start',
    streamId,
    tabId,
    title: tab.title,
    name: name ?? '',
    os,
    settings,
    // The offscreen document cannot read the manifest.
    version: chrome.runtime.getManifest().version,
  });
  await setBadge('recording', r.muted);
  const what = tab.title ? t(`"${tab.title}"`, `「${tab.title}」`) : t('the tab', 'タブ');
  notify(
    t(
      `Recording ${what}. Tell the participants and get their consent before recording.`,
      `${what}を録音しています。録音は参加者への告知と同意を得たうえで行ってください。`,
    ),
  );
  for (const w of r.warnings ?? []) notify(w);
  return r;
}

async function stopRecording() {
  return toOffscreen({ type: 'stop', reason: 'user' });
}

async function takeScreenshot() {
  const s = await engineStatus();
  if (s.state !== 'recording') throw new Error(t('Not recording', '録音していません'));
  const tab = await chrome.tabs.get(s.tabId).catch(() => null);
  let r = await toOffscreen({ type: 'screenshot', title: tab?.title });
  if (r.needCapture) {
    // No video of the tab: capture what is visible, which must be the recorded tab.
    if (!tab?.active) {
      throw new Error(t('Show the recorded tab to take a screenshot', '録音中のタブを表示してからスクリーンショットを撮ってください'));
    }
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    r = await toOffscreen({ type: 'screenshot', title: tab.title, dataUrl });
  }
  return r;
}

async function popupStatus() {
  const engine = await engineStatus();
  const active = engine.state === 'idle' ? await dbGet('active') : null;
  const last = await dbGet('last');
  const settings = await loadSettings();
  const { os } = await chrome.runtime.getPlatformInfo();
  const command = last ? transcribeCommand(settings.cliBase || defaultCliBase(os), last.dirName, os) : null;
  return {
    engine,
    unfinished: active ? { dirName: active.dirName, startedAt: active.meta?.started_at } : null,
    last: last ? { ...last, command } : null,
    os,
  };
}

async function handle(msg) {
  switch (msg.type) {
    case 'status':
      return popupStatus();
    case 'start':
      return startRecording(msg.tabId, { streamId: msg.streamId, name: msg.name });
    case 'stop':
      return stopRecording();
    case 'mute':
      return toOffscreen({ type: 'mute', muted: msg.muted });
    case 'marker':
      return toOffscreen({ type: 'marker', label: msg.label });
    case 'screenshot':
      return takeScreenshot();
    case 'recover':
      return toOffscreen({ type: 'recover' });
    case 'discard': {
      const r = await toOffscreen({ type: 'discard' });
      await refreshBadge();
      await closeOffscreenIfIdle();
      return r;
    }
    case 'event':
      return onEngineEvent(msg.event);
    default:
      throw new Error(`unknown message ${msg.type}`);
  }
}

async function onEngineEvent(e) {
  switch (e.kind) {
    case 'state':
      if (e.state === 'idle') await refreshBadge();
      else await setBadge(e.state, e.muted);
      break;
    case 'saved': {
      const settings = await loadSettings();
      const { os } = await chrome.runtime.getPlatformInfo();
      const command = transcribeCommand(settings.cliBase || defaultCliBase(os), e.dirName, os);
      const head = e.recovered ? t(`Recovered: ${e.dirName}`, `復旧しました: ${e.dirName}`) : t(`Saved: ${e.dirName}`, `保存しました: ${e.dirName}`);
      const silent = e.silent ? t('\nEvery track was silent.', '\nどのトラックも無音でした。') : '';
      notify(`${head}${silent}\n${command}`);
      await refreshBadge();
      // Release the capture and the audio engine.
      setTimeout(() => closeOffscreenIfIdle().catch(() => {}), 1000);
      break;
    }
    case 'warn':
    case 'error':
    case 'info':
      notify(e.message);
      break;
  }
  return {};
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'bg') return false;
  handle(msg).then(
    (r) => sendResponse({ ok: true, ...(r ?? {}) }),
    (err) => sendResponse({ ok: false, error: String(err?.message ?? err), code: err?.code }),
  );
  return true;
});

// ---------------------------------------------------------------------------------------------
// Keyboard shortcuts (chrome://extensions/shortcuts)

chrome.commands.onCommand.addListener(async (command, tab) => {
  try {
    switch (command) {
      case 'toggle-recording': {
        const s = await engineStatus();
        if (s.state === 'recording') await stopRecording();
        else if (s.state === 'idle') {
          if (!tab?.id) throw new Error(t('No tab to record', '録音するタブがありません'));
          await startRecording(tab.id);
        }
        break;
      }
      case 'toggle-mic': {
        const r = await toOffscreen({ type: 'mute' });
        notify(r.muted ? t('Microphone muted', 'マイクをミュートしました') : t('Microphone unmuted', 'マイクのミュートを解除しました'));
        break;
      }
      case 'take-screenshot': {
        const r = await takeScreenshot();
        notify(t(`Screenshot: ${r.file}`, `スクリーンショット: ${r.file}`));
        break;
      }
      case 'add-marker': {
        const r = await toOffscreen({ type: 'marker' });
        notify(t(`Marker #${r.count}`, `マーカー #${r.count}`));
        break;
      }
    }
  } catch (err) {
    if (err?.code === 'no-output-dir' || err?.code === 'output-permission') chrome.runtime.openOptionsPage();
    notify(String(err?.message ?? err));
  }
});

chrome.runtime.onStartup.addListener(() => refreshBadge().catch(() => {}));
chrome.runtime.onInstalled.addListener(async (details) => {
  await refreshBadge().catch(() => {});
  if (details.reason === 'install') chrome.runtime.openOptionsPage();
});

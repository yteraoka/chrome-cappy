import { localize, t } from '../lib/l10n.js';
import { outputDirStatus } from '../lib/db.js';
import { loadSettings, saveSettings } from '../lib/settings.js';
import { formatElapsed } from '../lib/session.js';

const $ = (id) => document.getElementById(id);
const show = (id, on) => {
  $(id).hidden = !on;
};

let tab = null;
let lastStatus = null;
let output = { handle: null, permission: 'none' };
let micPermission = 'prompt';
let actionRunning = false;

async function send(msg) {
  const r = await chrome.runtime.sendMessage({ ...msg, target: 'bg' });
  if (!r) throw new Error('No response from the extension');
  if (!r.ok) {
    const err = new Error(r.error);
    err.code = r.code;
    throw err;
  }
  return r;
}

function showError(err) {
  const el = $('error');
  if (!err) {
    el.hidden = true;
    return;
  }
  el.textContent = String(err?.message ?? err);
  el.hidden = false;
}

/** Runs a button action, showing errors and disabling the buttons meanwhile. */
function action(fn) {
  return async () => {
    if (actionRunning) return;
    actionRunning = true;
    showError(null);
    for (const b of document.querySelectorAll('button')) b.disabled = true;
    try {
      await fn();
    } catch (err) {
      if (err?.code === 'no-output-dir') chrome.runtime.openOptionsPage();
      showError(err);
    } finally {
      for (const b of document.querySelectorAll('button')) b.disabled = false;
      actionRunning = false;
      await refresh();
    }
  };
}

function level(peak) {
  if (!peak || peak <= 0) return 0;
  const db = 20 * Math.log10(peak);
  return Math.max(0, Math.min(1, (db + 60) / 60));
}

async function refreshPermissions() {
  output = await outputDirStatus();
  for (const el of document.querySelectorAll('.output-name')) el.textContent = output.handle?.name ?? '—';
  try {
    micPermission = (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    micPermission = 'prompt';
  }
}

async function refresh() {
  let s;
  try {
    s = await send({ type: 'status' });
  } catch (err) {
    showError(err);
    return;
  }
  lastStatus = s;
  const engine = s.engine;
  const settings = await loadSettings();

  show('unfinished', !!s.unfinished && engine.state === 'idle');
  if (s.unfinished) $('unfinished-name').textContent = s.unfinished.dirName;

  const idle = engine.state === 'idle';
  show('output-missing', idle && !output.handle);
  show('output-permission', idle && !!output.handle && output.permission !== 'granted');
  show('mic-permission', idle && settings.recordMic && micPermission !== 'granted');

  show('idle', idle);
  show('recording', engine.state === 'recording');
  show('saving', engine.state === 'saving' || engine.state === 'starting' || engine.state === 'recovering');

  if (idle) {
    $('record-mic').checked = settings.recordMic;
    $('start-muted').checked = settings.startMuted;
    $('start-muted').disabled = !settings.recordMic;
    const capturable = tab && /^(https?|file):/.test(tab.url ?? tab.pendingUrl ?? '');
    $('start').disabled = actionRunning || !capturable || !!s.unfinished;
    $('tab-title').textContent = tab ? tab.title : '';
    if (tab?.favIconUrl) $('tab-icon').src = tab.favIconUrl;
    else $('tab-icon').removeAttribute('src');
    if (tab && !capturable) $('tab-title').textContent = t('This page cannot be recorded', 'このページは録音できません');
  }

  if (engine.state === 'recording') {
    $('elapsed').textContent = formatElapsed(engine.elapsedMs);
    $('rec-title').textContent = engine.title;
    $('rec-dir').textContent = engine.dirName;
    $('meter-remote').style.width = `${level(engine.levels?.remote) * 100}%`;
    $('meter-mic').style.width = `${engine.muted ? 0 : level(engine.levels?.mic) * 100}%`;
    show('mic-meter-row', engine.recordMic);
    $('mic-meter-row').classList.toggle('muted', engine.muted);
    $('mute').hidden = !engine.recordMic;
    $('mute').textContent = engine.muted ? t('Unmute microphone', 'ミュート解除') : t('Mute microphone', 'マイクをミュート');
    $('mute').classList.toggle('on', engine.muted);
    $('rec-state').textContent = engine.muted ? t('Recording (mic muted)', '録音中（マイクはミュート）') : t('Recording', '録音中');
    const warnings = $('warnings');
    warnings.replaceChildren(
      ...(engine.warnings ?? []).map((w) => {
        const li = document.createElement('li');
        li.textContent = w;
        return li;
      }),
    );
    $('counts').textContent = t(`Markers: ${engine.markers} · Screenshots: ${engine.screenshots}`, `マーカー: ${engine.markers} · スクリーンショット: ${engine.screenshots}`);
  }

  show('last', !!s.last && engine.state !== 'recording');
  if (s.last) {
    $('last-name').textContent = s.last.dirName;
    $('last-command').textContent = s.last.command;
  }
}

async function ensureOutputPermission() {
  if (!output.handle) {
    const err = new Error(t('Choose the output folder in the settings', '設定で保存先フォルダを選んでください'));
    err.code = 'no-output-dir';
    throw err;
  }
  if (output.permission === 'granted') return;
  let p;
  try {
    p = await output.handle.requestPermission({ mode: 'readwrite' });
  } catch {
    // The permission prompt cannot be shown here: do it in the settings page.
    chrome.runtime.openOptionsPage();
    throw new Error(t('Allow access to the folder in the settings page', '設定ページでフォルダへのアクセスを許可してください'));
  }
  output.permission = p;
  if (p !== 'granted') throw new Error(t('Access to the output folder was not allowed', '保存先フォルダへのアクセスが許可されませんでした'));
}

async function init() {
  localize();
  [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  await refreshPermissions();
  await refresh();
  setInterval(refresh, 250);

  $('open-options').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('choose-output').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('grant-mic').addEventListener('click', () => chrome.runtime.openOptionsPage());
  $('grant-output').addEventListener(
    'click',
    action(async () => {
      await ensureOutputPermission();
      await refreshPermissions();
    }),
  );
  $('record-mic').addEventListener('change', async (e) => {
    await saveSettings({ recordMic: e.target.checked });
    refresh();
  });
  $('start-muted').addEventListener('change', (e) => saveSettings({ startMuted: e.target.checked }));

  $('start').addEventListener(
    'click',
    action(async () => {
      await ensureOutputPermission();
      // Called here, in the page the user opened from the toolbar, so Chrome allows the capture.
      const streamId = await chrome.tabCapture.getMediaStreamId({ targetTabId: tab.id });
      await send({ type: 'start', tabId: tab.id, streamId, name: $('name').value });
      await refreshPermissions();
    }),
  );
  $('stop').addEventListener(
    'click',
    action(() => send({ type: 'stop' })),
  );
  $('mute').addEventListener(
    'click',
    action(() => send({ type: 'mute', muted: !lastStatus?.engine?.muted })),
  );
  $('shot').addEventListener(
    'click',
    action(() => send({ type: 'screenshot' })),
  );
  const addMarker = action(async () => {
    await send({ type: 'marker', label: $('marker-label').value });
    $('marker-label').value = '';
  });
  $('marker').addEventListener('click', addMarker);
  $('marker-label').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) addMarker();
  });
  $('recover').addEventListener(
    'click',
    action(async () => {
      await ensureOutputPermission();
      await send({ type: 'recover' });
    }),
  );
  $('discard').addEventListener(
    'click',
    action(async () => {
      const name = lastStatus?.unfinished?.dirName ?? '';
      if (!confirm(t(`Discard the recording ${name}? The audio cannot be restored.`, `録音 ${name} を破棄しますか？音声は元に戻せません。`))) return;
      await send({ type: 'discard' });
    }),
  );
  $('copy-command').addEventListener('click', async () => {
    await navigator.clipboard.writeText($('last-command').textContent);
    $('copy-command').textContent = '✓';
    setTimeout(() => {
      $('copy-command').textContent = '⧉';
    }, 1200);
  });
}

init().catch(showError);

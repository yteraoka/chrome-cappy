import { localize, t } from '../lib/l10n.js';
import { dbSet, outputDirStatus } from '../lib/db.js';
import { loadSettings, saveSettings } from '../lib/settings.js';
import { defaultCliBase, transcribeCommand, directoryName } from '../lib/session.js';

const $ = (id) => document.getElementById(id);
let os = 'mac';

function showError(err) {
  const el = $('error');
  el.hidden = !err;
  if (err) el.textContent = String(err?.message ?? err);
}

function badge(el, ok, text) {
  el.textContent = text;
  el.className = `badge ${ok ? 'ok' : 'ng'}`;
}

async function renderOutput() {
  const { handle, permission } = await outputDirStatus();
  $('output-name').textContent = handle?.name ?? '—';
  $('grant-output').hidden = !handle || permission === 'granted';
  if (!handle) badge($('output-state'), false, t('not chosen', '未設定'));
  else if (permission === 'granted') badge($('output-state'), true, t('allowed', '許可済み'));
  else badge($('output-state'), false, t('needs permission', '許可が必要'));
}

async function renderCliExample() {
  const settings = await loadSettings();
  const base = settings.cliBase || defaultCliBase(os);
  $('cli-example').textContent = transcribeCommand(base, directoryName(new Date(), 'weekly-sync'), os);
}

async function micPermission() {
  try {
    return (await navigator.permissions.query({ name: 'microphone' })).state;
  } catch {
    return 'prompt';
  }
}

async function renderMic() {
  const settings = await loadSettings();
  const state = await micPermission();
  if (state === 'granted') badge($('mic-state'), true, t('allowed', '許可済み'));
  else if (state === 'denied') badge($('mic-state'), false, t('blocked: allow it in the site settings of the extension', 'ブロック中: 拡張機能のサイト設定で許可してください'));
  else badge($('mic-state'), false, t('not allowed yet', '未許可'));
  $('grant-mic').hidden = state === 'granted';

  const select = $('mic-device');
  const options = [new Option(t('Default device', '既定のデバイス'), '')];
  if (state === 'granted') {
    const devices = await navigator.mediaDevices.enumerateDevices();
    for (const d of devices) {
      if (d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications') {
        options.push(new Option(d.label || d.deviceId, d.deviceId));
      }
    }
  }
  if (settings.micDeviceId && !options.some((o) => o.value === settings.micDeviceId)) {
    options.push(new Option(`${settings.micDeviceLabel || settings.micDeviceId} (${t('not connected', '未接続')})`, settings.micDeviceId));
  }
  select.replaceChildren(...options);
  select.value = settings.micDeviceId;
}

async function renderCommands() {
  const commands = await chrome.commands.getAll();
  const names = {
    'toggle-recording': t('Start / stop recording the current tab', '現在のタブの録音を開始 / 停止'),
    'toggle-mic': t('Mute / unmute the microphone', 'マイクのミュート / 解除'),
    'take-screenshot': t('Screenshot of the recorded tab', '録音中のタブのスクリーンショット'),
    'add-marker': t('Add a marker', 'マーカーを追加'),
  };
  const rows = commands
    .filter((c) => names[c.name])
    .map((c) => {
      const tr = document.createElement('tr');
      const key = document.createElement('td');
      const code = document.createElement('code');
      code.textContent = c.shortcut || t('(not set)', '（未設定）');
      key.append(code);
      const desc = document.createElement('td');
      desc.textContent = names[c.name];
      tr.append(key, desc);
      return tr;
    });
  $('commands').replaceChildren(...rows);
}

function bindCheckbox(id, key) {
  $(id).addEventListener('change', (e) => saveSettings({ [key]: e.target.checked }).catch(showError));
}

async function init() {
  localize();
  ({ os } = await chrome.runtime.getPlatformInfo());
  const settings = await loadSettings();

  $('cli-base').placeholder = defaultCliBase(os);
  $('cli-base').value = settings.cliBase;
  $('cli-base').addEventListener('input', async (e) => {
    await saveSettings({ cliBase: e.target.value.trim() });
    renderCliExample();
  });

  $('record-mic').checked = settings.recordMic;
  $('start-muted').checked = settings.startMuted;
  $('echo-cancellation').checked = settings.echoCancellation;
  $('noise-suppression').checked = settings.noiseSuppression;
  $('auto-gain-control').checked = settings.autoGainControl;
  $('capture-video').checked = settings.captureVideo;
  bindCheckbox('record-mic', 'recordMic');
  bindCheckbox('start-muted', 'startMuted');
  bindCheckbox('echo-cancellation', 'echoCancellation');
  bindCheckbox('noise-suppression', 'noiseSuppression');
  bindCheckbox('auto-gain-control', 'autoGainControl');
  bindCheckbox('capture-video', 'captureVideo');

  $('mic-device').addEventListener('change', (e) => {
    const opt = e.target.selectedOptions[0];
    saveSettings({ micDeviceId: e.target.value, micDeviceLabel: e.target.value ? opt?.textContent ?? '' : '' }).catch(showError);
  });

  $('pick-output').addEventListener('click', async () => {
    showError(null);
    try {
      const handle = await window.showDirectoryPicker({ id: 'cappy-output', mode: 'readwrite', startIn: 'documents' });
      await dbSet('outputDir', handle);
    } catch (err) {
      if (err?.name !== 'AbortError') showError(err);
    }
    renderOutput();
  });

  $('grant-output').addEventListener('click', async () => {
    showError(null);
    try {
      const { handle } = await outputDirStatus();
      await handle?.requestPermission({ mode: 'readwrite' });
    } catch (err) {
      showError(err);
    }
    renderOutput();
  });

  $('grant-mic').addEventListener('click', async () => {
    showError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((x) => x.stop());
    } catch (err) {
      showError(t(`The microphone was not allowed (${err?.name ?? err})`, `マイクが許可されませんでした（${err?.name ?? err}）`));
    }
    renderMic();
  });

  $('open-shortcuts').addEventListener('click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

  navigator.mediaDevices.addEventListener('devicechange', () => renderMic());
  window.addEventListener('focus', () => {
    renderOutput();
    renderMic();
    renderCommands();
  });

  await Promise.all([renderOutput(), renderMic(), renderCommands(), renderCliExample()]);
}

init().catch(showError);

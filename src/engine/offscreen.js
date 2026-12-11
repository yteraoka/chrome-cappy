// The recording engine. It runs in an offscreen document because a service worker cannot use
// getUserMedia, Web Audio or the File System Access API.
//
//   tab audio ──┬─> AudioContext destination (you keep hearing the meeting)
//               └─> recorder worklet input 0 ─┐
//   microphone ───> recorder worklet input 1 ─┴─> writer worker ─> OPFS remote.wav / mic.wav
//
// When the recording stops, the WAV files are copied from OPFS to
// <output directory>/<date>_<name>/ next to session.json and screenshots/, in the layout of
// cappy / wincappy. `cappy transcribe <dir>` then creates the files to send, transcribes and
// summarizes the session.

import {
  applyMute,
  browserAppId,
  directoryCandidates,
  directoryName,
  encodeMetadata,
  finalizeMetadata,
  iso8601,
  LOG_FILE,
  newMetadata,
  screenshotPath,
  SESSION_FILE,
  STATE_RECORDING,
} from '../lib/session.js';
import { dbDelete, dbGet, dbSet } from '../lib/db.js';
import { t } from '../lib/l10n.js';

// Peak below this (as 16-bit) counts as silence, the same threshold as cappy.
const SILENCE = 33 / 32768;
const NO_AUDIO_WARNING_MS = 60_000;
const MIC_RETRY_MS = 2000;
const STOP_TIMEOUT_MS = 10_000;

/** @type {Recording | null} */
let rec = null;
/** 'starting' | 'saving' | 'recovering' | null */
let busy = null;

class CodedError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// ---------------------------------------------------------------------------------------------
// Messages

function emit(event) {
  chrome.runtime.sendMessage({ target: 'bg', type: 'event', event }).catch(() => {});
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  handle(msg).then(
    (r) => sendResponse({ ok: true, ...(r ?? {}) }),
    (err) => sendResponse({ ok: false, error: String(err?.message ?? err), code: err?.code }),
  );
  return true;
});

async function handle(msg) {
  switch (msg.type) {
    case 'status':
      return status();
    case 'start':
      return start(msg);
    case 'stop':
      if (!rec) throw new Error(t('Not recording', '録音していません'));
      stop(msg.reason ?? 'user');
      return { state: 'saving' };
    case 'mute':
      return mute(msg.muted);
    case 'marker':
      return marker(msg.label);
    case 'screenshot':
      return screenshot(msg);
    case 'recover':
      return recover();
    case 'discard':
      return discard();
    default:
      throw new Error(`unknown message ${msg.type}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Writer worker

let worker = null;
let requestId = 0;
const pending = new Map();
let onClosed = null;

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./writer-worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'closed') {
        onClosed?.(m);
        return;
      }
      if (m.type === 'error') {
        // A write failed (disk full, quota): stop and keep what was written.
        if (rec && !rec.stopping) {
          log(rec, 'ERROR', `write failed: ${m.message}`);
          emit({ kind: 'error', message: t(`Could not write the recording: ${m.message}`, `録音を書き込めません: ${m.message}`) });
          stop('write_error');
        }
        return;
      }
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.type === 'failed') p.reject(new Error(m.message));
      else p.resolve(m);
    };
  }
  return worker;
}

function callWorker(msg, transfer = []) {
  const id = ++requestId;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ ...msg, id }, transfer);
  });
}

// ---------------------------------------------------------------------------------------------
// Files in the output directory

async function outputDirectory() {
  const handle = await dbGet('outputDir');
  if (!handle) {
    throw new CodedError('no-output-dir', t('Choose the output directory in the settings first', '先に設定で保存先のフォルダを選んでください'));
  }
  const permission = await handle.queryPermission({ mode: 'readwrite' });
  if (permission !== 'granted') {
    throw new CodedError('output-permission', t(`Allow access to the folder "${handle.name}"`, `フォルダ「${handle.name}」へのアクセスを許可してください`));
  }
  return handle;
}

async function exists(dir, name) {
  try {
    await dir.getDirectoryHandle(name);
    return true;
  } catch (err) {
    if (err?.name === 'NotFoundError') return false;
    if (err?.name === 'TypeMismatchError') return true; // a file with that name
    throw err;
  }
}

/** Creates <out>/<date>_<name> (adding -2, -3 when it exists). */
async function createSessionDirectory(out, startedAt, name) {
  for (const candidate of directoryCandidates(directoryName(startedAt, name))) {
    if (!(await exists(out, candidate))) {
      return { dirName: candidate, dir: await out.getDirectoryHandle(candidate, { create: true }) };
    }
  }
  throw new Error('unreachable');
}

async function writeFile(dir, name, data) {
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  try {
    await w.write(data);
  } catch (err) {
    await w.abort().catch(() => {});
    throw err;
  }
  await w.close();
}

async function opfsSessionDir(sessionId) {
  const root = await navigator.storage.getDirectory();
  const sessions = await root.getDirectoryHandle('sessions');
  return sessions.getDirectoryHandle(sessionId);
}

/** Copies the WAV files from OPFS to the session directory. Returns the ids copied. */
async function exportTracks(sessionId, dir, ids) {
  const src = await opfsSessionDir(sessionId);
  const copied = [];
  for (const id of ids) {
    let file;
    try {
      file = await (await src.getFileHandle(`${id}.wav`)).getFile();
    } catch (err) {
      if (err?.name === 'NotFoundError') continue;
      throw err;
    }
    const dst = await dir.getFileHandle(`${id}.wav`, { create: true });
    const w = await dst.createWritable();
    await file.stream().pipeTo(w); // closes w
    copied.push(id);
  }
  return copied;
}

// ---------------------------------------------------------------------------------------------
// Session metadata: session.json in the session directory and the recovery record in IndexedDB

/**
 * @typedef {object} Recording
 * @property {string} sessionId
 * @property {string} dirName
 * @property {FileSystemDirectoryHandle} dir
 * @property {object} meta
 */

function persist(r) {
  const snapshot = encodeMetadata(r.meta);
  const record = activeRecord(r);
  r.queue = r.queue
    .then(() => Promise.all([writeFile(r.dir, SESSION_FILE, snapshot), dbSet('active', record)]))
    .catch((err) => {
      log(r, 'ERROR', `session.json: ${err?.message ?? err}`);
      emit({ kind: 'error', message: t(`Could not write session.json: ${err?.message ?? err}`, `session.json を書けません: ${err?.message ?? err}`) });
    });
  return r.queue;
}

/** What is needed to recover the recording if it does not stop normally. */
function activeRecord(r) {
  return {
    sessionId: r.sessionId,
    dirName: r.dirName,
    sampleRate: r.sampleRate,
    tracks: r.tracks.map((x) => ({ id: x.id, channels: x.channels })),
    stopReason: r.stopReason ?? null,
    endedAt: r.endedAt ? iso8601(r.endedAt) : null,
    log: r.log.slice(-200),
    meta: JSON.parse(JSON.stringify(r.meta)),
  };
}

function log(r, level, message) {
  const line = `${iso8601(new Date())} ${level} ${message}`;
  if (r) r.log.push(line);
}

function elapsedMs(r) {
  if (!r || r.t0 === undefined) return 0;
  return Math.max(0, Math.round((r.ctx.currentTime - r.t0) * 1000));
}

// ---------------------------------------------------------------------------------------------
// Start

function micConstraints(s, deviceId) {
  return {
    audio: {
      ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      channelCount: 1,
      echoCancellation: !!s.echoCancellation,
      noiseSuppression: !!s.noiseSuppression,
      autoGainControl: !!s.autoGainControl,
    },
    video: false,
  };
}

async function openMic(s) {
  try {
    return await navigator.mediaDevices.getUserMedia(micConstraints(s, s.micDeviceId));
  } catch (err) {
    // The chosen device is gone: use the default device.
    if (s.micDeviceId && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
      return navigator.mediaDevices.getUserMedia(micConstraints(s, ''));
    }
    throw err;
  }
}

async function start(msg) {
  if (rec || busy) throw new Error(t('Already recording', 'すでに録音中です'));
  const leftover = await dbGet('active');
  if (leftover) {
    throw new CodedError('unfinished', t('Recover or discard the unfinished recording first', '先に、保存されていない録音を復旧するか破棄してください'));
  }
  busy = 'starting';
  const cleanup = [];
  try {
    const s = msg.settings;
    const out = await outputDirectory();

    // Capture the tab (the stream ID can be used only once).
    const tabStream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId } },
      video: s.captureVideo
        ? { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: msg.streamId, maxWidth: 3840, maxHeight: 2160, maxFrameRate: 5 } }
        : false,
    });
    cleanup.push(() => tabStream.getTracks().forEach((x) => x.stop()));

    const warnings = [];
    let micStream = null;
    if (s.recordMic) {
      try {
        micStream = await openMic(s);
        cleanup.push(() => micStream.getTracks().forEach((x) => x.stop()));
      } catch (err) {
        const denied = err?.name === 'NotAllowedError';
        warnings.push(
          denied
            ? t('Microphone access is not allowed: recording without the microphone. Allow it in the settings.', 'マイクへのアクセスが許可されていないため、マイクなしで録音します。設定で許可してください。')
            : t(`Cannot open the microphone (${err?.name ?? err}): recording without it`, `マイクを開けないため、マイクなしで録音します（${err?.name ?? err}）`),
        );
      }
    }

    const ctx = new AudioContext();
    cleanup.push(() => ctx.close());
    await ctx.audioWorklet.addModule(new URL('./recorder-worklet.js', import.meta.url));
    const recordMic = !!micStream;
    const muted = recordMic && !!s.startMuted;
    const node = new AudioWorkletNode(ctx, 'cappy-recorder', {
      numberOfInputs: 2,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: { recordMic, muted, batchFrames: 8192 },
    });
    const tabSource = ctx.createMediaStreamSource(tabStream);
    tabSource.connect(ctx.destination);
    tabSource.connect(node, 0, 0);
    let micSource = null;
    if (micStream) {
      micSource = ctx.createMediaStreamSource(micStream);
      micSource.connect(node, 0, 1);
    }
    node.connect(ctx.destination); // the worklet outputs silence; this keeps it running
    await Promise.race([ctx.resume(), new Promise((resolve) => setTimeout(resolve, 1000))]);

    const sampleRate = ctx.sampleRate;
    const micTrack = micStream?.getAudioTracks()[0];
    const tracks = [{ id: 'remote', channels: 2, sampleRate }];
    if (recordMic) {
      tracks.push({
        id: 'mic',
        channels: 1,
        sampleRate,
        deviceUid: micTrack?.getSettings().deviceId || s.micDeviceId || 'default',
        deviceName: micTrack?.label || undefined,
      });
    }

    const startedAt = new Date();
    const { dirName, dir } = await createSessionDirectory(out, startedAt, msg.name);
    cleanup.push(() => out.removeEntry(dirName, { recursive: true }));
    const sessionId = crypto.randomUUID();
    const appId = browserAppId(msg.os);
    const meta = newMetadata({ id: sessionId, name: msg.name, startedAt, appId, toolVersion: msg.version, tracks });
    if (muted) applyMute(meta.mic_mutes, true, 0);

    const channel = new MessageChannel();
    await callWorker(
      { type: 'open', sessionId, sampleRate, tracks: tracks.map((x) => ({ id: x.id, channels: x.channels })), port: channel.port2 },
      [channel.port2],
    );
    cleanup.push(async () => {
      getWorker().postMessage({ type: 'close' });
      await callWorker({ type: 'remove', sessionId });
      await dbDelete('active');
    });

    const r = {
      sessionId,
      dirName,
      dir,
      meta,
      appId,
      os: msg.os,
      settings: s,
      sampleRate,
      tracks,
      tabId: msg.tabId,
      title: msg.title ?? '',
      ctx,
      node,
      tabStream,
      micStream,
      micSource,
      muted,
      recordMic,
      levels: { remote: 0, mic: 0 },
      remoteHeard: false,
      micHeard: false,
      warnings,
      timers: [],
      log: [],
      queue: Promise.resolve(),
      shotQueue: Promise.resolve(),
      stopping: false,
      video: null,
    };
    log(r, 'INFO', `chrome-cappy ${msg.version} started: ${sampleRate} Hz, tracks=${tracks.map((x) => x.id).join(',')}${muted ? ', muted' : ''}`);
    for (const w of warnings) log(r, 'WARN', w);
    await persist(r);

    // Start writing and wait for the first block, which is time 0 of the session.
    const started = new Promise((resolve) => {
      node.port.onmessage = (e) => {
        const m = e.data;
        if (m.type === 'started') resolve(m.frame);
        else if (m.type === 'level') onLevel(r, m);
      };
    });
    node.port.postMessage({ type: 'start', port: channel.port1 }, [channel.port1]);
    const startFrame = await Promise.race([started, new Promise((resolve) => setTimeout(() => resolve(-1), 3000))]);
    if (startFrame < 0) throw new Error(t('The audio engine did not start', '音声の処理が始まりませんでした'));
    r.t0 = startFrame / sampleRate;
    cleanup.length = 0;
    rec = r;

    // Screenshots from the tab's video, which also works while the tab is in the background.
    const videoTracks = tabStream.getVideoTracks();
    if (videoTracks.length) {
      const video = document.createElement('video');
      video.muted = true;
      video.playsInline = true;
      video.srcObject = new MediaStream(videoTracks);
      document.body.append(video);
      video.play().catch(() => {});
      r.video = video;
    }

    tabStream.getAudioTracks()[0]?.addEventListener('ended', () => stop('tab_closed'));
    if (micTrack) watchMic(r, micTrack);
    r.timers.push(
      setTimeout(() => {
        if (rec === r && !r.remoteHeard && !r.stopping) {
          const message = t('No sound from the tab for a minute. Is this the right tab?', '1 分間タブから音が出ていません。録音するタブは合っていますか？');
          r.warnings.push(message);
          log(r, 'WARN', 'no audio from the tab for 1 minute');
          emit({ kind: 'warn', message });
        }
      }, NO_AUDIO_WARNING_MS),
    );
    emit({ kind: 'state', state: 'recording', muted });
    return { dirName, warnings, muted };
  } catch (err) {
    for (const f of cleanup.reverse()) {
      try {
        await f();
      } catch {
        // ignore
      }
    }
    throw err;
  } finally {
    busy = null;
  }
}

function onLevel(r, m) {
  r.levels = { remote: m.remote, mic: m.mic };
  if (m.remote >= SILENCE) r.remoteHeard = true;
  if (m.mic >= SILENCE) r.micHeard = true;
}

/** Records a gap and reopens the microphone when the device is lost. */
function watchMic(r, track) {
  track.addEventListener('ended', () => {
    if (rec !== r || r.stopping) return;
    const gap = { start_ms: elapsedMs(r), reason: 'device_lost' };
    r.meta.gaps.push(gap);
    persist(r);
    log(r, 'WARN', 'microphone lost');
    emit({ kind: 'warn', message: t('The microphone was disconnected: recording silence until it comes back', 'マイクが切断されました。戻るまで無音を記録します') });
    const timer = setInterval(async () => {
      if (rec !== r || r.stopping) {
        clearInterval(timer);
        return;
      }
      try {
        const stream = await openMic(r.settings);
        if (rec !== r || r.stopping) {
          stream.getTracks().forEach((x) => x.stop());
          return;
        }
        clearInterval(timer);
        r.micSource?.disconnect();
        r.micStream?.getTracks().forEach((x) => x.stop());
        r.micStream = stream;
        r.micSource = r.ctx.createMediaStreamSource(stream);
        r.micSource.connect(r.node, 0, 1);
        gap.end_ms = Math.max(gap.start_ms, elapsedMs(r));
        persist(r);
        const next = stream.getAudioTracks()[0];
        log(r, 'INFO', `microphone restored: ${next?.label ?? ''}`);
        emit({ kind: 'info', message: t('The microphone is back', 'マイクが復帰しました') });
        if (next) watchMic(r, next);
      } catch {
        // try again
      }
    }, MIC_RETRY_MS);
    r.timers.push(timer);
  });
}

// ---------------------------------------------------------------------------------------------
// While recording

function status() {
  if (rec) {
    return {
      state: rec.stopping ? 'saving' : 'recording',
      elapsedMs: elapsedMs(rec),
      muted: rec.muted,
      recordMic: rec.recordMic,
      levels: rec.levels,
      remoteHeard: rec.remoteHeard,
      dirName: rec.dirName,
      tabId: rec.tabId,
      title: rec.title,
      warnings: rec.warnings,
      markers: rec.meta.markers.length,
      screenshots: rec.meta.screenshots?.length ?? 0,
      video: !!rec.video,
    };
  }
  return { state: busy ?? 'idle' };
}

function requireRecording() {
  if (!rec || rec.stopping) throw new CodedError('not-recording', t('Not recording', '録音していません'));
  return rec;
}

function mute(value) {
  const r = requireRecording();
  if (!r.recordMic) throw new Error(t('The microphone is not recorded', 'マイクは録音していません'));
  const muted = typeof value === 'boolean' ? value : !r.muted;
  if (muted !== r.muted) {
    r.muted = muted;
    r.node.port.postMessage({ type: 'mute', muted });
    applyMute(r.meta.mic_mutes, muted, elapsedMs(r));
    log(r, 'INFO', muted ? 'microphone muted' : 'microphone unmuted');
    persist(r);
    emit({ kind: 'state', state: 'recording', muted });
  }
  return { muted };
}

function marker(label) {
  const r = requireRecording();
  const m = { at_ms: elapsedMs(r) };
  const text = String(label ?? '').trim();
  if (text) m.label = text;
  r.meta.markers.push(m);
  log(r, 'INFO', `marker #${r.meta.markers.length}`);
  persist(r);
  return { atMs: m.at_ms, count: r.meta.markers.length };
}

async function grabVideoFrame(video) {
  if (!video || video.videoWidth === 0 || video.videoHeight === 0) return null;
  const canvas = new OffscreenCanvas(video.videoWidth, video.videoHeight);
  canvas.getContext('2d').drawImage(video, 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

function screenshot(msg) {
  const r = requireRecording();
  const atMs = elapsedMs(r);
  // One at a time, so that the numbers do not collide.
  const job = r.shotQueue.then(async () => {
    let blob = null;
    if (msg.dataUrl) blob = await (await fetch(msg.dataUrl)).blob();
    else if (r.settings.captureVideo) blob = await grabVideoFrame(r.video);
    if (!blob) return { needCapture: true };
    r.meta.screenshots ??= [];
    const file = screenshotPath(r.meta.screenshots.length + 1, atMs);
    const shots = await r.dir.getDirectoryHandle('screenshots', { create: true });
    await writeFile(shots, file.slice('screenshots/'.length), blob);
    const entry = { at_ms: atMs, file, bundle_id: r.appId };
    const title = msg.title || r.title;
    if (title) entry.title = title;
    r.meta.screenshots.push(entry);
    log(r, 'INFO', `screenshot ${file}`);
    persist(r);
    return { file };
  });
  r.shotQueue = job.catch(() => {});
  return job;
}

// ---------------------------------------------------------------------------------------------
// Stop and save

async function stop(reason) {
  const r = rec;
  if (!r || r.stopping) return;
  r.stopping = true;
  r.stopReason = reason;
  r.endedAt = new Date();
  busy = 'saving';
  emit({ kind: 'state', state: 'saving' });
  log(r, 'INFO', `stopping: ${reason}`);
  for (const timer of r.timers) {
    clearTimeout(timer);
    clearInterval(timer);
  }
  try {
    // Flush the worklet's last batch and close the WAV files.
    const closed = new Promise((resolve) => {
      onClosed = resolve;
    });
    r.node.port.postMessage({ type: 'stop' });
    let result = await Promise.race([closed, new Promise((resolve) => setTimeout(() => resolve(null), STOP_TIMEOUT_MS))]);
    if (!result) {
      // The audio thread did not answer (context suspended?): close the files from here.
      getWorker().postMessage({ type: 'close' });
      result = await closed;
    }
    onClosed = null;
    r.tabStream.getTracks().forEach((x) => x.stop());
    r.micStream?.getTracks().forEach((x) => x.stop());
    r.video?.remove();
    await r.ctx.close().catch(() => {});
    await r.shotQueue;
    await r.queue;
    await dbSet('active', activeRecord(r));

    const copied = await exportTracks(r.sessionId, r.dir, r.tracks.map((x) => x.id));
    r.meta.tracks = r.meta.tracks.filter((x) => copied.includes(x.id));
    finalizeMetadata(r.meta, { endedAt: r.endedAt, frames: result.frames, stopReason: reason });
    log(r, 'INFO', `saved: ${r.meta.tracks.map((x) => `${x.id}=${x.duration_ms}ms`).join(' ')}`);
    await finish(r.dir, r.dirName, r.meta, r.log, r.sessionId);
    const silent = !r.remoteHeard && !r.micHeard;
    emit({ kind: 'saved', dirName: r.dirName, silent, os: r.os });
  } catch (err) {
    log(r, 'ERROR', `save failed: ${err?.message ?? err}`);
    await dbSet('active', activeRecord(r)).catch(() => {});
    emit({
      kind: 'error',
      message: t(
        `Could not save the recording (${err?.message ?? err}). Open the popup and choose "Recover" to try again.`,
        `録音を保存できませんでした（${err?.message ?? err}）。ポップアップの「復旧」でやり直せます。`,
      ),
    });
  } finally {
    rec = null;
    busy = null;
    emit({ kind: 'state', state: 'idle' });
  }
}

/** Writes the final session.json and log, removes the OPFS copy and the recovery record. */
async function finish(dir, dirName, meta, lines, sessionId) {
  await writeFile(dir, SESSION_FILE, encodeMetadata(meta));
  await writeFile(dir, LOG_FILE, lines.join('\n') + '\n');
  await callWorker({ type: 'remove', sessionId });
  await dbDelete('active');
  await dbSet('last', { dirName, savedAt: iso8601(new Date()) });
}

// ---------------------------------------------------------------------------------------------
// Recovery of a recording that did not stop normally (Chrome or the extension stopped)

async function recover() {
  if (rec || busy) throw new Error(t('Busy recording or saving', '録音中または保存中です'));
  const a = await dbGet('active');
  if (!a) throw new Error(t('Nothing to recover', '復旧する録音はありません'));
  busy = 'recovering';
  emit({ kind: 'state', state: 'saving' });
  try {
    const out = await outputDirectory();
    const { frames } = await callWorker({ type: 'repair', sessionId: a.sessionId, sampleRate: a.sampleRate, tracks: a.tracks });
    const dir = await out.getDirectoryHandle(a.dirName, { create: true });
    const copied = await exportTracks(a.sessionId, dir, Object.keys(frames));
    if (copied.length === 0) throw new Error(t('The recorded audio was not found', '録音した音声が見つかりません'));
    const meta = a.meta;
    meta.tracks = meta.tracks.filter((x) => copied.includes(x.id));
    const started = Date.parse(meta.started_at);
    const longest = Math.max(...copied.map((id) => (frames[id] * 1000) / a.sampleRate));
    const endedAt = a.endedAt ? new Date(a.endedAt) : new Date(started + longest);
    const wasRecording = meta.recording.state === STATE_RECORDING && !a.stopReason;
    finalizeMetadata(meta, {
      endedAt,
      frames,
      stopReason: a.stopReason ?? 'recovered',
      recoveredAt: new Date(),
    });
    const lines = [...(a.log ?? []), `${iso8601(new Date())} INFO recovered${wasRecording ? ' (the recording had not stopped)' : ''}`];
    await finish(dir, a.dirName, meta, lines, a.sessionId);
    emit({ kind: 'saved', dirName: a.dirName, recovered: true });
    return { dirName: a.dirName };
  } finally {
    busy = null;
    emit({ kind: 'state', state: 'idle' });
  }
}

async function discard() {
  if (rec || busy) throw new Error(t('Busy recording or saving', '録音中または保存中です'));
  const a = await dbGet('active');
  if (!a) return {};
  await callWorker({ type: 'remove', sessionId: a.sessionId });
  await dbDelete('active');
  return { dirName: a.dirName };
}

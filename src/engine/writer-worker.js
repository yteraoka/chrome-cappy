// Writes the tracks as 16-bit PCM WAV files to the origin private file system (OPFS) with
// synchronous access handles: each write lands in the file at once, and the header is updated
// every 5 seconds, so a recording survives a crash of Chrome or the extension and can be
// recovered (like cappy's `recover`). After the recording stops, the offscreen document copies
// the files to the output directory chosen by the user.
//
// OPFS layout: sessions/<session id>/remote.wav, mic.wav

import { wavHeader, wholeFrameBytes, WAV_HEADER_SIZE } from '../lib/wav.js';

const HEADER_INTERVAL_MS = 5000;

/** @type {Map<string, {handle: FileSystemSyncAccessHandle, channels: number, frames: number}>} */
let tracks = new Map();
let rate = 48000;
let lastHeader = 0;
let failed = null;

async function sessionDir(id, create) {
  const root = await navigator.storage.getDirectory();
  const sessions = await root.getDirectoryHandle('sessions', { create });
  return sessions.getDirectoryHandle(id, { create });
}

function writeHeader(t) {
  t.handle.write(wavHeader(rate, t.channels, t.frames * t.channels * 2), { at: 0 });
}

function writeHeaders() {
  for (const t of tracks.values()) writeHeader(t);
  for (const t of tracks.values()) t.handle.flush();
  lastHeader = Date.now();
}

function append(id, buffer, frames) {
  const t = tracks.get(id);
  if (!t) return;
  const bytes = new Uint8Array(buffer);
  const at = WAV_HEADER_SIZE + t.frames * t.channels * 2;
  const n = t.handle.write(bytes, { at });
  if (n !== bytes.byteLength) throw new Error(`short write ${n}/${bytes.byteLength}`);
  t.frames += frames;
}

function onData(m) {
  if (failed) return;
  try {
    if (m.type === 'data') {
      append('remote', m.remote, m.frames);
      if (m.mic) append('mic', m.mic, m.frames);
      if (Date.now() - lastHeader >= HEADER_INTERVAL_MS) writeHeaders();
    } else if (m.type === 'end') {
      close();
    }
  } catch (err) {
    failed = String(err?.message ?? err);
    self.postMessage({ type: 'error', message: failed });
  }
}

function close() {
  const frames = {};
  try {
    writeHeaders();
  } finally {
    for (const [id, t] of tracks) {
      frames[id] = t.frames;
      try {
        t.handle.close();
      } catch {
        // already closed
      }
    }
    tracks = new Map();
  }
  self.postMessage({ type: 'closed', frames, error: failed });
}

async function openSession(m) {
  rate = m.sampleRate;
  const dir = await sessionDir(m.sessionId, true);
  for (const t of m.tracks) {
    const fh = await dir.getFileHandle(`${t.id}.wav`, { create: true });
    const handle = await fh.createSyncAccessHandle();
    handle.truncate(0);
    const entry = { handle, channels: t.channels, frames: 0 };
    tracks.set(t.id, entry);
    writeHeader(entry);
  }
  writeHeaders();
  m.port.onmessage = (e) => onData(e.data);
}

/** Fixes the headers of a session that was not closed and returns the frames per track. */
async function repairSession(m) {
  const dir = await sessionDir(m.sessionId, false);
  const frames = {};
  for (const t of m.tracks) {
    let fh;
    try {
      fh = await dir.getFileHandle(`${t.id}.wav`);
    } catch {
      continue;
    }
    const handle = await fh.createSyncAccessHandle();
    try {
      const data = wholeFrameBytes(handle.getSize(), t.channels);
      handle.truncate(WAV_HEADER_SIZE + data);
      handle.write(wavHeader(m.sampleRate, t.channels, data), { at: 0 });
      handle.flush();
      frames[t.id] = data / (t.channels * 2);
    } finally {
      handle.close();
    }
  }
  return frames;
}

async function removeSession(id) {
  const root = await navigator.storage.getDirectory();
  try {
    const sessions = await root.getDirectoryHandle('sessions');
    await sessions.removeEntry(id, { recursive: true });
  } catch (err) {
    if (err?.name !== 'NotFoundError') throw err;
  }
}

self.onmessage = async (e) => {
  const m = e.data;
  try {
    switch (m.type) {
      case 'open':
        await openSession(m);
        self.postMessage({ type: 'opened', id: m.id });
        break;
      case 'close':
        // Closes the files when the audio thread cannot send 'end' (posts 'closed').
        if (tracks.size) close();
        break;
      case 'repair':
        self.postMessage({ type: 'repaired', id: m.id, frames: await repairSession(m) });
        break;
      case 'remove':
        await removeSession(m.sessionId);
        self.postMessage({ type: 'removed', id: m.id });
        break;
    }
  } catch (err) {
    self.postMessage({ type: 'failed', id: m.id, message: String(err?.message ?? err) });
  }
};

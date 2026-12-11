// session.json in the same layout as cappy (macOS) and wincappy (Windows), so that
// `cappy transcribe <dir>`, `cappy summarize <dir>` and `cappy speakers <dir>` work on
// sessions recorded by this extension.
//
// Both cappy (Swift, strict Codable) and wincappy (Go) read this file. Fields that cappy
// requires: id, targets, tracks, gaps, markers, recording.state, tool_version; and per track
// id, file, sample_rate, channels, offset_ms. targets[].kind must be app, pid or system.

export const SESSION_FILE = 'session.json';
export const LOG_FILE = 'chrome-cappy.log';
export const TOOL_NAME = 'chrome-cappy';

export const STATE_RECORDING = 'recording';
export const STATE_FINALIZED = 'finalized';

/** The original recording of a track (remote.wav, mic.wav). */
export function trackFileName(id) {
  return `${id}.wav`;
}

/** UTC time as cappy writes it: 2026-11-11T01:00:00Z. */
export function iso8601(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** Local time as the directory prefix: 2026-11-11T1000. */
export function directoryTime(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}`;
}

/**
 * Keeps letters, digits, - _ . and turns spaces, slashes, backslashes and colons into -
 * (the same rule as cappy). Leading dots and trailing dots / spaces are removed, and the
 * result is at most 80 characters.
 */
export function sanitize(name) {
  let out = '';
  for (const ch of String(name ?? '')) {
    if (/[\p{L}\p{N}]/u.test(ch) || ch === '-' || ch === '_' || ch === '.') {
      out += ch;
    } else if (ch === ' ' || ch === '/' || ch === ':' || ch === '\\') {
      out += '-';
    }
  }
  out = out.replace(/^\.+/, '').replace(/[. ]+$/, '');
  if (out === '') return 'session';
  return Array.from(out).slice(0, 80).join('');
}

/** Session directory name: 2026-11-11T1000_weekly-sync (no name: 2026-11-11T1000). */
export function directoryName(date, name) {
  const base = directoryTime(date);
  const trimmed = String(name ?? '').trim();
  return trimmed ? `${base}_${sanitize(trimmed)}` : base;
}

/** Candidate directory names: base, base-2, base-3, ... */
export function* directoryCandidates(base) {
  yield base;
  for (let n = 2; ; n++) yield `${base}-${n}`;
}

/** Screenshot path relative to the session directory: screenshots/001_00-12-34.png. */
export function screenshotPath(number, atMs) {
  const total = Math.floor(Math.max(0, atMs) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return `screenshots/${pad(number, 3)}_${pad(h)}-${pad(m)}-${pad(s)}.png`;
}

/**
 * The app recorded, as cappy stores it in targets[].bundle_id: the bundle ID on macOS
 * and the executable name on Windows.
 */
export function browserAppId(os) {
  switch (os) {
    case 'mac':
      return 'com.google.Chrome';
    case 'win':
      return 'chrome.exe';
    default:
      return 'chrome';
  }
}

/** New metadata in the recording state. */
export function newMetadata({ id, name, startedAt, appId, toolVersion, tracks }) {
  const meta = {
    id,
    started_at: iso8601(startedAt),
    targets: [{ kind: 'app', bundle_id: appId }],
    tracks: tracks.map((t) => ({
      id: t.id,
      file: trackFileName(t.id),
      sample_rate: t.sampleRate,
      channels: t.channels,
      offset_ms: 0,
      ...(t.deviceUid ? { device_uid: t.deviceUid } : {}),
      ...(t.deviceName ? { device_name: t.deviceName } : {}),
    })),
    gaps: [],
    markers: [],
    mic_mutes: [],
    screenshots: [],
    recording: { state: STATE_RECORDING },
    tool_version: `${TOOL_NAME} ${toolVersion}`,
  };
  const trimmed = String(name ?? '').trim();
  if (trimmed) meta.name = trimmed;
  return meta;
}

/** Records a mute (muted = true) or unmute at atMs, as cappy does. */
export function applyMute(mutes, muted, atMs) {
  const last = mutes[mutes.length - 1];
  const open = last && last.end_ms === undefined;
  if (muted) {
    if (!open) mutes.push({ start_ms: atMs });
  } else if (open) {
    last.end_ms = Math.max(last.start_ms, atMs);
  }
  return mutes;
}

/**
 * Finalizes the metadata after the recording stopped.
 * frames: { remote: n, mic: n } frames written per track.
 */
export function finalizeMetadata(meta, { endedAt, frames, stopReason, elapsedMs, recoveredAt }) {
  meta.ended_at = iso8601(endedAt);
  for (const t of meta.tracks) {
    const f = frames[t.id];
    if (typeof f === 'number') {
      t.frames = f;
      t.duration_ms = Math.floor((f * 1000) / t.sample_rate);
    }
  }
  const total = elapsedMs ?? Math.max(0, ...meta.tracks.map((t) => t.duration_ms ?? 0));
  applyMute(meta.mic_mutes, false, total);
  for (const g of meta.gaps) {
    if (g.end_ms === undefined) g.end_ms = Math.max(g.start_ms, total);
  }
  meta.recording.state = STATE_FINALIZED;
  if (stopReason) meta.recording.stop_reason = stopReason;
  if (recoveredAt) meta.recording.recovered_at = iso8601(recoveredAt);
  return cleanup(meta);
}

/** Removes empty optional arrays the way cappy omits them. */
function cleanup(meta) {
  if (meta.mic_mutes && meta.mic_mutes.length === 0) delete meta.mic_mutes;
  if (meta.screenshots && meta.screenshots.length === 0) delete meta.screenshots;
  return meta;
}

/** session.json bytes (2-space indent and a trailing newline, like wincappy). */
export function encodeMetadata(meta) {
  return JSON.stringify(meta, null, 2) + '\n';
}

/** Duration in ms of the longest track. */
export function durationMs(meta) {
  return Math.max(0, ...meta.tracks.map((t) => t.duration_ms ?? 0));
}

/** "1:02:03" / "02:03" */
export function formatElapsed(ms) {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  const s = total % 60;
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/**
 * The command line that transcribes and summarizes a session, for the shell of the OS:
 * PowerShell on Windows, a POSIX shell elsewhere. base is the path of the output directory
 * as the user's shell should see it ("$HOME/Recordings/cappy", "$env:USERPROFILE\Recordings\wincappy").
 */
export function transcribeCommand(base, dirName, os) {
  const windows = os === 'win' || /\\/.test(base);
  const sep = windows ? '\\' : '/';
  const trimmed = String(base ?? '').replace(/[\\/]+$/, '');
  const path = trimmed ? `${trimmed}${sep}${dirName}` : dirName;
  // Double quotes keep spaces together and still expand $HOME / $env:USERPROFILE.
  const quoted = `"${path.replace(/(["`])/g, windows ? '`$1' : '\\$1')}"`;
  return `cappy transcribe ${quoted} --summarize`;
}

/** Default value of the output directory path shown in the command. */
export function defaultCliBase(os) {
  return os === 'win' ? '$env:USERPROFILE\\Recordings\\wincappy' : '$HOME/Recordings/cappy';
}

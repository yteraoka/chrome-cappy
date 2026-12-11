import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyMute,
  browserAppId,
  directoryCandidates,
  directoryName,
  encodeMetadata,
  finalizeMetadata,
  formatElapsed,
  iso8601,
  newMetadata,
  sanitize,
  screenshotPath,
  transcribeCommand,
} from '../src/lib/session.js';

test('sanitize follows cappy', () => {
  assert.equal(sanitize('weekly sync'), 'weekly-sync');
  assert.equal(sanitize('a/b:c\\d'), 'a-b-c-d');
  assert.equal(sanitize('定例 MTG'), '定例-MTG');
  assert.equal(sanitize('..hidden.'), 'hidden');
  assert.equal(sanitize('a*?<>|"b'), 'ab');
  assert.equal(sanitize('***'), 'session');
  assert.equal(sanitize('x'.repeat(100)).length, 80);
});

test('directoryName uses local time', () => {
  const d = new Date(2026, 10, 11, 10, 5, 59);
  assert.equal(directoryName(d, 'weekly sync'), '2026-11-11T1005_weekly-sync');
  assert.equal(directoryName(d, '  '), '2026-11-11T1005');
  const it = directoryCandidates('base');
  assert.deepEqual([it.next().value, it.next().value, it.next().value], ['base', 'base-2', 'base-3']);
});

test('iso8601 has no fraction', () => {
  assert.equal(iso8601(new Date(Date.UTC(2026, 10, 11, 1, 2, 3, 456))), '2026-11-11T01:02:03Z');
});

test('screenshotPath', () => {
  assert.equal(screenshotPath(1, 754_999), 'screenshots/001_00-12-34.png');
  assert.equal(screenshotPath(12, 3_723_000), 'screenshots/012_01-02-03.png');
  assert.equal(screenshotPath(3, -5), 'screenshots/003_00-00-00.png');
});

test('applyMute opens and closes intervals', () => {
  const m = [];
  applyMute(m, true, 100);
  applyMute(m, true, 200); // already muted
  applyMute(m, false, 50); // end before start is clamped
  applyMute(m, false, 400); // not muted
  assert.deepEqual(m, [{ start_ms: 100, end_ms: 100 }]);
});

test('metadata has the fields cappy requires', () => {
  const meta = newMetadata({
    id: 'abc',
    name: 'weekly sync',
    startedAt: new Date(Date.UTC(2026, 10, 11, 1, 0, 0)),
    appId: browserAppId('mac'),
    toolVersion: '0.1.0',
    tracks: [
      { id: 'remote', channels: 2, sampleRate: 48000 },
      { id: 'mic', channels: 1, sampleRate: 48000, deviceUid: 'default', deviceName: 'MacBook Mic' },
    ],
  });
  applyMute(meta.mic_mutes, true, 1000);
  meta.gaps.push({ start_ms: 2000, reason: 'device_lost' });
  finalizeMetadata(meta, {
    endedAt: new Date(Date.UTC(2026, 10, 11, 1, 1, 0)),
    frames: { remote: 48000 * 60, mic: 48000 * 60 },
    stopReason: 'user',
  });
  const json = JSON.parse(encodeMetadata(meta));
  for (const k of ['id', 'targets', 'tracks', 'gaps', 'markers', 'recording', 'tool_version']) assert.ok(k in json, k);
  for (const t of json.tracks) {
    for (const k of ['id', 'file', 'sample_rate', 'channels', 'offset_ms']) assert.ok(k in t, `${t.id}.${k}`);
  }
  assert.deepEqual(json.targets, [{ kind: 'app', bundle_id: 'com.google.Chrome' }]);
  assert.equal(json.name, 'weekly sync');
  assert.equal(json.started_at, '2026-11-11T01:00:00Z');
  assert.equal(json.ended_at, '2026-11-11T01:01:00Z');
  assert.equal(json.recording.state, 'finalized');
  assert.equal(json.recording.stop_reason, 'user');
  assert.equal(json.tracks[0].file, 'remote.wav');
  assert.equal(json.tracks[0].duration_ms, 60000);
  assert.equal(json.tracks[1].frames, 2880000);
  assert.deepEqual(json.mic_mutes, [{ start_ms: 1000, end_ms: 60000 }]);
  assert.deepEqual(json.gaps, [{ start_ms: 2000, reason: 'device_lost', end_ms: 60000 }]);
  assert.ok(!('screenshots' in json), 'empty screenshots are omitted');
});

test('browserAppId', () => {
  assert.equal(browserAppId('win'), 'chrome.exe');
  assert.equal(browserAppId('linux'), 'chrome');
});

test('transcribeCommand quotes for the shell', () => {
  assert.equal(
    transcribeCommand('$HOME/Recordings/cappy/', '2026-11-11T1000_a', 'mac'),
    'cappy transcribe "$HOME/Recordings/cappy/2026-11-11T1000_a" --summarize',
  );
  assert.equal(
    transcribeCommand('$env:USERPROFILE\\Recordings\\wincappy', '2026-11-11T1000', 'win'),
    'cappy transcribe "$env:USERPROFILE\\Recordings\\wincappy\\2026-11-11T1000" --summarize',
  );
  assert.equal(transcribeCommand('/tmp/a"b', 'x', 'linux'), 'cappy transcribe "/tmp/a\\"b/x" --summarize');
});

test('formatElapsed', () => {
  assert.equal(formatElapsed(0), '00:00');
  assert.equal(formatElapsed(65_000), '01:05');
  assert.equal(formatElapsed(3_723_000), '1:02:03');
});

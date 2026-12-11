import { test } from 'node:test';
import assert from 'node:assert/strict';
import { floatTo16, wavHeader, wholeFrameBytes, WAV_HEADER_SIZE } from '../src/lib/wav.js';

test('wavHeader is a canonical 16-bit PCM header', () => {
  const h = Buffer.from(wavHeader(48000, 2, 192000));
  assert.equal(h.length, WAV_HEADER_SIZE);
  assert.equal(h.toString('ascii', 0, 4), 'RIFF');
  assert.equal(h.readUInt32LE(4), 192000 + 36);
  assert.equal(h.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(h.readUInt32LE(16), 16);
  assert.equal(h.readUInt16LE(20), 1);
  assert.equal(h.readUInt16LE(22), 2);
  assert.equal(h.readUInt32LE(24), 48000);
  assert.equal(h.readUInt32LE(28), 192000);
  assert.equal(h.readUInt16LE(32), 4);
  assert.equal(h.readUInt16LE(34), 16);
  assert.equal(h.toString('ascii', 36, 40), 'data');
  assert.equal(h.readUInt32LE(40), 192000);
});

test('wavHeader clamps sizes over 4 GiB', () => {
  const h = Buffer.from(wavHeader(48000, 2, 5 * 2 ** 30));
  assert.equal(h.readUInt32LE(40), 0xffffffff);
  assert.equal(h.readUInt32LE(4), 0xffffffff);
});

test('wholeFrameBytes drops a partial frame', () => {
  assert.equal(wholeFrameBytes(44 + 4 * 10 + 3, 2), 40);
  assert.equal(wholeFrameBytes(10, 1), 0);
});

test('floatTo16', () => {
  assert.equal(floatTo16(0), 0);
  assert.equal(floatTo16(1), 32767);
  assert.equal(floatTo16(-1), -32768);
  assert.equal(floatTo16(2), 32767);
});

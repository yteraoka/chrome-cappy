// 16-bit PCM WAV, the format wincappy records and reads (cappy on macOS reads it with AVAudioFile).

export const WAV_HEADER_SIZE = 44;
const MAX_U32 = 0xffffffff;

/** A 44-byte canonical WAV header for 16-bit PCM. */
export function wavHeader(sampleRate, channels, dataBytes) {
  const h = new Uint8Array(WAV_HEADER_SIZE);
  const v = new DataView(h.buffer);
  const blockAlign = channels * 2;
  const data = Math.min(dataBytes, MAX_U32);
  const riff = Math.min(dataBytes + WAV_HEADER_SIZE - 8, MAX_U32);
  ascii(h, 0, 'RIFF');
  v.setUint32(4, riff, true);
  ascii(h, 8, 'WAVEfmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, channels, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, 16, true);
  ascii(h, 36, 'data');
  v.setUint32(40, data, true);
  return h;
}

function ascii(buf, at, s) {
  for (let i = 0; i < s.length; i++) buf[at + i] = s.charCodeAt(i);
}

/** Bytes of whole frames in a file of size bytes (for repairing a file that was not closed). */
export function wholeFrameBytes(size, channels) {
  const block = channels * 2;
  const data = Math.max(0, size - WAV_HEADER_SIZE);
  return data - (data % block);
}

/** Float sample [-1, 1] to a 16-bit integer. */
export function floatTo16(v) {
  const s = Math.max(-1, Math.min(1, v));
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}

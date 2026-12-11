// AudioWorklet processor: input 0 is the tab (remote), input 1 the microphone (mic).
// Both inputs come from the same AudioContext, so every 128-frame block of the two tracks
// covers exactly the same time: the tracks stay aligned without timestamps (cappy uses one
// clock for the same reason). An input with nothing connected is written as silence, so both
// tracks always have the same length.
//
// Samples are converted to 16-bit PCM here and sent in batches to the writer worker through
// a MessagePort, without going through the main thread.

const LEVEL_INTERVAL_SEC = 0.25;

function to16(v) {
  const s = v < -1 ? -1 : v > 1 ? 1 : v;
  return s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
}

class CappyRecorderProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const o = options.processorOptions ?? {};
    this.batch = o.batchFrames ?? 8192;
    this.recordMic = !!o.recordMic;
    this.muted = !!o.muted;
    this.out = null;
    this.recording = false;
    this.stopRequested = false;
    this.done = false;
    this.total = 0;
    this.startFrame = -1;
    this.remotePeak = 0;
    this.micPeak = 0;
    this.levelEvery = Math.round(sampleRate * LEVEL_INTERVAL_SEC);
    this.levelCount = 0;
    this.alloc();
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  alloc() {
    this.remote = new Int16Array(this.batch * 2);
    this.mic = this.recordMic ? new Int16Array(this.batch) : null;
    this.pos = 0;
  }

  onMessage(m) {
    switch (m.type) {
      case 'start':
        this.out = m.port;
        this.recording = true;
        break;
      case 'mute':
        this.muted = !!m.muted;
        break;
      case 'stop':
        this.stopRequested = true;
        break;
    }
  }

  flush() {
    if (this.pos === 0) return;
    const remote = this.remote.slice(0, this.pos * 2);
    const mic = this.mic ? this.mic.slice(0, this.pos) : null;
    const transfer = mic ? [remote.buffer, mic.buffer] : [remote.buffer];
    this.out.postMessage({ type: 'data', frames: this.pos, remote: remote.buffer, mic: mic?.buffer ?? null }, transfer);
    this.total += this.pos;
    this.pos = 0;
  }

  process(inputs) {
    if (this.done) return false;
    if (!this.recording) return true;
    if (this.startFrame < 0) {
      this.startFrame = currentFrame;
      this.port.postMessage({ type: 'started', frame: currentFrame });
    }
    const r = inputs[0] ?? [];
    const m = inputs[1] ?? [];
    const rl = r[0];
    const rr = r[1] ?? r[0];
    const ml = this.muted ? undefined : m[0];
    const n = rl?.length ?? ml?.length ?? 128;
    let rp = this.remotePeak;
    let mp = this.micPeak;
    for (let i = 0; i < n; i++) {
      const a = rl ? rl[i] : 0;
      const b = rr ? rr[i] : 0;
      const at = this.pos * 2;
      this.remote[at] = to16(a);
      this.remote[at + 1] = to16(b);
      const aa = a < 0 ? -a : a;
      const bb = b < 0 ? -b : b;
      if (aa > rp) rp = aa;
      if (bb > rp) rp = bb;
      if (this.mic) {
        const c = ml ? ml[i] : 0;
        this.mic[this.pos] = to16(c);
        const cc = c < 0 ? -c : c;
        if (cc > mp) mp = cc;
      }
      this.pos++;
      if (this.pos === this.batch) this.flush();
    }
    this.remotePeak = rp;
    this.micPeak = mp;
    this.levelCount += n;
    if (this.levelCount >= this.levelEvery) {
      this.port.postMessage({ type: 'level', remote: rp, mic: mp, frames: this.total + this.pos });
      this.remotePeak = 0;
      this.micPeak = 0;
      this.levelCount = 0;
    }
    if (this.stopRequested) {
      this.flush();
      this.out.postMessage({ type: 'end' });
      this.port.postMessage({ type: 'ended', frames: this.total });
      this.done = true;
      return false;
    }
    return true;
  }
}

registerProcessor('cappy-recorder', CappyRecorderProcessor);

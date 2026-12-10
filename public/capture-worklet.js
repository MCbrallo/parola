// Runs on the audio thread. Sends level readings always, and raw samples while recording or testing.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.rec = false;
    this.size = 4096;
    this.bufs = [];
    this.fill = 0;
    this.peak = [0, 0];
    this.clip = [0, 0];
    this.since = 0;
    this.frames = 0;
    this.port.onmessage = (e) => {
      if (e.data.rec !== undefined) {
        if (!e.data.rec && this.rec) this.flush(true);
        if (e.data.rec && !this.rec) {
          this.fill = 0;
          this.frames = 0;
        }
        // every message says which run it belongs to, so the end of one is never taken for the start of the next
        if (e.data.rec && e.data.run !== undefined) this.run = e.data.run;
        this.rec = e.data.rec;
      }
    };
  }
  flush(last) {
    if (this.fill > 0) {
      const ch = this.bufs.map((b) => b.slice(0, this.fill));
      this.port.postMessage({ t: 'pcm', ch, frames: this.frames, run: this.run }, ch.map((c) => c.buffer));
      this.fill = 0;
    }
    if (last) this.port.postMessage({ t: 'end', frames: this.frames, run: this.run });
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const n = input[0].length;
    for (let c = 0; c < Math.min(2, input.length); c++) {
      const d = input[c];
      let p = this.peak[c];
      for (let i = 0; i < n; i++) {
        const v = d[i] < 0 ? -d[i] : d[i];
        if (v > p) p = v;
        if (v >= 0.985) this.clip[c]++;
      }
      this.peak[c] = p;
    }
    this.since += n;
    if (this.since >= 1600) {
      this.port.postMessage({ t: 'lv', peak: this.peak.slice(), clip: this.clip.slice(), chans: input.length });
      this.peak = [0, 0];
      this.clip = [0, 0];
      this.since = 0;
    }
    if (this.rec) {
      while (this.bufs.length < input.length) this.bufs.push(new Float32Array(this.size));
      let off = 0;
      while (off < n) {
        const take = Math.min(n - off, this.size - this.fill);
        for (let c = 0; c < input.length; c++) this.bufs[c].set(input[c].subarray(off, off + take), this.fill);
        this.fill += take;
        this.frames += take;
        off += take;
        if (this.fill === this.size) this.flush(false);
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);

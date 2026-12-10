import { signal } from '@preact/signals';
import { readRow, type Row } from './tracks';
import type { Seg } from './timeline';

/** plays the edit as it stands. reads a couple of seconds ahead from disk */
class Player {
  ctx: AudioContext | null = null;
  playing = signal(false);
  pos = signal(0);
  private rows: Row[] = [];
  private segs: Seg[] = [];
  private gains = new Map<string, GainNode>();
  private gen = 0;
  private sched: { when: number; a: number; b: number }[] = [];
  private nodes: AudioBufferSourceNode[] = [];
  private nextSrc = 0;
  private nextWhen = 0;
  private until = Infinity;
  private pumpGen = -1;
  private done = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private raf = 0;

  setPlan(rows: Row[], segs: Seg[]) {
    this.rows = rows;
    this.segs = segs;
    for (const r of rows) {
      const g = this.gains.get(r.voice.id);
      if (g && this.ctx) g.gain.setTargetAtTime(r.mix.mute ? 0 : Math.pow(10, r.mix.gain / 20), this.ctx.currentTime, 0.02);
    }
  }
  private gainFor(r: Row) {
    let g = this.gains.get(r.voice.id);
    if (!g) {
      g = this.ctx!.createGain();
      g.connect(this.ctx!.destination);
      this.gains.set(r.voice.id, g);
    }
    g.gain.value = r.mix.mute ? 0 : Math.pow(10, r.mix.gain / 20);
    return g;
  }
  async play(from: number, opts: { until?: number; segs?: Seg[] } = {}) {
    this.halt();
    if (!this.ctx) {
      const Ctx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      this.ctx = new Ctx();
    }
    await this.ctx.resume().catch(() => {});
    if (opts.segs) this.segs = opts.segs;
    this.until = opts.until ?? Infinity;
    this.nextSrc = from;
    this.nextWhen = 0;
    this.done = false;
    this.pos.value = from;
    this.playing.value = true;
    const gen = ++this.gen;
    this.timer = setInterval(() => this.pump(gen), 150);
    this.pump(gen);
    const tick = () => {
      if (gen !== this.gen) return;
      this.raf = requestAnimationFrame(tick);
      const now = this.ctx!.currentTime;
      let cur: number | null = null;
      for (const s of this.sched) if (now >= s.when && now < s.when + (s.b - s.a)) cur = s.a + (now - s.when);
      if (cur !== null) this.pos.value = cur;
      else if (this.done && this.sched.length) {
        const last = this.sched[this.sched.length - 1];
        if (now >= last.when + (last.b - last.a)) {
          this.pos.value = last.b;
          this.pause();
        }
      } else if (this.done && !this.sched.length) this.pause();
    };
    this.raf = requestAnimationFrame(tick);
  }
  private async pump(gen: number) {
    if (this.pumpGen === gen || gen !== this.gen || this.done) return;
    this.pumpGen = gen;
    try {
      const ctx = this.ctx!;
      while (gen === this.gen && !this.done && (this.nextWhen === 0 || this.nextWhen < ctx.currentTime + 3)) {
        const seg = this.segs.find((s) => s.to > this.nextSrc + 0.0005);
        if (!seg || this.nextSrc >= this.until) {
          this.done = true;
          break;
        }
        const a = Math.max(this.nextSrc, seg.from);
        const b = Math.min(seg.to, a + 2, this.until);
        if (b - a < 0.001) {
          this.nextSrc = seg.to;
          continue;
        }
        const data = await Promise.all(this.rows.map((r) => (r.mix.mute ? Promise.resolve([]) : readRow(r, a, b))));
        if (gen !== this.gen) return;
        const when = Math.max(this.nextWhen, ctx.currentTime + 0.06);
        const env = ctx.createGain();
        const jumpIn = a === seg.from && a > 0.001;
        const jumpOut = b === seg.to;
        if (jumpIn) {
          env.gain.setValueAtTime(0, when);
          env.gain.linearRampToValueAtTime(1, when + 0.008);
        }
        if (jumpOut) {
          env.gain.setValueAtTime(1, when + Math.max(0, b - a - 0.008));
          env.gain.linearRampToValueAtTime(0, when + (b - a));
        }
        data.forEach((chunks, i) => {
          const out = this.gainFor(this.rows[i]);
          const e = i === 0 ? env : ctx.createGain();
          if (i > 0 && (jumpIn || jumpOut)) {
            if (jumpIn) {
              e.gain.setValueAtTime(0, when);
              e.gain.linearRampToValueAtTime(1, when + 0.008);
            }
            if (jumpOut) {
              e.gain.setValueAtTime(1, when + Math.max(0, b - a - 0.008));
              e.gain.linearRampToValueAtTime(0, when + (b - a));
            }
          }
          e.connect(out);
          for (const c of chunks) {
            if (!c.data.length) continue;
            const buf = ctx.createBuffer(1, c.data.length, c.sr);
            buf.copyToChannel(c.data, 0);
            const src = ctx.createBufferSource();
            src.buffer = buf;
            src.connect(e);
            src.start(when + Math.max(0, c.at - a));
            this.nodes.push(src);
          }
        });
        this.sched.push({ when, a, b });
        if (this.nodes.length > 400) this.nodes.splice(0, 200);
        this.nextWhen = when + (b - a);
        this.nextSrc = b;
      }
    } finally {
      if (this.pumpGen === gen) this.pumpGen = -1;
    }
  }
  private halt() {
    this.gen++;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    cancelAnimationFrame(this.raf);
    for (const n of this.nodes)
      try {
        n.stop();
        n.disconnect();
      } catch {}
    this.nodes = [];
    this.sched = [];
  }
  pause() {
    this.halt();
    this.playing.value = false;
  }
  seek(t: number) {
    const was = this.playing.value;
    this.pos.value = t;
    if (was) this.play(t);
  }
  close() {
    this.pause();
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.gains.clear();
  }
}
export const player = new Player();

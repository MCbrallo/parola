/// <reference lib="webworker" />
// Builds the finished audio on the device: cuts, gains, short fades at every join, a soft ceiling at -1 dB.
import { Mp3Encoder } from '@breezystack/lamejs';
import { wavHeader } from './wav';
export {};
declare const self: DedicatedWorkerGlobalScope;

interface Piece {
  start: number;
  file: string;
  sr: number;
  samples: number;
}
interface RowPlan {
  id: string;
  pieces: Piece[];
  gainDb: number;
  mute: boolean;
}
export interface RenderPlan {
  sr: number;
  segs: { from: number; to: number }[];
  total: number;
  rows: RowPlan[];
  wav?: string;
  mp3?: string;
  stems?: { id: string; path: string }[];
}
async function handle(path: string, create: boolean) {
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop()!;
  let d = await navigator.storage.getDirectory();
  for (const p of parts) d = await d.getDirectoryHandle(p, { create });
  return d.getFileHandle(name, { create });
}
const cache = new Map<string, File>();
async function file(path: string) {
  let f = cache.get(path);
  if (!f) {
    f = await (await handle(path, false)).getFile();
    cache.set(path, f);
  }
  return f;
}
/** samples of one row for [a, a + n / sr), resampled by straight lines when the rates differ */
async function rowBlock(row: RowPlan, a: number, n: number, sr: number, out: Float32Array) {
  out.fill(0);
  const b = a + n / sr;
  for (const p of row.pieces) {
    const end = p.start + p.samples / p.sr;
    if (end <= a || p.start >= b) continue;
    const s0 = Math.max(0, Math.floor((Math.max(a, p.start) - p.start) * p.sr) - 1);
    const s1 = Math.min(p.samples, Math.ceil((Math.min(b, end) - p.start) * p.sr) + 2);
    const buf = await (await file(p.file)).slice(s0 * 2, s1 * 2).arrayBuffer();
    const src = new Int16Array(buf, 0, Math.floor(buf.byteLength / 2));
    const ratio = p.sr / sr;
    const first = (a - p.start) * p.sr - s0;
    for (let i = 0; i < n; i++) {
      const x = first + i * ratio;
      if (x < 0 || x > src.length - 1) continue;
      const k = Math.floor(x);
      const f = x - k;
      const v = k + 1 < src.length ? src[k] * (1 - f) + src[k + 1] * f : src[k];
      out[i] += v / 32768;
    }
  }
}
const KNEE = 0.7;
const TOP = 0.891; // -1 dBFS
function ceiling(x: number) {
  const a = x < 0 ? -x : x;
  if (a <= KNEE) return x;
  const y = KNEE + (TOP - KNEE) * Math.tanh((a - KNEE) / (TOP - KNEE));
  return x < 0 ? -y : y;
}
const noRoom = (why: string) => new DOMException(why, 'QuotaExceededError');
async function removeFile(path: string) {
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop()!;
  try {
    let d = await navigator.storage.getDirectory();
    for (const p of parts) d = await d.getDirectoryHandle(p);
    await d.removeEntry(name);
  } catch {}
}
class Out {
  h: any = null;
  at = 0;
  constructor(public path: string, public header: boolean, public sr: number) {}
  async open() {
    const fh = await handle(this.path, true);
    this.h = await (fh as any).createSyncAccessHandle();
    await this.h.truncate(0);
    if (this.header) await this.put(new Uint8Array(44), 0);
    this.at = this.header ? 44 : 0;
  }
  /** all of it or an error. a full disk can answer with fewer bytes instead of throwing */
  private async put(b: ArrayBufferView, at: number) {
    const n = await this.h.write(b, { at });
    if (n !== b.byteLength) throw noRoom(`short write, ${n} of ${b.byteLength}`);
  }
  async write(b: ArrayBufferView) {
    await this.put(b, this.at);
    this.at += b.byteLength;
  }
  async finish() {
    if (this.header) await this.put(new Uint8Array(wavHeader(this.at - 44, this.sr)), 0);
    await this.h.flush();
    const size = await this.h.getSize();
    if (size !== this.at) throw noRoom(`file is ${size} bytes, expected ${this.at}`);
    return this.at;
  }
  /** always, so a failed file can be made again */
  async close() {
    const h = this.h;
    this.h = null;
    try {
      await h?.close();
    } catch {}
  }
}
async function render(plan: RenderPlan, id: number) {
  const sr = plan.sr;
  const wav = plan.wav ? new Out(plan.wav, true, sr) : null;
  const mp3 = plan.mp3 ? new Out(plan.mp3, false, sr) : null;
  const stems = (plan.stems ?? []).map((s) => ({ id: s.id, out: new Out(s.path, true, sr) }));
  const outs = [wav, mp3, ...stems.map((s) => s.out)].filter((o): o is Out => !!o);
  try {
    return await write(plan, id, wav, mp3, stems);
  } catch (err) {
    // half a file must never pass for a whole one
    for (const o of outs) await o.close();
    for (const o of outs) await removeFile(o.path);
    throw err;
  } finally {
    for (const o of outs) await o.close();
    cache.clear();
  }
}
async function write(plan: RenderPlan, id: number, wav: Out | null, mp3: Out | null, stems: { id: string; out: Out }[]) {
  const sr = plan.sr;
  for (const o of [wav, mp3, ...stems.map((s) => s.out)]) await o?.open();
  const enc = mp3 ? new Mp3Encoder(1, sr, 128) : null;
  const rows = plan.rows.filter((r) => !r.mute);
  const gains = rows.map((r) => Math.pow(10, r.gainDb / 20));
  const length = plan.segs.reduce((a, s) => a + s.to - s.from, 0);
  const fade = Math.round(sr * 0.006);
  const BLOCK = sr * 2;
  const tmp = new Float32Array(BLOCK);
  const mix = new Float32Array(BLOCK);
  let done = 0;
  for (const seg of plan.segs) {
    const segN = Math.round((seg.to - seg.from) * sr);
    const fin = seg.from > 0.001;
    const fout = seg.to < plan.total - 0.001;
    for (let o = 0; o < segN; o += BLOCK) {
      const n = Math.min(BLOCK, segN - o);
      const a = seg.from + o / sr;
      const env = (i: number) => {
        const k = o + i;
        let e = 1;
        if (fin && k < fade) e = k / fade;
        if (fout && segN - k <= fade) e = Math.min(e, (segN - k) / fade);
        return e;
      };
      mix.fill(0, 0, n);
      for (let r = 0; r < rows.length; r++) {
        const block = tmp.subarray(0, n);
        await rowBlock(rows[r], a, n, sr, block);
        const g = gains[r];
        for (let i = 0; i < n; i++) mix[i] += block[i] * g;
        const stem = stems.find((s) => s.id === rows[r].id);
        if (stem) {
          const i16 = new Int16Array(n);
          for (let i = 0; i < n; i++) i16[i] = Math.round(ceiling(block[i] * g * env(i)) * 32767);
          await stem.out.write(i16);
        }
      }
      if (wav || enc) {
        const i16 = new Int16Array(n);
        for (let i = 0; i < n; i++) i16[i] = Math.round(ceiling(mix[i] * env(i)) * 32767);
        if (wav) await wav.write(i16);
        if (enc && mp3) {
          const m = enc.encodeBuffer(i16);
          if (m.length) await mp3.write(new Uint8Array(m.buffer, m.byteOffset, m.byteLength));
        }
      }
      done += n / sr;
      self.postMessage({ id, progress: length ? done / length : 1 });
    }
  }
  if (enc && mp3) {
    const m = enc.flush();
    if (m.length) await mp3.write(new Uint8Array(m.buffer, m.byteOffset, m.byteLength));
  }
  const sizes: Record<string, number> = {};
  if (wav) sizes[wav.path] = await wav.finish();
  if (mp3) sizes[mp3.path] = await mp3.finish();
  for (const s of stems) sizes[s.out.path] = await s.out.finish();
  return sizes;
}
self.onmessage = async (e: MessageEvent) => {
  const { id, plan } = e.data as { id: number; plan: RenderPlan };
  try {
    self.postMessage({ id, sizes: await render(plan, id) });
  } catch (err) {
    self.postMessage({ id, err: String(err), full: (err as DOMException)?.name === 'QuotaExceededError' });
  }
};

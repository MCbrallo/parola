import { store } from './storage';
import { takeStarts, total } from './timeline';
import type { Episode, TrackMix, Voice } from './types';

export interface Piece {
  start: number; // episode seconds
  file: string;
  peaks: string;
  sr: number;
  samples: number;
  complete: boolean;
}
export interface Row {
  voice: Voice;
  index: number;
  pieces: Piece[];
  mix: TrackMix;
}
export const defaultMix = (): TrackMix => ({ gain: 0, mute: false, nudge: 0 });

/** one row per voice that has audio, with each take placed on the episode clock */
export function rows(ep: Episode): Row[] {
  const starts = takeStarts(ep);
  const out: Row[] = [];
  ep.voices.forEach((voice, index) => {
    const mix = ep.mix[voice.id] ?? defaultMix();
    const pieces: Piece[] = [];
    ep.takes.forEach((tk, i) => {
      for (const tr of tk.tracks)
        if (tr.voiceId === voice.id && tr.samples > 0)
          pieces.push({ start: starts[i] + tr.offset + mix.nudge / 1000, file: tr.file, peaks: tr.peaks, sr: tr.sampleRate, samples: tr.samples, complete: tr.complete });
    });
    if (pieces.length) out.push({ voice, index, pieces, mix });
  });
  return out;
}
export interface Peaks {
  peak: Uint8Array;
  rms: Uint8Array;
}
export async function loadPeaks(row: Row, len: number): Promise<Peaks> {
  const n = Math.ceil(len * 100) + 1;
  const peak = new Uint8Array(n);
  const rms = new Uint8Array(n);
  for (const p of row.pieces) {
    const size = await store.size(p.peaks);
    if (!size) continue;
    const b = new Uint8Array(await store.read(p.peaks, 0, size));
    const off = Math.round(p.start * 100);
    for (let i = 0; i + 1 < b.length; i += 2) {
      const k = off + i / 2;
      if (k < 0 || k >= n) continue;
      if (b[i] > peak[k]) peak[k] = b[i];
      if (b[i + 1] > rms[k]) rms[k] = b[i + 1];
    }
  }
  return { peak, rms };
}
export interface Chunk {
  at: number; // episode seconds
  sr: number;
  data: Float32Array<ArrayBuffer>;
}
/** the samples of one row between two moments of the episode */
export async function readRow(row: Row, a: number, b: number): Promise<Chunk[]> {
  const out: Chunk[] = [];
  for (const p of row.pieces) {
    const end = p.start + p.samples / p.sr;
    const from = Math.max(a, p.start);
    const to = Math.min(b, end);
    if (to - from < 0.001) continue;
    const i0 = Math.max(0, Math.floor((from - p.start) * p.sr));
    const i1 = Math.min(p.samples, Math.ceil((to - p.start) * p.sr));
    const buf = await store.read(p.file, i0 * 2, (i1 - i0) * 2);
    const i16 = new Int16Array(buf, 0, Math.floor(buf.byteLength / 2));
    const data = new Float32Array(i16.length);
    for (let i = 0; i < i16.length; i++) data[i] = i16[i] / 32768;
    out.push({ at: p.start + i0 / p.sr, sr: p.sr, data });
  }
  return out;
}
export const epTotal = total;

import type { Cut, Episode, Marker, Take } from './types';

export const total = (ep: Episode) => ep.takes.reduce((a, t) => a + t.duration, 0);
export function takeStarts(ep: Episode): number[] {
  const out: number[] = [];
  let acc = 0;
  for (const t of ep.takes) {
    out.push(acc);
    acc += t.duration;
  }
  return out;
}
export interface Seg {
  from: number;
  to: number;
}
/** what is left after the active cuts, in source time */
export function kept(len: number, cuts: Cut[]): Seg[] {
  const on = cuts
    // a cut that starts past the end belongs to audio that is no longer there
    .filter((c) => c.on && c.to > c.from && c.from < len)
    .map((c) => ({ from: Math.max(0, c.from), to: Math.min(len, c.to) }))
    .sort((a, b) => a.from - b.from);
  const out: Seg[] = [];
  let at = 0;
  for (const c of on) {
    if (c.from > at) out.push({ from: at, to: c.from });
    at = Math.max(at, c.to);
  }
  if (at < len) out.push({ from: at, to: len });
  return out.filter((s) => s.to - s.from > 0.005);
}
export const keptLength = (segs: Seg[]) => segs.reduce((a, s) => a + s.to - s.from, 0);
/** source time to time in the finished episode. null when the moment was cut.
 * a moment inside a short cut, such as a shortened pause, moves to where the audio resumes when snap allows it */
export function toOutput(t: number, segs: Seg[], snap = 0): number | null {
  let acc = 0;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (t < s.from) return s.from - (i ? segs[i - 1].to : 0) <= snap ? acc : null;
    if (t <= s.to) return acc + (t - s.from);
    acc += s.to - s.from;
  }
  return null;
}
export function allMarkers(ep: Episode): (Marker & { at: number; take: Take })[] {
  const starts = takeStarts(ep);
  return ep.takes.flatMap((take, i) => take.markers.map((m) => ({ ...m, at: starts[i] + m.t, take }))).sort((a, b) => a.at - b.at);
}

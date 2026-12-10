// Plain signal measurements. No model, so every number can be explained.
export type Advice = 'silent' | 'far' | 'clip' | 'hot' | 'noise' | 'room' | 'headset' | 'good';
export interface Check {
  peakDb: number;
  speechDb: number;
  noiseDb: number;
  snr: number;
  clips: number;
  decay: number | null; // seconds for the level to fall 20 dB after speech stops
  advice: Advice[];
}
const db = (p: number) => (p <= 1e-10 ? -100 : 10 * Math.log10(p));

export function frames(x: Float32Array, sr: number, ms = 20) {
  const n = Math.round((sr * ms) / 1000);
  const out = new Float32Array(Math.floor(x.length / n));
  for (let f = 0; f < out.length; f++) {
    let s = 0;
    for (let i = f * n; i < (f + 1) * n; i++) s += x[i] * x[i];
    out[f] = db(s / n);
  }
  return out;
}
export function check(x: Float32Array, sr: number, label = ''): Check {
  let peak = 0;
  let clips = 0;
  for (let i = 0; i < x.length; i++) {
    const v = Math.abs(x[i]);
    if (v > peak) peak = v;
    if (v >= 0.985) clips++;
  }
  const fr = frames(x, sr);
  const sorted = Float32Array.from(fr).sort();
  const noiseDb = sorted.length ? sorted[Math.floor(sorted.length * 0.1)] : -100;
  const gate = Math.max(noiseDb + 12, -55);
  let sp = 0;
  let n = 0;
  for (const d of fr)
    if (d > gate) {
      sp += Math.pow(10, d / 10);
      n++;
    }
  const speechDb = n > 4 ? db(sp / n) : -100;
  // decay after each end of speech
  const decays: number[] = [];
  for (let i = 5; i < fr.length - 20; i++) {
    if (fr[i] > gate + 6 && fr[i + 1] < fr[i] - 3) {
      const from = fr[i];
      let k = i + 1;
      while (k < fr.length && fr[k] > from - 20 && k - i < 60) k++;
      let clean = true;
      for (let j = i + 1; j < k; j++) if (fr[j] > fr[j - 1] + 4) clean = false;
      if (clean && k < fr.length && k - i < 60) decays.push((k - i) * 0.02);
      i = k;
    }
  }
  decays.sort((a, b) => a - b);
  const decay = decays.length >= 2 ? decays[Math.floor(decays.length / 2)] : null;
  const peakDb = peak <= 0 ? -100 : 20 * Math.log10(peak);
  const advice: Advice[] = [];
  if (speechDb < -60 || n <= 4) advice.push('silent');
  else {
    if (clips > 3 || peakDb > -0.5) advice.push('clip');
    else if (speechDb > -12) advice.push('hot');
    if (speechDb < -34) advice.push('far');
    if (noiseDb > -48) advice.push('noise');
    if (decay !== null && decay > 0.28) advice.push('room');
  }
  if (/airpods|bluetooth|hands.?free|headset|auricular/i.test(label)) advice.push('headset');
  if (!advice.length) advice.push('good');
  return { peakDb, speechDb, noiseDb, snr: speechDb - noiseDb, clips, decay, advice };
}

export type Channels = 'mono' | 'same' | 'distinct';
/** what the second channel carries: nothing, a copy, or another microphone */
export function relation(a: Float32Array, b: Float32Array): Channels {
  let ea = 0;
  let eb = 0;
  let ab = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    ea += a[i] * a[i];
    eb += b[i] * b[i];
    ab += a[i] * b[i];
  }
  if (eb < 1e-9 * n || eb < ea * 1e-6) return 'mono';
  const corr = ab / Math.sqrt(ea * eb + 1e-20);
  const diff = Math.abs(10 * Math.log10((ea + 1e-20) / (eb + 1e-20)));
  return corr > 0.985 && diff < 1.5 ? 'same' : 'distinct';
}
/** how many dB quieter the speaker is in the other microphone */
export function separation(own: Float32Array, other: Float32Array, sr: number): number {
  const fo = frames(own, sr);
  const ft = frames(other, sr);
  const sorted = Float32Array.from(fo).sort();
  const gate = Math.max(sorted[Math.floor(sorted.length * 0.1)] + 12, -55);
  let a = 0;
  let b = 0;
  let n = 0;
  for (let i = 0; i < Math.min(fo.length, ft.length); i++)
    if (fo[i] > gate) {
      a += Math.pow(10, fo[i] / 10);
      b += Math.pow(10, ft[i] / 10);
      n++;
    }
  if (n < 5) return 0;
  return db(a / n) - db(b / n);
}

export interface Pause {
  from: number;
  to: number;
}
/** stretches where every track is below its own floor. rows are the rms bytes of each track, 10 ms apart */
export function pauses(rows: Uint8Array[], offsets: number[], total: number, minLen: number): Pause[] {
  const n = Math.ceil(total * 100);
  const loud = new Uint8Array(n);
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row.length) continue;
    const hist = new Uint32Array(256);
    let count = 0;
    for (const v of row)
      if (v) {
        hist[v]++;
        count++;
      }
    if (!count) continue;
    let acc = 0;
    let floor = 0;
    for (let v = 1; v < 256; v++) {
      acc += hist[v];
      if (acc >= count * 0.15) {
        floor = v;
        break;
      }
    }
    // 96 dB over 255 steps. speech is anything 9 dB over the floor and above -50 dB
    const gate = Math.max(floor + Math.round((9 / 96) * 255), Math.round(((96 - 50) / 96) * 255));
    const off = Math.round(offsets[r] * 100);
    for (let i = 0; i < row.length; i++) {
      const k = i + off;
      if (k >= 0 && k < n && row[i] > gate) loud[k] = 1;
    }
  }
  const out: Pause[] = [];
  let start = -1;
  for (let i = 0; i <= n; i++) {
    const quiet = i < n && !loud[i];
    if (quiet && start < 0) start = i;
    if (!quiet && start >= 0) {
      if ((i - start) / 100 >= minLen) out.push({ from: start / 100, to: i / 100 });
      start = -1;
    }
  }
  return out;
}

/** loudness of the spoken parts of a track, from its rms bytes */
export function speechDb(rms: Uint8Array): number {
  const hist = new Uint32Array(256);
  let count = 0;
  for (const v of rms)
    if (v) {
      hist[v]++;
      count++;
    }
  if (!count) return -100;
  let acc = 0;
  let floor = 0;
  for (let v = 1; v < 256; v++) {
    acc += hist[v];
    if (acc >= count * 0.15) {
      floor = v;
      break;
    }
  }
  const gate = Math.max(floor + Math.round((9 / 96) * 255), Math.round(((96 - 50) / 96) * 255));
  let p = 0;
  let n = 0;
  for (let v = gate + 1; v < 256; v++) {
    if (!hist[v]) continue;
    p += hist[v] * Math.pow(10, ((v / 255) * 96 - 96) / 10);
    n += hist[v];
  }
  return n ? 10 * Math.log10(p / n) : -100;
}

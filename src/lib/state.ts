import { signal } from '@preact/signals';
import { db } from './db';
import { failed, fileBlob, store } from './storage';
import { uid, type Episode, type Voice } from './types';

export const episodes = signal<Episode[]>([]);
export const current = signal<Episode | null>(null);
export const ready = signal(false);

let timer: ReturnType<typeof setTimeout> | null = null;
/** changes made to the open episode, and how many of them are known to be in the database */
let rev = 0;
let savedRev = 0;
const PENDING = 'parola.pending';
export function saveNow() {
  if (timer) clearTimeout(timer);
  timer = null;
  const e = current.value;
  if (!e) return Promise.resolve();
  e.updatedAt = Date.now();
  episodes.value = [e, ...episodes.value.filter((x) => x.id !== e.id)].sort((a, b) => b.updatedAt - a.updatedAt);
  const at = rev;
  // a note that was not saved is said out loud, like a take that was not written
  return db.put(e).then(
    () => {
      savedRev = Math.max(savedRev, at);
      if (savedRev === rev) dropMirror(e.id);
    },
    (err) => failed(err ?? 'the episode could not be saved'),
  );
}
/** the page is going and the database may not finish in time. a copy written at once covers the gap */
function mirror() {
  const e = current.value;
  if (!e || savedRev === rev) return;
  try {
    localStorage.setItem(PENDING, JSON.stringify(e));
  } catch {}
}
function dropMirror(id: string) {
  try {
    const raw = localStorage.getItem(PENDING);
    if (raw && raw.includes(`"id":"${id}"`)) localStorage.removeItem(PENDING);
  } catch {}
}
/** change the open episode. saved a moment later */
export function update(fn: (e: Episode) => void, now = false) {
  const e = current.value;
  if (!e) return;
  const next = structuredClone(e);
  fn(next);
  current.value = next;
  rev++;
  if (now) return void saveNow();
  if (timer) clearTimeout(timer);
  timer = setTimeout(saveNow, 400);
}
addEventListener('pagehide', () => {
  void saveNow();
  mirror();
});
// an iPad often gives no pagehide when the app is swiped away. hidden is the last sure moment
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'hidden') return;
  if (timer) void saveNow();
  mirror();
});

export function newVoice(n: number, source: Voice['source'] = 'local'): Voice {
  return { id: uid(), name: '', seed: Math.floor(Math.random() * 1e6) + n, source, channel: 0 };
}
export async function newEpisode(title: string): Promise<Episode> {
  const e: Episode = {
    id: uid(),
    title,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    mode: null,
    video: false,
    headphones: false,
    voices: [newVoice(1)],
    takes: [],
    cards: [],
    notes: '',
    todos: [],
    cuts: [],
    mix: {},
    level: true,
    publish: { number: '', season: '', description: '' },
  };
  await db.put(e);
  episodes.value = [e, ...episodes.value];
  return e;
}
export async function loadAll() {
  const list = await db.all();
  // the last changes before a reload may only have reached the quick copy. it wins when it is the newer one
  try {
    const raw = localStorage.getItem(PENDING);
    localStorage.removeItem(PENDING);
    const p = raw ? (JSON.parse(raw) as Episode) : null;
    const i = p ? list.findIndex((x) => x.id === p.id) : -1;
    if (p && i >= 0 && p.updatedAt > list[i].updatedAt) {
      list[i] = p;
      await db.put(p);
    }
  } catch {}
  episodes.value = list.sort((a, b) => b.updatedAt - a.updatedAt);
  ready.value = true;
}
/** change an episode that may not be the open one any more, such as the one a file was being prepared for */
export async function updateEpisode(id: string, fn: (e: Episode) => void) {
  if (current.value?.id === id) return update(fn, true);
  const e = await db.get(id);
  if (!e) return;
  fn(e);
  await db.put(e);
  episodes.value = episodes.value.map((x) => (x.id === id ? e : x));
}
/** an episode that was opened and never given anything: no mode, no title, no card, no take */
const blank = (e: Episode) => !e.mode && !e.title.trim() && !e.cards.length && !e.takes.length && !e.notes.trim() && !e.todos.length && !e.docs?.length && !e.session;
/** called when the open episode is left behind. an empty one is not kept */
export async function dropBlank() {
  const e = current.value;
  if (e && blank(e)) await removeEpisode(e.id);
}
/** tracks from other devices that will not arrive any more, because the session is over. keep what is on disk, or let them go */
export async function settleArriving(keep: boolean) {
  const e = current.value;
  if (!e) return;
  const kept = new Map<string, number>();
  for (const tk of e.takes) {
    for (const tr of tk.tracks) {
      if (tr.complete || !keep) continue;
      // the voice and its levels end on the same whole block, as after a reload
      const block = Math.round(tr.sampleRate / 100);
      const samples = Math.floor((await store.size(tr.file).catch(() => 0)) / 2);
      const blocks = Math.min(Math.floor(samples / block), Math.floor((await store.size(tr.peaks).catch(() => 0)) / 2));
      if (blocks > 0) {
        await store.trim(tr.peaks, blocks * 2);
        kept.set(tr.file, (await store.trim(tr.file, blocks * block * 2)) / 2);
      }
      // closed, so the editor can read them
      await store.close([tr.file, tr.peaks]).catch(() => {});
    }
    for (const v of tk.videos) {
      if (v.complete || !keep) continue;
      await store.close([v.file]).catch(() => {});
      if (await hasMedia(v.file, v.mime)) kept.set(v.file, await store.size(v.file));
    }
  }
  const gone: string[] = [];
  update((x) => {
    for (const tk of x.takes) {
      for (const tr of tk.tracks) {
        if (tr.complete) continue;
        const n = kept.get(tr.file);
        if (n) {
          tr.samples = n;
          tr.complete = true;
          tk.duration = Math.max(tk.duration, tr.offset + n / tr.sampleRate);
        } else gone.push(tr.file, tr.peaks);
      }
      for (const v of tk.videos) {
        if (v.complete) continue;
        const n = kept.get(v.file);
        if (n) {
          v.bytes = n;
          v.complete = true;
        } else gone.push(v.file);
      }
      tk.tracks = tk.tracks.filter((tr) => tr.complete);
      tk.videos = tk.videos.filter((v) => v.complete);
    }
  }, true);
  for (const f of gone) await store.remove(f).catch(() => {});
}
/** whether a video file holds any picture or sound, or only the header written before the first frames */
export async function hasMedia(file: string, mime: string): Promise<boolean> {
  try {
    const f = await fileBlob(file);
    if (!f.size) return false;
    if (mime.includes('mp4')) {
      // walk the top level boxes until one of them is media data
      let at = 0;
      for (let i = 0; i < 64 && at + 8 <= f.size; i++) {
        const v = new DataView(await f.slice(at, at + 16).arrayBuffer());
        let n = v.getUint32(0);
        const type = String.fromCharCode(v.getUint8(4), v.getUint8(5), v.getUint8(6), v.getUint8(7));
        if (n === 1 && v.byteLength >= 16) n = v.getUint32(8) * 2 ** 32 + v.getUint32(12);
        if (type === 'mdat') return n === 0 || n > 16 || f.size - at > 16;
        if (n < 8) return false;
        at += n;
      }
      return false;
    }
    // webm: the first cluster starts with the bytes 1F 43 B6 75
    const b = new Uint8Array(await f.slice(0, 1 << 20).arrayBuffer());
    for (let i = 0; i + 3 < b.length; i++) if (b[i] === 0x1f && b[i + 1] === 0x43 && b[i + 2] === 0xb6 && b[i + 3] === 0x75) return b.length - i > 16;
    return false;
  } catch {
    return false;
  }
}
/** a take that never got closed, after a crash or a closed tab, is measured again from its files */
async function repair(e: Episode) {
  let any = false;
  for (const t of e.takes) {
    let changed = false;
    for (const tr of t.tracks) {
      if (tr.complete) continue;
      const v = e.voices.find((x) => x.id === tr.voiceId);
      const samples = Math.floor((await store.size(tr.file)) / 2);
      if (v?.source === 'remote') {
        // still on its way from the other device. what has arrived can be heard, and the rest is asked for again
        if (samples !== tr.samples) {
          tr.samples = samples;
          changed = true;
        }
        continue;
      }
      tr.samples = samples;
      tr.complete = true;
      changed = true;
    }
    const gone: string[] = [];
    for (const v of t.videos) {
      if (v.complete) continue;
      const bytes = await store.size(v.file);
      if (e.voices.find((x) => x.id === v.voiceId)?.source === 'remote') {
        if (bytes !== v.bytes) {
          v.bytes = bytes;
          changed = true;
        }
        continue;
      }
      changed = true;
      // a camera file that stopped before its first picture cannot be played
      if (!(await hasMedia(v.file, v.mime))) {
        gone.push(v.file);
        continue;
      }
      v.bytes = bytes;
      v.complete = true;
    }
    if (gone.length) {
      t.videos = t.videos.filter((v) => !gone.includes(v.file));
      for (const f of gone) await store.remove(f);
    }
    const d = Math.max(0, ...t.tracks.map((tr) => tr.offset + tr.samples / tr.sampleRate));
    if (changed && d - t.duration > 0.05) t.duration = d;
    else if (changed && t.duration - d > 0.05 && t.tracks.every((tr) => tr.complete)) t.duration = d;
    any ||= changed;
  }
  const keep = (t: Episode['takes'][number]) => t.duration > 0.2 || t.tracks.some((tr) => !tr.complete);
  for (const t of e.takes) if (!keep(t)) await store.remove(`ep/${e.id}/${t.id}`);
  const before = e.takes.length;
  e.takes = e.takes.filter(keep);
  return any || before !== e.takes.length;
}
/** told before the open episode changes or goes away, so nothing keeps writing into the wrong one */
export const beforeLeave: ((next: string | null) => void)[] = [];
export async function openEpisode(id: string) {
  if (current.value?.id === id) return current.value;
  beforeLeave.forEach((fn) => fn(id));
  await saveNow();
  const prev = current.value;
  const e = await db.get(id);
  if (!e) {
    current.value = null;
    return null;
  }
  if (await repair(e)) await db.put(e);
  current.value = e;
  // the one that was open before, if nothing was ever put in it
  if (prev && prev.id !== id && blank(prev)) {
    await db.del(prev.id);
    await store.remove(`ep/${prev.id}`).catch(() => {});
    episodes.value = episodes.value.filter((x) => x.id !== prev.id);
  }
  return e;
}
/** asked before an episode is deleted. a live call says no for its own episode, so deleting a recording can never end a call */
export const inUse: ((id: string) => boolean)[] = [];
export async function removeEpisode(id: string): Promise<boolean> {
  if (inUse.some((f) => f(id))) return false;
  if (current.value?.id === id) {
    beforeLeave.forEach((fn) => fn(null));
    await saveNow();
  }
  await db.del(id);
  await store.remove(`ep/${id}`);
  episodes.value = episodes.value.filter((e) => e.id !== id);
  if (current.value?.id === id) current.value = null;
  return true;
}

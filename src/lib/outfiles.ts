// The files of a take, as one list, whoever recorded them. The same three ways out for everyone:
// to this device, to Google Drive, or gone. Recordings live in the browser's private storage until then and take its space.
import { signal } from '@preact/signals';
import { canShare, download } from './deliver';
import { fileBlob, checkSpace, store } from './storage';
import { wavHeader } from './wav';
import { sendToDrive, type DriveSrc } from './drive';
import { update } from './state';
import type { Episode } from './types';

export interface OutFile {
  /** the path in this browser's storage. it is also the key */
  path: string;
  /** what the button says: whose voice or video */
  label: string;
  /** whose it is, said under the kind of file */
  who: string;
  kind: 'voice' | 'video';
  name: string;
  mime: string;
  src: DriveSrc;
  bytes: number;
  /** the file is whole. a take still being written is not saved yet */
  ready: boolean;
}
export interface OutTake {
  id: string;
  /** Take 3 */
  title: string;
  seconds: number;
  files: OutFile[];
  /** why a take has no video, or whose recording stays on another device */
  note?: string;
}

/** files handed to this device in this visit. a file in Drive is known from the Drive list */
export const savedHere = signal<Set<string>>(new Set());
const mark = (paths: string[]) => (savedHere.value = new Set([...savedHere.value, ...paths]));

export async function fileOf(f: OutFile): Promise<File> {
  const raw = await fileBlob(f.src.path);
  if (!f.src.wav) return new File([raw], f.name, { type: f.mime });
  const n = raw.size - (raw.size % 2);
  return new File([wavHeader(n, f.src.wav), raw.slice(0, n)], f.name, { type: 'audio/wav' });
}

/** sharing reads every file into memory. past this, they go out as downloads one after another */
const SHARE_MAX = 200 * 1024 * 1024;
/**
 * hands files to this device. on an iPad the share sheet takes them all at once (Save to Files).
 * elsewhere each one downloads. true when it went
 */
export async function saveToDevice(files: OutFile[], title: string): Promise<boolean> {
  const ok = files.filter((f) => f.ready);
  if (!ok.length) return false;
  let got: File[];
  try {
    got = await Promise.all(ok.map(fileOf));
  } catch {
    return false;
  }
  const size = got.reduce((a, f) => a + f.size, 0);
  let shareable = false;
  try {
    shareable = size <= SHARE_MAX && got.every(canShare) && !!navigator.canShare?.({ files: got });
  } catch {}
  if (shareable) {
    try {
      await navigator.share({ files: got, title });
      mark(ok.map((f) => f.path));
      return true;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return false;
    }
  }
  for (let i = 0; i < got.length; i++) {
    download(got[i]);
    // a browser lets several downloads through when they do not all start in the same moment
    if (i < got.length - 1) await new Promise((r) => setTimeout(r, 700));
  }
  mark(ok.map((f) => f.path));
  return true;
}

/** puts the files in line for Drive, in Parola / folder */
export function saveToDrive(files: OutFile[], folder: string) {
  sendToDrive(
    files
      .filter((f) => f.ready)
      .map((f) => ({ name: f.name, mime: f.mime, folder: ['Parola', folder || 'Parola'], src: f.src })),
  );
}

/** a take of an episode goes, with its files. cuts after it move back by its length */
export async function removeTakes(ep: Episode, ids: string[], drop: (takeId: string) => void) {
  update((e) => {
    for (const id of ids) {
      const i = e.takes.findIndex((k) => k.id === id);
      if (i < 0) continue;
      const s = e.takes.slice(0, i).reduce((a, k) => a + k.duration, 0);
      const d = e.takes[i].duration;
      e.takes.splice(i, 1);
      e.cuts = e.cuts.flatMap((c) => {
        if (c.to <= s) return [c];
        if (c.from >= s + d) return [{ ...c, from: c.from - d, to: c.to - d }];
        const from = Math.min(c.from, s);
        const to = c.to > s + d ? c.to - d : s;
        return to - from > 0.005 ? [{ ...c, from, to }] : [];
      });
    }
  }, true);
  for (const id of ids) {
    drop(id);
    await store.remove(`ep/${ep.id}/${id}`).catch(() => {});
  }
  checkSpace();
}

/** the host's takes, as lists of files */
export function episodeTakes(ep: Episode, t: { take: (n: number) => string; voice: (who: string) => string; video: (who: string) => string; nameOf: (id: string) => string; slug: (s: string) => string }): OutTake[] {
  const base = t.slug(ep.title || 'episode');
  return ep.takes.map((tk, i) => {
    const files: OutFile[] = [];
    for (const v of tk.videos) {
      const ext = v.mime.includes('mp4') ? 'mp4' : 'webm';
      files.push({
        path: v.file,
        label: t.video(t.nameOf(v.voiceId)),
        who: t.nameOf(v.voiceId),
        kind: 'video',
        name: `${base}-${t.slug(t.nameOf(v.voiceId))}-take${i + 1}.${ext}`,
        mime: v.mime.split(';')[0],
        src: { path: v.file },
        bytes: v.bytes,
        ready: v.complete && v.bytes > 0,
      });
    }
    for (const tr of tk.tracks)
      files.push({
        path: tr.file,
        label: t.voice(t.nameOf(tr.voiceId)),
        who: t.nameOf(tr.voiceId),
        kind: 'voice',
        name: `${base}-${t.slug(t.nameOf(tr.voiceId))}-take${i + 1}.wav`,
        mime: 'audio/wav',
        src: { path: tr.file, wav: tr.sampleRate },
        bytes: tr.samples * 2 + 44,
        ready: tr.complete,
      });
    return { id: tk.id, title: t.take(i + 1), seconds: tk.duration, files };
  });
}

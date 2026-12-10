// Google Drive. Each device sends its own files to its own Drive, straight from the browser.
// Only the files Parola makes can be seen by Parola there (the drive.file permission).
// Uploads are resumable and go in pieces, so a dropped connection or a reload carries on where it stopped.
import { signal, computed } from '@preact/signals';
import { fileBlob } from './storage';
import { wavHeader } from './wav';

const CLIENT_ID: string = (import.meta as any).env?.VITE_GOOGLE_CLIENT_ID || '';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const API = 'https://www.googleapis.com/drive/v3';
const UP = 'https://www.googleapis.com/upload/drive/v3';
/** a multiple of 256 KiB, as Drive asks */
const PIECE = 8 * 1024 * 1024;
const QKEY = 'parola.drive.q';
const FKEY = 'parola.drive.folders';
const WHO = 'parola.drive.who';

/** Parola was given a Google client. without one the switch says Drive is not set up yet */
export const driveReady = !!CLIENT_ID;

/** where a file comes from on this device. a raw voice gets its WAV header when it goes out */
export interface DriveSrc {
  path: string;
  /** sample rate of a raw voice. unset for a file that goes as it is */
  wav?: number;
}
export interface DriveItem {
  id: string;
  name: string;
  mime: string;
  /** folders under My Drive, made when missing */
  folder: string[];
  src: DriveSrc;
  total: number;
  sent: number;
  uri?: string;
  state: 'wait' | 'up' | 'done' | 'fail';
  error?: string;
}

/** files that are whole in Drive. kept after the line of uploads is cleared, so a take still says it is there */
export const inDrive = signal<Set<string>>(new Set(JSON.parse(read('parola.drive.done') || '[]')));
const keepDone = () => write('parola.drive.done', JSON.stringify([...inDrive.value].slice(-2000)));
/** everything that was asked to go to Drive and has not been cleared */
export const driveQueue = signal<DriveItem[]>(load());
/** Drive is connected in this visit, with a token that still works */
export const driveOn = signal(false);
/** the Google account it went to, to show on the switch */
export const driveWho = signal<string>(read(WHO) || '');
/** files are waiting and the token ran out. a press is needed to carry on, browsers only open the Google window after one */
export const driveBlocked = signal(false);
export const drivePending = computed(() => driveQueue.value.filter((i) => i.state !== 'done'));
export const driveProgress = computed(() => {
  const list = driveQueue.value.filter((i) => i.state !== 'fail');
  const total = list.reduce((a, i) => a + i.total, 0);
  const sent = list.reduce((a, i) => a + (i.state === 'done' ? i.total : i.sent), 0);
  return { total, sent, left: list.filter((i) => i.state !== 'done').length };
});

function read(k: string) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function write(k: string, v: string) {
  try {
    localStorage.setItem(k, v);
  } catch {}
}
function load(): DriveItem[] {
  try {
    const raw = JSON.parse(read(QKEY) || '[]');
    if (!Array.isArray(raw)) return [];
    // what was going up when the page closed waits again. what was done a day ago is let go
    return raw.filter((i: DriveItem) => i && i.id && i.src?.path).map((i: DriveItem) => (i.state === 'up' ? { ...i, state: 'wait' } : i));
  } catch {
    return [];
  }
}
function save() {
  write(QKEY, JSON.stringify(driveQueue.value));
}
const touch = () => {
  driveQueue.value = [...driveQueue.value];
  save();
};

// the token lives in memory and in this tab only. it lasts an hour
let token = '';
let until = 0;
try {
  const t = JSON.parse(sessionStorage.getItem('parola.drive.t') || 'null');
  if (t && t.until > Date.now() + 60_000) {
    token = t.token;
    until = t.until;
    driveOn.value = true;
  }
} catch {}
const fresh = () => !!token && until > Date.now() + 60_000;

let gis: Promise<any> | null = null;
function loadGis(): Promise<any> {
  if ((window as any).google?.accounts?.oauth2) return Promise.resolve((window as any).google);
  if (gis) return gis;
  gis = new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => ((window as any).google?.accounts?.oauth2 ? res((window as any).google) : rej(new Error('gis')));
    s.onerror = () => {
      gis = null;
      rej(new Error('offline'));
    };
    document.head.appendChild(s);
  });
  return gis;
}
// loaded early when Drive was used before, so the Google window can open inside the press that asks for it
if (driveReady && (read(WHO) || read(QKEY)?.length)) setTimeout(() => loadGis().catch(() => {}), 1500);

/**
 * asks Google for a token. must be called from a press: the window it opens is blocked otherwise.
 * the first time the person chooses an account and agrees. after that it closes by itself
 */
export async function connectDrive(): Promise<boolean> {
  if (!driveReady) return false;
  if (fresh()) return true;
  let g: any;
  try {
    g = await loadGis();
  } catch {
    return false;
  }
  const ok = await new Promise<boolean>((res) => {
    const client = g.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPE,
      prompt: read(WHO) ? '' : 'consent',
      callback: (r: any) => {
        if (!r || r.error || !r.access_token) return res(false);
        token = r.access_token;
        until = Date.now() + (Number(r.expires_in) || 3600) * 1000;
        try {
          sessionStorage.setItem('parola.drive.t', JSON.stringify({ token, until }));
        } catch {}
        res(true);
      },
      error_callback: () => res(false),
    });
    client.requestAccessToken();
  });
  driveOn.value = ok;
  if (ok) {
    driveBlocked.value = false;
    whoAmI();
    pumpDrive();
  }
  return ok;
}
export function disconnectDrive() {
  const t = token;
  token = '';
  until = 0;
  driveOn.value = false;
  try {
    sessionStorage.removeItem('parola.drive.t');
  } catch {}
  try {
    if (t) (window as any).google?.accounts?.oauth2?.revoke?.(t, () => {});
  } catch {}
}
async function whoAmI() {
  try {
    const r = await api(`${API}/about?fields=user(displayName,emailAddress)`);
    const j = await r.json();
    const who = j.user?.emailAddress || j.user?.displayName || '';
    if (who) {
      driveWho.value = who;
      write(WHO, who);
    }
  } catch {}
}

async function api(url: string, init: RequestInit = {}) {
  if (!fresh()) throw new Error('token');
  const r = await fetch(url, { ...init, headers: { ...(init.headers || {}), Authorization: `Bearer ${token}` } });
  if (r.status === 401) {
    token = '';
    driveOn.value = false;
    throw new Error('token');
  }
  return r;
}

/** a folder path under My Drive. found or made once, then remembered */
async function folderId(path: string[]): Promise<string> {
  let known: Record<string, string> = {};
  try {
    known = JSON.parse(read(FKEY) || '{}');
  } catch {}
  let parent = 'root';
  let key = '';
  for (const name of path) {
    key += '/' + name;
    if (known[key]) {
      parent = known[key];
      continue;
    }
    const q = `name='${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and '${parent}' in parents and trashed=false`;
    const found = await (await api(`${API}/files?q=${encodeURIComponent(q)}&fields=files(id)&spaces=drive`)).json();
    let id = found.files?.[0]?.id;
    if (!id) {
      const made = await api(`${API}/files?fields=id`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, mimeType: 'application/vnd.google-apps.folder', parents: [parent] }),
      });
      if (!made.ok) throw new Error('folder');
      id = (await made.json()).id;
    }
    known[key] = id;
    write(FKEY, JSON.stringify(known));
    parent = id;
  }
  return parent;
}

async function blobOf(src: DriveSrc): Promise<Blob> {
  const f = await fileBlob(src.path);
  if (!src.wav) return f;
  const n = f.size - (f.size % 2);
  return new Blob([wavHeader(n, src.wav), f.slice(0, n)], { type: 'audio/wav' });
}

/** puts files in line for Drive. the same file is never put in twice */
export function sendToDrive(items: Omit<DriveItem, 'id' | 'sent' | 'state' | 'total'>[]) {
  const have = new Set([...driveQueue.value.filter((i) => i.state !== 'fail').map((i) => i.src.path), ...inDrive.value]);
  const add = items
    .filter((i) => !have.has(i.src.path))
    .map((i) => ({ ...i, id: Math.random().toString(36).slice(2), sent: 0, total: 0, state: 'wait' as const }));
  // one that failed before is tried again
  driveQueue.value = [...driveQueue.value.filter((q) => !(q.state === 'fail' && items.some((i) => i.src.path === q.src.path))), ...add];
  save();
  pumpDrive();
}
/** a file is in Drive, on its way, or not asked for */
export function driveState(path: string): DriveItem['state'] | null {
  return driveQueue.value.find((i) => i.src.path === path)?.state ?? (inDrive.value.has(path) ? 'done' : null);
}
/** files that are going away from this browser stop going to Drive too */
export function forgetDrive(paths: string[]) {
  const gone = new Set(paths);
  driveQueue.value = driveQueue.value.filter((i) => i.state === 'done' || !gone.has(i.src.path));
  save();
  // a path can come back for a new take. what was in Drive under it is not this file
  inDrive.value = new Set([...inDrive.value].filter((x) => !gone.has(x)));
  keepDone();
}
export function clearDone() {
  driveQueue.value = driveQueue.value.filter((i) => i.state !== 'done');
  save();
}

let pumping = false;
/** sends what is waiting, one file at a time, piece by piece */
export async function pumpDrive() {
  if (pumping) return;
  if (!driveQueue.value.some((i) => i.state === 'wait')) return;
  if (!fresh()) {
    driveBlocked.value = true;
    return;
  }
  pumping = true;
  try {
    for (;;) {
      const it = driveQueue.value.find((i) => i.state === 'wait');
      if (!it) break;
      if (!fresh()) {
        driveBlocked.value = true;
        break;
      }
      await upload(it).catch((e) => {
        if ((e as Error).message === 'token' || (e as Error).message === 'offline') {
          it.state = 'wait';
          if ((e as Error).message === 'token') driveBlocked.value = true;
        } else {
          it.state = 'fail';
          it.error = (e as Error).message;
        }
        touch();
      });
      if (it.state === 'wait') break;
    }
  } finally {
    pumping = false;
  }
}

async function upload(it: DriveItem) {
  const blob = await blobOf(it.src).catch(() => {
    throw new Error('missing');
  });
  it.total = blob.size;
  it.state = 'up';
  touch();
  // carry on from what Drive already has, when it says
  if (it.uri && it.sent) {
    const r = await api(it.uri, { method: 'PUT', headers: { 'Content-Range': `bytes */${blob.size}` } }).catch(() => null);
    if (r && (r.status === 200 || r.status === 201)) return finish(it);
    const range = r?.headers.get('Range');
    it.sent = r && r.status === 308 ? (range ? Number(range.split('-')[1]) + 1 : 0) : 0;
    if (!r || (r.status !== 308 && r.status !== 200)) it.uri = undefined;
  }
  if (!it.uri) {
    const parent = await folderId(it.folder);
    const r = await api(`${UP}/files?uploadType=resumable&fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': it.mime, 'X-Upload-Content-Length': String(blob.size) },
      body: JSON.stringify({ name: it.name, parents: [parent], mimeType: it.mime }),
    });
    const uri = r.headers.get('Location');
    if (!r.ok || !uri) throw new Error('start');
    it.uri = uri;
    it.sent = 0;
    touch();
  }
  while (it.sent < blob.size) {
    const end = Math.min(blob.size, it.sent + PIECE);
    let r: Response;
    try {
      r = await api(it.uri!, { method: 'PUT', headers: { 'Content-Range': `bytes ${it.sent}-${end - 1}/${blob.size}` }, body: blob.slice(it.sent, end) });
    } catch (e) {
      if ((e as Error).message === 'token') throw e;
      throw new Error('offline');
    }
    if (r.status === 200 || r.status === 201) {
      it.sent = blob.size;
      break;
    }
    if (r.status !== 308) throw new Error(`put ${r.status}`);
    const range = r.headers.get('Range');
    it.sent = range ? Number(range.split('-')[1]) + 1 : end;
    touch();
  }
  finish(it);
}
function finish(it: DriveItem) {
  it.sent = it.total;
  it.state = 'done';
  inDrive.value = new Set([...inDrive.value, it.src.path]);
  keepDone();
  touch();
}
/** loads Google's sign in script ahead, so the window can open right inside the press that asks for it */
export function warmDrive() {
  if (driveReady) loadGis().catch(() => {});
}
// what was left waiting from an earlier visit
setTimeout(() => pumpDrive(), 2500);
// back online, or back in front of the page: carry on
addEventListener('online', () => pumpDrive());
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && pumpDrive());

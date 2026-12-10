import { signal } from '@preact/signals';

const worker = new Worker(new URL('./store.worker.ts', import.meta.url), { type: 'module' });
let seq = 0;
const waiting = new Map<number, { res: (v: any) => void; rej: (e: Error) => void }>();

/** bytes safely on disk, by file path */
export const savedBytes = signal<Record<string, number>>({});
/** something could not be written. shown until the person closes it */
export interface StoreError {
  full: boolean; // the device ran out of room
  detail: string;
}
export const storeError = signal<StoreError | null>(null);
const isFull = (err: string) => /quota|no space|short write/i.test(err);
/** the first failure is the one that matters. the ones that follow it are echoes */
export function failed(err: unknown, full?: boolean) {
  const detail = String((err as Error)?.message ?? err);
  if (!storeError.value) storeError.value = { full: full ?? isFull(detail), detail };
}
let free: number | null = null;
/** bytes this site may still write, as of the last look, or null when the browser will not say */
export const freeSpace = () => free;
/** looked at ahead of time, so pressing record never waits for the answer */
export async function checkSpace() {
  try {
    const est = await navigator.storage.estimate();
    free = est.quota === undefined ? null : Math.max(0, est.quota - (est.usage ?? 0));
  } catch {
    free = null;
  }
  return free;
}
checkSpace();
const listeners = new Set<(path: string, size: number) => void>();
export const onSaved = (fn: (path: string, size: number) => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

worker.onmessage = (e) => {
  const m = e.data;
  if (m.id) {
    const w = waiting.get(m.id);
    waiting.delete(m.id);
    if (!w) return;
    if (m.err) w.rej(Object.assign(new Error(m.err), { full: !!m.full }));
    else w.res(m.r);
  } else if (m.t === 'saved') {
    savedBytes.value = { ...savedBytes.value, [m.path]: m.size };
    listeners.forEach((fn) => fn(m.path, m.size));
  } else if (m.t === 'error') failed(m.err, m.full || undefined);
};
// a worker that dies must not leave anyone waiting for an answer
const dead = (why: string) => {
  for (const w of waiting.values()) w.rej(new Error(why));
  waiting.clear();
  failed(why, false);
};
worker.onerror = (e) => dead(e.message || 'storage worker stopped');
worker.onmessageerror = () => dead('storage worker message lost');
function call<T>(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<T> {
  return new Promise((res, rej) => {
    const id = ++seq;
    waiting.set(id, { res, rej });
    worker.postMessage({ ...msg, id }, transfer);
  });
}
export const store = {
  pcm(file: string, peaks: string, sr: number, f32: Float32Array) {
    worker.postMessage({ op: 'pcm', file, peaks, sr, f32 }, [f32.buffer]);
  },
  pcm16: (file: string, peaks: string, sr: number, buf: ArrayBuffer) => call<number>({ op: 'pcm16', file, peaks, sr, buf }, [buf]),
  append: (file: string, buf: ArrayBuffer) => call<number>({ op: 'append', file, buf }, [buf]),
  write: (file: string, buf: ArrayBuffer) => call<number>({ op: 'write', file, buf }, [buf]),
  read: (file: string, at: number, len: number) => call<ArrayBuffer>({ op: 'read', file, at, len }),
  size: (file: string) => call<number>({ op: 'size', file }),
  trim: (file: string, to: number) => call<number>({ op: 'trim', file, to }),
  close: (files: string[]) => call<void>({ op: 'close', files }),
  remove: (file: string) => call<void>({ op: 'remove', file }),
  usage: (dir: string) => call<number>({ op: 'usage', file: dir }),
  ok: () => call<boolean>({ op: 'ping' }).catch(() => false),
};

export async function fileBlob(path: string): Promise<File> {
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop()!;
  let d = await navigator.storage.getDirectory();
  for (const p of parts) d = await d.getDirectoryHandle(p);
  return (await d.getFileHandle(name)).getFile();
}

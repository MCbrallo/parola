/// <reference lib="webworker" />
// Writes audio and video to the origin private file system as it arrives, so a crash loses at most a second.
export {};
declare const self: DedicatedWorkerGlobalScope;

interface SyncHandle {
  read(buf: ArrayBufferView, o?: { at: number }): number | Promise<number>;
  write(buf: ArrayBufferView | ArrayBuffer, o?: { at: number }): number | Promise<number>;
  flush(): void | Promise<void>;
  getSize(): number | Promise<number>;
  truncate(n: number): void | Promise<void>;
  close(): void | Promise<void>;
}
interface PeakState {
  block: number;
  n: number;
  max: number;
  sum: number;
}
interface Open {
  h: SyncHandle;
  size: number;
  dirty: boolean;
  /** a write failed. bytes past size may be on disk and are cut off when the file closes */
  torn?: boolean;
  pk?: PeakState;
}
const files = new Map<string, Open>();
const opening = new Map<string, Promise<Open>>();

async function dir(parts: string[], create: boolean) {
  let d = await navigator.storage.getDirectory();
  for (const p of parts) d = await d.getDirectoryHandle(p, { create });
  return d;
}
async function fileHandle(path: string, create: boolean) {
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop()!;
  const d = await dir(parts, create);
  return d.getFileHandle(name, { create });
}
function get(path: string): Promise<Open> {
  const o = files.get(path);
  if (o) return Promise.resolve(o);
  let p = opening.get(path);
  if (!p) {
    p = (async () => {
      const fh = await fileHandle(path, true);
      const h = (await (fh as any).createSyncAccessHandle()) as SyncHandle;
      const size = await h.getSize();
      const op: Open = { h, size, dirty: false };
      files.set(path, op);
      opening.delete(path);
      return op;
    })();
    opening.set(path, p);
  }
  return p;
}
/** all of it or an error. a full disk can answer with fewer bytes instead of throwing */
async function put(o: Open, data: ArrayBufferView) {
  let n: number;
  try {
    n = await o.h.write(data, { at: o.size });
  } catch (e) {
    o.torn = true;
    throw e;
  }
  if (n !== data.byteLength) {
    o.torn = true;
    throw new DOMException(`short write, ${n} of ${data.byteLength}`, 'QuotaExceededError');
  }
  o.size += n;
  o.dirty = true;
}
async function append(path: string, data: ArrayBufferView) {
  const o = await get(path);
  await put(o, data);
  return o.size;
}
const dbByte = (v: number) => {
  if (v <= 0) return 0;
  const db = 20 * Math.log10(v);
  return Math.max(0, Math.min(255, Math.round(((db + 96) / 96) * 255)));
};
// two bytes for every 10 ms: peak and rms, both on a 96 dB scale
async function peaks(path: string, sr: number, i16: Int16Array) {
  const o = await get(path);
  if (!o.pk) o.pk = { block: Math.round(sr / 100), n: 0, max: 0, sum: 0 };
  const pk = o.pk;
  const out: number[] = [];
  for (let i = 0; i < i16.length; i++) {
    const v = Math.abs(i16[i]) / 32768;
    if (v > pk.max) pk.max = v;
    pk.sum += v * v;
    if (++pk.n === pk.block) {
      out.push(dbByte(pk.max), dbByte(Math.sqrt(pk.sum / pk.block)));
      pk.n = 0;
      pk.max = 0;
      pk.sum = 0;
    }
  }
  if (out.length) await put(o, new Uint8Array(out));
}
function toI16(f: Float32Array) {
  const o = new Int16Array(f.length);
  for (let i = 0; i < f.length; i++) {
    const s = f[i] < -1 ? -1 : f[i] > 1 ? 1 : f[i];
    o[i] = s < 0 ? s * 32768 : s * 32767;
  }
  return o;
}
async function closeFile(path: string) {
  if (opening.has(path)) await opening.get(path);
  const o = files.get(path);
  if (!o) return;
  files.delete(path);
  try {
    if (o.torn) await o.h.truncate(o.size);
    await o.h.flush();
  } catch {}
  await o.h.close();
}
/** cut a file back to a known length, to continue a transfer from a clean point */
async function trim(path: string, to: number) {
  const o = await get(path);
  if (to < o.size) {
    await o.h.truncate(to);
    o.size = to;
    o.dirty = true;
  }
  // the half block of levels that was in memory belongs to bytes that are gone
  o.pk = undefined;
  return o.size;
}
async function read(path: string, at: number, len: number) {
  const o = files.get(path);
  if (o) {
    const n = Math.max(0, Math.min(len, o.size - at));
    const buf = new Uint8Array(n);
    if (n) await o.h.read(buf, { at });
    return buf.buffer;
  }
  let fh: FileSystemFileHandle;
  try {
    fh = await fileHandle(path, false);
  } catch {
    return new ArrayBuffer(0);
  }
  const f = await fh.getFile();
  return f.slice(at, at + len).arrayBuffer();
}
async function size(path: string) {
  const o = files.get(path);
  if (o) return o.size;
  try {
    return (await (await fileHandle(path, false)).getFile()).size;
  } catch {
    return 0;
  }
}
async function remove(path: string) {
  for (const k of [...files.keys()]) if (k === path || k.startsWith(path + '/')) await closeFile(k);
  const parts = path.split('/').filter(Boolean);
  const name = parts.pop()!;
  try {
    const d = await dir(parts, false);
    await d.removeEntry(name, { recursive: true });
  } catch {}
}
async function usage(path: string): Promise<number> {
  let total = 0;
  async function walk(d: FileSystemDirectoryHandle) {
    for await (const [, h] of (d as any).entries()) {
      if (h.kind === 'file') total += (await h.getFile()).size;
      else await walk(h);
    }
  }
  try {
    await walk(await dir(path.split('/').filter(Boolean), false));
  } catch {}
  return total;
}

setInterval(async () => {
  for (const [path, o] of files) {
    if (!o.dirty) continue;
    o.dirty = false;
    try {
      await o.h.flush();
      self.postMessage({ t: 'saved', path, size: o.size });
    } catch (err) {
      self.postMessage({ t: 'error', path, err: String(err), full: (err as DOMException)?.name === 'QuotaExceededError' });
    }
  }
}, 1000);

// one queue, so writes land in the order they were sent
let chain: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent) => {
  const m = e.data;
  chain = chain.then(async () => {
    try {
      let r: unknown;
      let tr: Transferable[] = [];
      switch (m.op) {
        case 'pcm': {
          const i16 = toI16(m.f32 as Float32Array);
          r = await append(m.file, i16);
          await peaks(m.peaks, m.sr, i16);
          break;
        }
        case 'pcm16': {
          const i16 = new Int16Array(m.buf as ArrayBuffer);
          r = await append(m.file, i16);
          await peaks(m.peaks, m.sr, i16);
          break;
        }
        case 'append':
          r = await append(m.file, new Uint8Array(m.buf as ArrayBuffer));
          break;
        case 'write': {
          await remove(m.file);
          try {
            r = await append(m.file, new Uint8Array(m.buf as ArrayBuffer));
          } finally {
            await closeFile(m.file);
          }
          break;
        }
        case 'read':
          r = await read(m.file, m.at, m.len);
          tr = [r as ArrayBuffer];
          break;
        case 'size':
          r = await size(m.file);
          break;
        case 'trim':
          r = await trim(m.file, m.to);
          break;
        case 'close':
          for (const f of m.files as string[]) await closeFile(f);
          break;
        case 'remove':
          await remove(m.file);
          break;
        case 'usage':
          r = await usage(m.file);
          break;
        case 'ping':
          r = typeof (await navigator.storage.getDirectory()) === 'object';
          break;
      }
      if (m.id) self.postMessage({ id: m.id, r }, tr);
    } catch (err) {
      const full = (err as DOMException)?.name === 'QuotaExceededError';
      if (m.id) self.postMessage({ id: m.id, err: String(err), full });
      else self.postMessage({ t: 'error', path: m.file, err: String(err), full });
    }
  });
};

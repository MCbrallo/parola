import type { Episode } from './types';

// Episode metadata lives in IndexedDB. Audio and video live in the origin private file system.
let dbp: Promise<IDBDatabase> | null = null;
function open(): Promise<IDBDatabase> {
  if (!dbp) {
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open('parola', 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore('episodes', { keyPath: 'id' });
        r.result.createObjectStore('kv');
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  return dbp;
}
function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return open().then(
    (db) =>
      new Promise<T>((res, rej) => {
        const t = db.transaction(store, mode);
        const rq = fn(t.objectStore(store));
        // a write is handed to the disk at once. a page that is about to close may never reach the automatic commit
        if (mode === 'readwrite') {
          try {
            t.commit?.();
          } catch {}
        }
        t.oncomplete = () => res(rq.result);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      }),
  );
}
export const db = {
  all: () => tx<Episode[]>('episodes', 'readonly', (s) => s.getAll()),
  get: (id: string) => tx<Episode | undefined>('episodes', 'readonly', (s) => s.get(id)),
  put: (e: Episode) => tx('episodes', 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(e)))),
  del: (id: string) => tx('episodes', 'readwrite', (s) => s.delete(id)),
  kvGet: <T,>(k: string) => tx<T | undefined>('kv', 'readonly', (s) => s.get(k)),
  kvSet: (k: string, v: unknown) => tx('kv', 'readwrite', (s) => s.put(v, k)),
};

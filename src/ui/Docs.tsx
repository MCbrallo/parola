import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { T } from '../i18n';
import { importDoc, kindOf, loadDoc, type Loaded } from '../lib/docs';
import { current, update } from '../lib/state';
import type { Doc } from '../lib/types';

const ACCEPT = '.pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation';
/** one way to add a PDF or a PowerPoint to the open episode, shared by every place that offers it */
export function useDocAdder() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const add = async (files: File[]) => {
    const ep = current.value;
    if (!ep || !files.length) return [] as Doc[];
    const t = T.value;
    const made: Doc[] = [];
    setMsg('');
    setBusy(true);
    for (const f of files) {
      if (!kindOf(f)) {
        setMsg(t.docs.badType);
        continue;
      }
      try {
        const d = await importDoc(ep.id, f);
        made.push(d);
        update((e) => (e.docs = [...(e.docs ?? []), d]), true);
      } catch {
        setMsg(t.docs.failed);
      }
    }
    setBusy(false);
    return made;
  };
  const onDone = useRef<(d: Doc[]) => void>(() => {});
  const input = (
    <input
      ref={ref}
      type="file"
      class="sr"
      tabIndex={-1}
      aria-hidden="true"
      multiple
      accept={ACCEPT}
      onChange={async (e) => {
        const el = e.target as HTMLInputElement;
        const files = Array.from(el.files ?? []);
        el.value = '';
        onDone.current(await add(files));
      }}
    />
  );
  return { busy, msg, setMsg, setBusy, add, input, open: (then?: (d: Doc[]) => void) => ((onDone.current = then ?? (() => {})), ref.current?.click()) };
}

/** how far a page can be enlarged. 1 is the whole page in view */
export const ZOOM_MAX = 5;
export const clampZoom = (z: number) => Math.min(ZOOM_MAX, Math.max(1, Math.round(z * 100) / 100));

/** one page of a document, as large as its box allows. a PDF page can be enlarged with two fingers, a double tap, ctrl and the wheel, or the keys under it */
export function DocPage({ doc, page, size, zoom = 1, onZoom }: { doc: Doc; page: number; size?: number; zoom?: number; onZoom?: (z: number) => void }) {
  const t = T.value;
  const [l, setL] = useState<Loaded | null>(null);
  const [bad, setBad] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const cv = useRef<HTMLCanvasElement>(null);
  // the page at zoom 1, in screen pixels, and the zoom shown right now. a pinch moves this one before the page is drawn again
  const fitSize = useRef<{ w: number; h: number } | null>(null);
  const shown = useRef(zoom);
  const zoomTo = useRef(onZoom);
  zoomTo.current = onZoom;
  useEffect(() => {
    let live = true;
    setL(null);
    setBad(false);
    loadDoc(doc).then(
      (x) => live && setL(x),
      () => live && setBad(true),
    );
    return () => {
      live = false;
    };
  }, [doc.id]);

  /** shows the page at z straight away, stretched, keeping the point that was under (fx0, fy0) under (x, y). the sharp page follows */
  const preview = (z: number, x0: number, y0: number, x = x0, y = y0) => {
    const el = box.current;
    const c = cv.current;
    const f = fitSize.current;
    if (!el || !c || !f) return;
    const r = c.getBoundingClientRect();
    const fx = r.width ? (x0 - r.left) / r.width : 0.5;
    const fy = r.height ? (y0 - r.top) / r.height : 0.5;
    c.style.width = `${Math.round(f.w * z)}px`;
    c.style.height = `${Math.round(f.h * z)}px`;
    const r2 = c.getBoundingClientRect();
    el.scrollLeft += r2.left + fx * r2.width - x;
    el.scrollTop += r2.top + fy * r2.height - y;
    shown.current = z;
  };

  // a zoom that came from outside, the keys or the slider, grows from the middle of the view
  useLayoutEffect(() => {
    if (Math.abs(shown.current - zoom) < 0.001) return;
    const el = box.current;
    if (!el || !fitSize.current) return void (shown.current = zoom);
    const r = el.getBoundingClientRect();
    preview(zoom, r.left + r.width / 2, r.top + r.height / 2);
  }, [zoom]);

  // a new page starts at its top left corner
  useLayoutEffect(() => {
    box.current?.scrollTo(0, 0);
  }, [page]);

  useEffect(() => {
    if (l?.kind !== 'pdf') return;
    let live = true;
    let task: any = null;
    let again = false;
    const draw = async () => {
      const el = box.current;
      const c = cv.current;
      if (!el || !c || !el.offsetWidth || !el.offsetHeight) return;
      if (task) {
        again = true;
        task.cancel();
        return;
      }
      try {
        const pg = await l.pdf.getPage(Math.min(l.pages, page + 1));
        if (!live) return;
        const base = pg.getViewport({ scale: 1 });
        // the box has a margin inside it. the whole page must fit within that at zoom 1
        const fit = Math.max(0.05, Math.min((el.offsetWidth - 24) / base.width, (el.offsetHeight - 24) / base.height));
        fitSize.current = { w: base.width * fit, h: base.height * fit };
        const z = zoom;
        const w = base.width * fit * z;
        const h = base.height * fit * z;
        // sharp on the screen, but never a canvas larger than an iPad can hold
        const d = Math.max(0.5, Math.min(2.5, devicePixelRatio || 1, Math.sqrt(16e6 / (w * h))));
        const vp = pg.getViewport({ scale: fit * z * d });
        // drawn off screen and shown when done, so a page never flashes half made
        const off = document.createElement('canvas');
        off.width = Math.floor(vp.width);
        off.height = Math.floor(vp.height);
        task = pg.render({ canvas: off, viewport: vp });
        await task.promise;
        task = null;
        if (!live) return;
        c.width = off.width;
        c.height = off.height;
        // a pinch still going on keeps its own size. the sharp page takes it when the fingers lift
        if (Math.abs(shown.current - z) < 0.001) {
          c.style.width = `${Math.round(w)}px`;
          c.style.height = `${Math.round(h)}px`;
        }
        c.getContext('2d')!.drawImage(off, 0, 0);
      } catch {
        task = null;
      }
      if (again && live) {
        again = false;
        draw();
      }
    };
    draw();
    const ro = new ResizeObserver(() => draw());
    if (box.current) ro.observe(box.current);
    return () => {
      live = false;
      ro.disconnect();
      task?.cancel();
    };
  }, [l, page, zoom]);

  // fingers, a double tap, ctrl and the wheel (a trackpad pinch arrives like that too)
  useEffect(() => {
    const el = box.current;
    if (l?.kind !== 'pdf' || !el) return;
    const commit = () => zoomTo.current?.(clampZoom(shown.current));
    let pinch: { d: number; z: number; x: number; y: number } | null = null;
    let tap = { at: 0, x: 0, y: 0 };
    let moved = false;
    const two = (e: TouchEvent) => {
      const [a, b] = [e.touches[0], e.touches[1]];
      return { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const toggle = (x: number, y: number) => {
      preview(shown.current > 1.05 ? 1 : 2.5, x, y);
      commit();
    };
    const start = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const g = two(e);
        pinch = { d: g.d, z: shown.current, x: g.x, y: g.y };
      } else if (e.touches.length === 1) moved = false;
    };
    const move = (e: TouchEvent) => {
      if (e.touches.length === 1) moved = true;
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const g = two(e);
      const z = Math.min(ZOOM_MAX, Math.max(1, (pinch.z * g.d) / Math.max(1, pinch.d)));
      // the point between the fingers follows them, so a pinch also moves the page
      preview(z, pinch.x, pinch.y, g.x, g.y);
      pinch.x = g.x;
      pinch.y = g.y;
    };
    const end = (e: TouchEvent) => {
      if (pinch) {
        if (e.touches.length < 2) {
          pinch = null;
          commit();
        }
        return;
      }
      if (e.touches.length || moved || !e.changedTouches.length) return;
      const p = e.changedTouches[0];
      const now = Date.now();
      if (now - tap.at < 320 && Math.hypot(p.clientX - tap.x, p.clientY - tap.y) < 30) {
        e.preventDefault();
        tap.at = 0;
        toggle(p.clientX, p.clientY);
      } else tap = { at: now, x: p.clientX, y: p.clientY };
    };
    let wheelDone = 0;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      preview(Math.min(ZOOM_MAX, Math.max(1, shown.current * Math.exp(-e.deltaY / 120))), e.clientX, e.clientY);
      clearTimeout(wheelDone);
      wheelDone = window.setTimeout(commit, 160);
    };
    const dbl = (e: MouseEvent) => toggle(e.clientX, e.clientY);
    // Safari zooms the whole page with two fingers unless it is told not to here
    const stop = (e: Event) => e.preventDefault();
    el.addEventListener('touchstart', start, { passive: false });
    el.addEventListener('touchmove', move, { passive: false });
    el.addEventListener('touchend', end, { passive: false });
    el.addEventListener('touchcancel', end);
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('dblclick', dbl);
    el.addEventListener('gesturestart', stop);
    el.addEventListener('gesturechange', stop);
    return () => {
      clearTimeout(wheelDone);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('dblclick', dbl);
      el.removeEventListener('gesturestart', stop);
      el.removeEventListener('gesturechange', stop);
    };
  }, [l]);

  if (bad) return <p class="muted docpage-msg">{t.docs.failed}</p>;
  if (!l) return <p class="muted docpage-msg">{t.docs.loading}</p>;
  if (l.kind === 'pdf')
    return (
      <div class={`docpage pdf${zoom > 1.01 ? ' zoomed' : ''}`} ref={box} tabIndex={0} aria-label={t.docs.pinch}>
        <canvas ref={cv} role="img" aria-label={`${doc.name}. ${t.docs.page(page + 1, l.pages)}`} />
      </div>
    );
  const s = l.slides[Math.min(l.pages - 1, page)];
  return (
    <div class="docpage slide" style={size ? { '--ps': size } : undefined} tabIndex={0}>
      {s.title ? <h3>{s.title}</h3> : null}
      {s.lines.length ? (
        <ul>
          {s.lines.map((x, i) => (
            <li key={i}>{x}</li>
          ))}
        </ul>
      ) : null}
      {s.images.length ? (
        <div class="pics">
          {s.images.map((src) => (
            <img key={src} src={src} alt="" />
          ))}
        </div>
      ) : null}
      {s.notes ? (
        <div class="notes-box">
          <span class="legend">{t.docs.notes}</span>
          <p>{s.notes}</p>
        </div>
      ) : null}
    </div>
  );
}

/** the keys that turn a page. a sheet that holds a document listens with this too, so the arrows work wherever the focus is inside it */
export function turnPage(e: KeyboardEvent, page: number, last: number, onPage: (p: number) => void) {
  if (e.defaultPrevented || (e.target as HTMLElement).closest?.('input,textarea,select')) return;
  const d = e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'PageUp' ? -1 : 0;
  if (!d) return;
  e.preventDefault();
  onPage(Math.max(0, Math.min(last, page + d)));
}
/** a document with its page turner. arrows on a keyboard, big keys for a thumb. a PDF also has its zoom under it */
export function DocPager({ doc, page, onPage, size, zoom, onZoom }: { doc: Doc; page: number; onPage: (p: number) => void; size?: number; zoom?: number; onZoom?: (z: number) => void }) {
  const t = T.value;
  const last = doc.pages - 1;
  const go = (d: number) => onPage(Math.max(0, Math.min(last, page + d)));
  const [own, setOwn] = useState(1);
  const z = zoom ?? own;
  const setZ = (v: number) => (onZoom ?? setOwn)(clampZoom(v));
  const pdf = doc.kind === 'pdf';
  return (
    <div
      class="docpager"
      onKeyDown={(e) => {
        if (pdf && !(e.target as HTMLElement).closest?.('input,textarea,select')) {
          const k = e.key === '+' || e.key === '=' ? 1.25 : e.key === '-' ? 0.8 : e.key === '0' ? 0 : -1;
          if (k >= 0) {
            e.preventDefault();
            return setZ(k ? z * k : 1);
          }
        }
        turnPage(e, page, last, onPage);
      }}
    >
      <DocPage doc={doc} page={page} size={size} zoom={pdf ? z : 1} onZoom={pdf ? setZ : undefined} />
      <div class="docnav">
        <div class="docnav-pages">
          <button class="key" onClick={() => go(-1)} disabled={page <= 0} aria-label={t.docs.prev}>
            ←
          </button>
          <span class="data" aria-live="polite">
            {t.docs.page(page + 1, doc.pages)}
          </span>
          <button class="key" onClick={() => go(1)} disabled={page >= last} aria-label={t.docs.next}>
            →
          </button>
        </div>
        {pdf ? (
          <div class="docnav-zoom" role="group" aria-label={t.docs.zoom}>
            <button class="key" onClick={() => setZ(z / 1.25)} disabled={z <= 1} aria-label={t.docs.zoomOut}>
              −
            </button>
            <button class="key quiet data" onClick={() => setZ(1)} disabled={z <= 1} aria-label={t.docs.fit}>
              {z <= 1 ? t.docs.fit : `${Math.round(z * 100)}%`}
            </button>
            <button class="key" onClick={() => setZ(z * 1.25)} disabled={z >= ZOOM_MAX} aria-label={t.docs.zoomIn}>
              +
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

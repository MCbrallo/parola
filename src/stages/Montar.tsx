import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { T } from '../i18n';
import { current, saveNow, settleArriving, update } from '../lib/state';
import { go } from '../lib/router';
import { player } from '../lib/player';
import { voiceColor } from '../lib/colors';
import { allMarkers, kept, keptLength, takeStarts, total } from '../lib/timeline';
import { defaultMix, loadPeaks, rows as buildRows, type Peaks, type Row } from '../lib/tracks';
import { pauses } from '../lib/analysis';
import { clamp, tc, tcMs } from '../lib/format';
import { uid, type Cut, type Episode, type Marker, type TrackMix } from '../lib/types';
import { VoiceLine } from '../ui/VoiceLine';
import { ask } from '../ui/Ask';

const RULER = 30;
interface View {
  pps: number; // pixels per second
  x: number; // seconds at the left edge
}
type Snap = { cuts: Cut[]; mix: Record<string, TrackMix>; marks: Record<string, Marker[]> };

export function Montar() {
  const t = T.value;
  const ep = current.value!;
  const len = total(ep);
  const rows = useMemo(() => buildRows(ep), [ep.takes, ep.mix, ep.voices]);
  const segs = useMemo(() => kept(len, ep.cuts), [len, ep.cuts]);
  const [peaks, setPeaks] = useState<Record<string, Peaks>>({});
  const [sel, setSel] = useState<{ a: number; b: number } | null>(null);
  const [sheet, setSheet] = useState<null | 'pauses' | 'changes' | 'marks' | { track: string }>(null);
  const view = useRef<View>({ pps: 0, x: 0 });
  const cv = useRef<HTMLCanvasElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const undo = useRef<Snap[]>([]);
  const redo = useRef<Snap[]>([]);
  const [, bump] = useState(0);
  const redraw = useRef(() => {});
  const pos = player.pos.value;
  const playing = player.playing.value;
  const selRef = useRef(sel);
  selRef.current = sel;

  useEffect(() => {
    let live = true;
    Promise.all(rows.map((r) => loadPeaks(r, len).then((p) => [r.voice.id, p] as const))).then((list) => live && setPeaks(Object.fromEntries(list)));
    return () => {
      live = false;
    };
  }, [rows, len]);
  useEffect(() => player.setPlan(rows, segs), [rows, segs]);
  useEffect(() => () => player.pause(), []);

  const snap = (): Snap => ({ cuts: structuredClone(current.value!.cuts), mix: structuredClone(current.value!.mix), marks: Object.fromEntries(current.value!.takes.map((k) => [k.id, structuredClone(k.markers)])) });
  /** the drag that is under way. everything it changes is one step back */
  const drag = useRef('');
  const edit = (fn: (e: Episode) => void, key = '') => {
    if (!key || drag.current !== key) {
      undo.current.push(snap());
      if (undo.current.length > 80) undo.current.shift();
    }
    drag.current = key;
    redo.current = [];
    // a cut or a switch is saved at once. a drag is saved when it ends
    update(fn, !key);
    bump((n) => n + 1);
  };
  const endDrag = () => {
    drag.current = '';
    void saveNow();
  };
  const step = (from: Snap[], to: Snap[]) => {
    const s = from.pop();
    if (!s) return;
    to.push(snap());
    drag.current = '';
    update((e) => {
      e.cuts = s.cuts;
      e.mix = s.mix;
      for (const k of e.takes) if (s.marks[k.id]) k.markers = s.marks[k.id];
    }, true);
    bump((n) => n + 1);
  };

  // drawing
  const draw = () => {
    const c = cv.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    const d = Math.min(2.5, devicePixelRatio || 1);
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) {
      c.width = Math.round(w * d);
      c.height = Math.round(h * d);
    }
    g.setTransform(d, 0, 0, d, 0, 0);
    g.clearRect(0, 0, w, h);
    const v = view.current;
    if (!v.pps && len > 0) v.pps = w / len;
    const css = getComputedStyle(c);
    const ink = css.getPropertyValue('--tinta').trim();
    const muted = css.getPropertyValue('--tinta-2').trim();
    const mesa = css.getPropertyValue('--papel').trim();
    const X = (s: number) => (s - v.x) * v.pps;
    const rowH = rows.length ? (h - RULER) / rows.length : 0;
    // ruler
    const steps = [0.1, 0.5, 1, 5, 10, 30, 60, 300, 600, 1800];
    const stepS = steps.find((s) => s * v.pps >= 90) ?? 3600;
    g.font = '500 11.5px Archivo, sans-serif';
    g.fillStyle = muted;
    g.textBaseline = 'middle';
    for (let s = Math.floor(v.x / stepS) * stepS; s < v.x + w / v.pps; s += stepS) {
      if (s < 0) continue;
      const x = Math.round(X(s));
      g.fillRect(x, RULER - 7, 1, 7);
      g.fillText(stepS < 1 ? tcMs(s) : tc(s, len >= 3600), x + 5, RULER / 2 - 1);
    }
    // waveforms, the same strokes the studio writes
    const i0head = 70;
    const HEAD = Math.min(i0head, rowH * 0.34);
    rows.forEach((r, i) => {
      const pk = peaks[r.voice.id];
      const top = RULER + i * rowH + (i === 0 ? HEAD : Math.min(48, rowH * 0.3));
      const lane = RULER + (i + 1) * rowH - top - 8;
      const mid = Math.round(top + lane / 2) + 0.5;
      g.fillStyle = muted;
      g.globalAlpha = 0.35;
      g.fillRect(0, mid - 0.5, w, 1);
      g.globalAlpha = 1;
      if (!pk) return;
      g.fillStyle = r.mix.mute ? muted : voiceColor(r.index);
      g.globalAlpha = r.mix.mute ? 0.4 : 1;
      const gain = Math.min(2, Math.pow(10, r.mix.gain / 20));
      for (let x = 0; x < w; x += 3) {
        const i0 = Math.max(0, Math.floor((v.x + x / v.pps) * 100));
        const i1 = Math.min(pk.peak.length, Math.max(i0 + 1, Math.ceil((v.x + (x + 3) / v.pps) * 100)));
        let m = 0;
        for (let k = i0; k < i1; k++) if (pk.peak[k] > m) m = pk.peak[k];
        if (!m) continue;
        const lv = Math.min(1, (m / 255) * 96 > 36 ? ((m / 255) * 96 - 36) / 60 : 0);
        const y = Math.max(0.75, Math.min(lane / 2, Math.pow(lv, 1.5) * (lane / 2) * gain));
        g.fillRect(x, mid - y, 2, y * 2);
      }
      g.globalAlpha = 1;
    });
    // take joins
    g.fillStyle = muted;
    g.globalAlpha = 0.5;
    takeStarts(ep).forEach((s) => s > 0 && g.fillRect(Math.round(X(s)), RULER, 1, h - RULER));
    g.globalAlpha = 1;
    // cuts
    for (const c2 of ep.cuts) {
      if (!c2.on) continue;
      const x0 = Math.round(X(c2.from));
      const x1 = Math.round(X(c2.to));
      if (x1 < 0 || x0 > w) continue;
      g.fillStyle = mesa;
      g.globalAlpha = 0.86;
      g.fillRect(x0, RULER, x1 - x0, h - RULER);
      g.globalAlpha = 1;
      g.save();
      g.beginPath();
      g.rect(x0, RULER, x1 - x0, h - RULER);
      g.clip();
      g.strokeStyle = muted;
      g.globalAlpha = 0.4;
      g.lineWidth = 1;
      for (let k = x0 - (h - RULER); k < x1; k += 8) {
        g.beginPath();
        g.moveTo(k, h);
        g.lineTo(k + (h - RULER), RULER);
        g.stroke();
      }
      g.restore();
      g.fillStyle = ink;
      g.fillRect(x0, RULER, 1, h - RULER);
      g.fillRect(x1 - 1, RULER, 1, h - RULER);
    }
    // markers
    const letters: Record<string, string> = { clip: t.markers.clip, repeat: t.markers.repeat, fact: t.markers.fact, cut: t.markers.cut, gap: t.markers.gap };
    g.font = '600 11px Archivo, sans-serif';
    for (const m of allMarkers(ep)) {
      const x = Math.round(X(m.at));
      if (x < -120 || x > w) continue;
      g.fillStyle = ink;
      g.fillRect(x, 0, 1, h);
      const label = letters[m.kind];
      const tw = g.measureText(label).width + 12;
      g.fillRect(x, RULER + 1, tw, 17);
      g.fillStyle = mesa;
      g.fillText(label, x + 6, RULER + 10);
    }
    // selection
    const s = selRef.current;
    if (s) {
      const x0 = X(s.a);
      const x1 = X(s.b);
      g.fillStyle = ink;
      g.globalAlpha = 0.1;
      g.fillRect(x0, RULER, x1 - x0, h - RULER);
      g.globalAlpha = 1;
      for (const x of [x0, x1]) {
        g.fillRect(Math.round(x) - 1, RULER, 2, h - RULER);
        g.fillRect(Math.round(x) - 8, h - 34, 16, 34);
      }
    }
    // playhead
    const px = Math.round(X(player.pos.peek()));
    g.fillStyle = ink;
    g.fillRect(px - 1, 0, 2, h);
    g.fillRect(px - 6, 0, 12, 6);
  };
  redraw.current = draw;
  useEffect(() => {
    draw();
  });
  useEffect(() => {
    const ro = new ResizeObserver(() => {
      const w = cv.current?.clientWidth ?? 0;
      if (w && len && view.current.pps < w / len) view.current = { pps: w / len, x: 0 };
      redraw.current();
    });
    if (wrap.current) ro.observe(wrap.current);
    document.fonts?.ready.then(() => redraw.current());
    return () => ro.disconnect();
  }, [len]);
  // follow the playhead
  useEffect(() => {
    const c = cv.current;
    if (!c || !playing) return;
    const v = view.current;
    const w = c.clientWidth;
    const px = (pos - v.x) * v.pps;
    if (px > w * 0.92 || px < 0) v.x = clamp(pos - (w * 0.1) / v.pps, 0, Math.max(0, len - w / v.pps));
  }, [pos, playing]);

  const zoom = (f: number, cx?: number) => {
    const c = cv.current!;
    const v = view.current;
    const w = c.clientWidth;
    const min = w / Math.max(len, 0.5);
    const at = v.x + (cx ?? w / 2) / v.pps;
    v.pps = clamp(v.pps * f, min, 600);
    v.x = clamp(at - (cx ?? w / 2) / v.pps, 0, Math.max(0, len - w / v.pps));
    draw();
  };
  const fit = () => {
    view.current = { pps: cv.current!.clientWidth / Math.max(len, 0.5), x: 0 };
    draw();
  };

  // pointer: tap places the playhead, drag pans, two fingers zoom, the selection grips resize
  const ptr = useRef<{ pts: Map<number, { x: number; y: number }>; mode: 'idle' | 'pan' | 'a' | 'b' | 'pinch' | 'sel'; moved: boolean; x0: number; vx: number; dist: number; anchor: number; hold: ReturnType<typeof setTimeout> | null }>({ pts: new Map(), mode: 'idle', moved: false, x0: 0, vx: 0, dist: 0, anchor: 0, hold: null });
  const local = (e: PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: PointerEvent) => {
    const p = ptr.current;
    const pt = local(e);
    cv.current!.setPointerCapture(e.pointerId);
    p.pts.set(e.pointerId, pt);
    const v = view.current;
    if (p.pts.size === 2) {
      const [a, b] = [...p.pts.values()];
      p.mode = 'pinch';
      p.dist = Math.abs(a.x - b.x) || 1;
      return;
    }
    p.moved = false;
    p.x0 = pt.x;
    p.vx = v.x;
    const s = selRef.current;
    const near = (sec: number) => Math.abs((sec - v.x) * v.pps - pt.x) < 22;
    p.mode = s && near(s.a) ? 'a' : s && near(s.b) ? 'b' : 'pan';
    if (p.hold) clearTimeout(p.hold);
    if (p.mode === 'pan')
      p.hold = setTimeout(() => {
        // press and hold starts a selection, like selecting text
        if (p.moved || p.pts.size !== 1) return;
        p.mode = 'sel';
        p.anchor = clamp(v.x + pt.x / v.pps, 0, len);
        const next = { a: p.anchor, b: Math.min(len, p.anchor + 0.05) };
        selRef.current = next;
        setSel(next);
      }, 380);
  };
  const move = (e: PointerEvent) => {
    const p = ptr.current;
    if (!p.pts.has(e.pointerId)) return;
    const pt = local(e);
    p.pts.set(e.pointerId, pt);
    const v = view.current;
    const w = cv.current!.clientWidth;
    if (p.mode === 'sel') {
      const sec = clamp(v.x + pt.x / v.pps, 0, len);
      const next = { a: Math.min(p.anchor, sec), b: Math.max(p.anchor, sec, Math.min(p.anchor, sec) + 0.05) };
      selRef.current = next;
      setSel(next);
      return;
    }
    if (p.mode === 'pinch' && p.pts.size >= 2) {
      const [a, b] = [...p.pts.values()];
      const dist = Math.abs(a.x - b.x) || 1;
      zoom(dist / p.dist, (a.x + b.x) / 2);
      p.dist = dist;
      return;
    }
    if (Math.abs(pt.x - p.x0) > 6) p.moved = true;
    if (!p.moved) return;
    if (p.mode === 'pan') {
      v.x = clamp(p.vx - (pt.x - p.x0) / v.pps, 0, Math.max(0, len - w / v.pps));
      draw();
    } else if (p.mode === 'a' || p.mode === 'b') {
      const s = selRef.current!;
      const sec = clamp(v.x + pt.x / v.pps, 0, len);
      const next = p.mode === 'a' ? { a: Math.min(sec, s.b - 0.05), b: s.b } : { a: s.a, b: Math.max(sec, s.a + 0.05) };
      selRef.current = next;
      setSel(next);
    }
  };
  const up = (e: PointerEvent) => {
    const p = ptr.current;
    const pt = p.pts.get(e.pointerId);
    p.pts.delete(e.pointerId);
    if (p.hold) clearTimeout(p.hold);
    if (p.mode === 'pan' && !p.moved && pt) player.seek(clamp(view.current.x + pt.x / view.current.pps, 0, len));
    if (p.pts.size === 0) p.mode = 'idle';
    bump((n) => n + 1);
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const v = view.current;
    const w = cv.current!.clientWidth;
    if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY / 240), local(e as unknown as PointerEvent).x);
    else {
      v.x = clamp(v.x + (e.deltaX || e.deltaY) / v.pps, 0, Math.max(0, len - w / v.pps));
      draw();
    }
  };
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    c.addEventListener('wheel', wheel, { passive: false });
    return () => c.removeEventListener('wheel', wheel);
  }, [len]);

  const toggle = () => (player.playing.peek() ? player.pause() : player.play(player.pos.peek() >= len - 0.05 ? 0 : player.pos.peek()));
  // the playhead is always the edge that was asked for. the other edge stays only where it still makes a range
  const setIn = () =>
    setSel((s) => {
      const a = clamp(player.pos.peek(), 0, Math.max(0, len - 0.05));
      return { a, b: s && s.b >= a + 0.05 ? s.b : Math.min(len, Math.max(a + 0.05, a + 2)) };
    });
  const setOut = () =>
    setSel((s) => {
      const b = clamp(player.pos.peek(), Math.min(len, 0.05), len);
      return { a: s && s.a <= b - 0.05 ? s.a : Math.max(0, Math.min(b - 0.05, b - 2)), b };
    });
  const cut = () => {
    const s = selRef.current;
    if (!s) return;
    edit((e) => e.cuts.push({ id: uid(), from: s.a, to: s.b, on: true }));
    setSel(null);
    player.seek(s.a);
  };
  const here = ep.cuts.find((c) => c.on && pos >= c.from && pos < c.to);
  const restore = (id: string) => edit((e) => (e.cuts = e.cuts.filter((c) => c.id !== id)));
  const nudgeSel = (k: 'a' | 'b', d: number) => setSel((s) => (s ? (k === 'a' ? { a: clamp(s.a + d, 0, s.b - 0.05), b: s.b } : { a: s.a, b: clamp(s.b + d, s.a + 0.05, len) }) : s));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea,select') || sheet) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.code === 'Space') (e.preventDefault(), toggle());
      else if (mod && e.key.toLowerCase() === 'z') (e.preventDefault(), e.shiftKey ? step(redo.current, undo.current) : step(undo.current, redo.current));
      else if (e.key === 'i' || e.key === 'I') setIn();
      else if (e.key === 'o' || e.key === 'O') setOut();
      else if (e.key === 'x' || e.key === 'X' || e.key === 'Backspace' || e.key === 'Delete') cut();
      else if (e.key === 'Escape') setSel(null);
      else if (e.key === 'ArrowLeft') player.seek(clamp(player.pos.peek() - (e.shiftKey ? 0.1 : 1), 0, len));
      else if (e.key === 'ArrowRight') player.seek(clamp(player.pos.peek() + (e.shiftKey ? 0.1 : 1), 0, len));
      else if (e.key === '+' || e.key === '=') zoom(1.5);
      else if (e.key === '-') zoom(1 / 1.5);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  if (!rows.length)
    return (
      <div class="gate pad-x">
        <p class="title measure">{t.edit.empty}</p>
        <button class="key solid big" onClick={() => go(`/e/${ep.id}/record`)}>
          {t.edit.toRecord}
        </button>
      </div>
    );
  const out = keptLength(segs);
  const trackRow = typeof sheet === 'object' && sheet ? rows.find((r) => r.voice.id === sheet.track) : null;
  const hasVideo = ep.takes.some((k) => k.videos.length);
  // a voice recorded on another device may not be here in full yet. what is missing cannot be seen or heard
  const arriving = ep.takes.some((k) => k.tracks.some((tr) => !tr.complete));

  return (
    <div class={`editor${arriving ? ' noted' : ''}`}>
      {arriving && !ep.session ? (
        <div class="notice earlier" role="status">
          <span>{t.edit.arrivingOver}</span>
          <span class="row">
            <button class="key quiet" onClick={async () => (await ask(t.edit.discardAsk, t.edit.discardArriving)) && settleArriving(false)}>
              {t.edit.discardArriving}
            </button>
            <button class="key solid" onClick={() => settleArriving(true)}>
              {t.edit.keepArrived}
            </button>
          </span>
        </div>
      ) : arriving ? (
        <p class="notice" role="status">
          {t.edit.arriving}
        </p>
      ) : null}
      <div class="timeline" ref={wrap} style={{ gridTemplateRows: `${RULER}px repeat(${rows.length}, minmax(0, 1fr))` }}>
        <canvas ref={cv} class="wave" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onContextMenu={(e) => e.preventDefault()} role="img" aria-label={`${t.stages.montar}. ${t.edit.length(tc(out, out >= 3600), tc(len, len >= 3600))}`} />
        <div class="zoombar">
          <span class="zoom">
            <button class="key" onClick={() => zoom(1 / 1.6)} aria-label={t.edit.zoomOut}>
              −
            </button>
            <button class="key" onClick={fit}>
              {t.edit.fit}
            </button>
            <button class="key" onClick={() => zoom(1.6)} aria-label={t.edit.zoomIn}>
              +
            </button>
          </span>
        </div>
        {rows.map((r) => (
          <div class="lanehead" key={r.voice.id}>
            <button class="head" onClick={() => setSheet({ track: r.voice.id })} aria-label={`${t.edit.track} ${r.voice.name || t.common.voice(r.index + 1)}`}>
              <VoiceLine voice={r.voice} index={r.index} size="sm" second={r.voice.joint ? r.voice.name2 || t.common.voice(2) : undefined} />
              <span class="legend data">
                {r.mix.mute ? t.edit.mute : `${r.mix.gain > 0 ? '+' : r.mix.gain < 0 ? '−' : ''}${Math.abs(r.mix.gain)} dB`}
                {r.pieces.some((p) => !p.complete) ? ` · ${t.edit.receiving}` : ''}
              </span>
            </button>
          </div>
        ))}
      </div>

      <div class="dock edit">
        <div class="dock-time">
          <div class="time data">{tcMs(pos)}</div>
          <span class="dock-state legend data">
            {sel ? t.edit.selection(tcMs(sel.b - sel.a)) : `${t.edit.length(tc(out, out >= 3600), tc(len, len >= 3600))}${hasVideo ? ` · ${t.edit.videoNote}` : ''}`}
          </span>
        </div>
        <div class="dock-rec">
          <button class={`playbtn${playing ? ' on' : ''}`} onClick={toggle} aria-pressed={playing} aria-label={playing ? t.edit.pause : t.edit.play} title={playing ? t.edit.pause : t.edit.play}>
            <span aria-hidden="true" />
          </button>
        </div>
        <div class={`acts${sel ? ' sel' : ''}`}>
          {sel ? (
            <>
              <button class="key solid" onClick={cut}>
                {t.edit.cut}
              </button>
              <span class="nudge-set">
                <span class="legend">{t.edit.in}</span>
                <span class="nudges">
                  <button class="key" onClick={() => nudgeSel('a', -0.1)} aria-label={`${t.edit.in} −0.1`}>
                    −
                  </button>
                  <button class="key" onClick={() => nudgeSel('a', 0.1)} aria-label={`${t.edit.in} +0.1`}>
                    +
                  </button>
                </span>
              </span>
              <span class="nudge-set">
                <span class="legend">{t.edit.out}</span>
                <span class="nudges">
                  <button class="key" onClick={() => nudgeSel('b', -0.1)} aria-label={`${t.edit.out} −0.1`}>
                    −
                  </button>
                  <button class="key" onClick={() => nudgeSel('b', 0.1)} aria-label={`${t.edit.out} +0.1`}>
                    +
                  </button>
                </span>
              </span>
              <button class="key quiet clear" onClick={() => setSel(null)}>
                {t.edit.clearSel}
              </button>
            </>
          ) : (
            <>
              <button class="key" onClick={setIn}>
                {t.edit.in}
              </button>
              <button class="key" onClick={setOut}>
                {t.edit.out}
              </button>
              {here ? (
                <button class="key solid" onClick={() => restore(here.id)}>
                  {t.edit.restore}
                </button>
              ) : null}
              <span class="legend keys">{t.edit.keys}</span>
            </>
          )}
        </div>
        <div class="tools">
          <button class="key quiet" onClick={() => step(undo.current, redo.current)} disabled={!undo.current.length}>
            {t.common.undo}
          </button>
          <button class="key quiet" onClick={() => step(redo.current, undo.current)} disabled={!redo.current.length}>
            {t.common.redo}
          </button>
          <button class="key" onClick={async () => (!arriving || (await ask(t.edit.arrivingAsk, t.edit.pauses))) && setSheet('pauses')}>
            {t.edit.pauses}
          </button>
          <button class="key" onClick={() => setSheet('changes')}>
            {t.edit.changes}
            <span class="n">{ep.cuts.filter((c) => c.on).length}</span>
          </button>
          <button class="key" onClick={() => setSheet('marks')}>
            {t.edit.marks}
            <span class="n">{allMarkers(ep).length}</span>
          </button>
        </div>
      </div>

      {sheet === 'pauses' ? <PausesSheet ep={ep} rows={rows} peaks={peaks} len={len} onApply={(cuts) => (edit((e) => (e.cuts = [...e.cuts.filter((c) => !c.auto), ...cuts])), setSheet('changes'))} onClose={() => setSheet(null)} /> : null}
      {sheet === 'changes' ? <ChangesSheet ep={ep} len={len} onToggle={(id) => edit((e) => e.cuts.forEach((c) => c.id === id && (c.on = !c.on)))} onClear={() => edit((e) => (e.cuts = []))} onClose={() => (player.pause(), player.setPlan(rows, segs), setSheet(null))} /> : null}
      {sheet === 'marks' ? (
        <MarksSheet
          ep={ep}
          onGo={(at) => (player.seek(clamp(at, 0, len)), setSheet(null))}
          onRemove={(takeId, id) =>
            edit((e) => {
              const tk = e.takes.find((k) => k.id === takeId);
              if (tk) tk.markers = tk.markers.filter((m) => m.id !== id);
            })
          }
          onClose={() => setSheet(null)}
        />
      ) : null}
      {trackRow ? (
        <TrackSheet
          row={trackRow}
          onChange={(m, key) => edit((e) => (e.mix[trackRow.voice.id] = { ...(e.mix[trackRow.voice.id] ?? defaultMix()), ...m }), key ? `${key}:${trackRow.voice.id}` : '')}
          onCommit={endDrag}
          onClose={() => (endDrag(), setSheet(null))}
        />
      ) : null}
    </div>
  );
}

function TrackSheet({ row, onChange, onCommit, onClose }: { row: Row; onChange: (m: Partial<TrackMix>, drag?: string) => void; onCommit: () => void; onClose: () => void }) {
  const t = T.value;
  const m = row.mix;
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-label={t.edit.track} onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet">
        <VoiceLine voice={row.voice} index={row.index} size="sm" second={row.voice.joint ? row.voice.name2 : undefined} />
        <label class="field">
          <span class="legend">
            {t.edit.gain} <span class="data">{m.gain > 0 ? '+' : m.gain < 0 ? '−' : ''}{Math.abs(m.gain)} dB</span>
          </span>
          <input type="range" min="-12" max="12" step="1" value={m.gain} onInput={(e) => onChange({ gain: Number((e.target as HTMLInputElement).value) }, 'gain')} onChange={onCommit} />
        </label>
        <button class="toggle" role="switch" aria-checked={m.mute} onClick={() => onChange({ mute: !m.mute })}>
          <span class="sw" />
          <span class="txt">
            <span>{t.edit.mute}</span>
          </span>
        </button>
        <div class="field">
          <span class="legend">
            {t.edit.nudge} <span class="data">{m.nudge > 0 ? '+' : m.nudge < 0 ? '−' : ''}{Math.abs(m.nudge)} ms</span>
          </span>
          <div class="row shifts">
            {[-50, -10, 10, 50].map((d) => (
              <button key={d} class="key" onClick={() => onChange({ nudge: clamp(m.nudge + d, -2000, 2000) })}>
                {d > 0 ? '+' : '−'}
                {Math.abs(d)} ms
              </button>
            ))}
          </div>
          <small class="muted">{t.edit.nudgeHint}</small>
        </div>
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

function PausesSheet({ ep, rows, peaks, len, onApply, onClose }: { ep: Episode; rows: Row[]; peaks: Record<string, Peaks>; len: number; onApply: (cuts: Cut[]) => void; onClose: () => void }) {
  const t = T.value;
  const [min, setMin] = useState(2);
  const [leave, setLeave] = useState(1);
  // what the sliders go back to when the natural setting is switched off
  const [own, setOwn] = useState({ min: 1, leave: 0.5 });
  const natural = min === 2 && leave === 1;
  const flip = () => {
    if (natural) return void (setMin(own.min), setLeave(own.leave));
    setOwn({ min, leave });
    setMin(2);
    setLeave(1);
  };
  const found = useMemo(() => {
    const data = rows.filter((r) => !r.mix.mute && peaks[r.voice.id]).map((r) => peaks[r.voice.id].rms);
    if (!data.length) return [];
    const manual = ep.cuts.filter((c) => !c.auto && c.on);
    return pauses(
      data,
      data.map(() => 0),
      len,
      Math.max(min, leave + 0.2),
    )
      .map((p) => ({ from: p.from + leave / 2, to: p.to - leave / 2 }))
      .filter((p) => p.to - p.from > 0.15 && !manual.some((c) => p.from < c.to && p.to > c.from));
  }, [min, leave, peaks, rows]);
  const saved = found.reduce((a, p) => a + p.to - p.from, 0);
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="pa-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet">
        <div>
          <h2 id="pa-h" class="title">
            {t.edit.pauses}
          </h2>
          <p class="muted measure" style={{ marginTop: '8px' }}>
            {t.edit.pausesLead}
          </p>
        </div>
        <label class="field">
          <span class="legend">
            {t.edit.longer} <span class="data">{t.edit.step(min.toFixed(1))}</span>
          </span>
          <input type="range" min="0.6" max="5" step="0.1" value={min} onInput={(e) => setMin(Number((e.target as HTMLInputElement).value))} />
        </label>
        <label class="field">
          <span class="legend">
            {t.edit.leave} <span class="data">{t.edit.step(leave.toFixed(1))}</span>
          </span>
          <input type="range" min="0.3" max="2" step="0.1" value={leave} onInput={(e) => setLeave(Number((e.target as HTMLInputElement).value))} />
        </label>
        <button class="toggle" role="switch" aria-checked={natural} onClick={flip}>
          <span class="sw" />
          <span class="txt">
            <span>{t.edit.natural}</span>
            <small>{t.edit.naturalHint}</small>
          </span>
        </button>
        <p class="data" aria-live="polite">
          {t.edit.found(found.length, tc(saved, false))}
        </p>
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          <button class="key quiet" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button class="key solid big" disabled={!found.length} onClick={() => onApply(found.map((p) => ({ id: uid(), from: p.from, to: p.to, auto: true, on: true })))}>
            {t.edit.apply}
          </button>
        </div>
      </div>
    </div>
  );
}

function MarksSheet({ ep, onGo, onRemove, onClose }: { ep: Episode; onGo: (at: number) => void; onRemove: (takeId: string, id: string) => void; onClose: () => void }) {
  const t = T.value;
  const list = allMarkers(ep);
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="mk-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet wide">
        <div>
          <h2 id="mk-h" class="title">
            {t.edit.marks}
          </h2>
          <p class="muted" style={{ marginTop: '8px' }}>
            {list.length ? t.edit.marksLead : t.markers.none}
          </p>
        </div>
        {list.length ? (
          <ul class="changes">
            {list.map((m) => (
              <li key={m.id}>
                <span class="data">{tcMs(m.at)}</span>
                <span class="legend">{t.markers[m.kind]}</span>
                <button class="key" onClick={() => onGo(m.at)}>
                  {t.edit.goTo}
                </button>
                <button class="key quiet" onClick={() => onRemove(m.take.id, m.id)} aria-label={`${t.common.remove} ${t.markers[m.kind]} ${tcMs(m.at)}`}>
                  {t.common.remove}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

function ChangesSheet({ ep, len, onToggle, onClear, onClose }: { ep: Episode; len: number; onToggle: (id: string) => void; onClear: () => void; onClose: () => void }) {
  const t = T.value;
  const cuts = [...ep.cuts].sort((a, b) => a.from - b.from);
  const hear = (c: Cut, applied: boolean) => {
    const list = ep.cuts.map((x) => (x.id === c.id ? { ...x, on: applied } : x));
    player.play(Math.max(0, c.from - 2.5), { until: Math.min(len, c.to + 2.5), segs: kept(len, list) });
  };
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="ch-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet wide">
        <div>
          <h2 id="ch-h" class="title">
            {t.edit.changes}
          </h2>
          <p class="muted" style={{ marginTop: '8px' }}>
            {cuts.length ? t.edit.changesLead : t.edit.noChanges}
          </p>
        </div>
        {cuts.length ? (
          <ul class="changes">
            {cuts.map((c) => (
              <li key={c.id} class={c.on ? '' : 'off'}>
                <span class="data">{tcMs(c.from)}</span>
                <span class="legend">
                  {c.auto ? t.edit.auto : t.edit.manual} · <span class="data">{t.edit.step((c.to - c.from).toFixed(1))}</span>
                </span>
                <button class="key" onClick={() => hear(c, false)}>
                  {t.edit.before}
                </button>
                <button class="key" onClick={() => hear(c, true)}>
                  {t.edit.after}
                </button>
                <button class="key" aria-pressed={!c.on} onClick={() => onToggle(c.id)}>
                  {t.edit.restore}
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <button class="key quiet" onClick={onClear} disabled={!cuts.length}>
            {t.edit.all}
          </button>
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

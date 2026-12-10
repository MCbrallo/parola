import { useEffect, useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { Peer, Room } from './net';
import { voiceColor } from '../lib/colors';
import { meterScale } from '../ui/VoiceLine';

/** the mini window is open */
export const popped = signal(false);
/** the one picture that goes into the mini window. it plays all through the call, out of sight */
let feed: HTMLVideoElement | null = null;
/** the window opened by itself when the app was left. it closes by itself on the way back. one opened by hand stays */
let byItself = false;
/** how the last try to open the window went, written on the video itself so it can be read from outside */
const log = (s: string) => {
  if (feed) feed.dataset.mini = `${feed.dataset.mini ? feed.dataset.mini + ' | ' : ''}${s}`.slice(-400);
};

type Way = 'pip' | 'webkit' | '';
/** how this browser floats a video: the standard way, Safari's own, or not at all */
export function popWay(): Way {
  if (typeof document === 'undefined' || typeof HTMLVideoElement === 'undefined') return '';
  if ((document as any).pictureInPictureEnabled && 'requestPictureInPicture' in HTMLVideoElement.prototype) return 'pip';
  if ('webkitSupportsPresentationMode' in HTMLVideoElement.prototype) return 'webkit';
  return '';
}
export const canPop = () => popWay() !== '';
const inPip = (v: any) => document.pictureInPictureElement === v || v.webkitPresentationMode === 'picture-in-picture';

/** nothing is awaited before the request, so a tap or the browser's own signal is still good when it is made */
async function enter(auto: boolean): Promise<boolean> {
  const v = feed as any;
  if (!v) return false;
  if (inPip(v)) return true;
  try {
    if (popWay() === 'pip') await v.requestPictureInPicture();
    else if (v.webkitSupportsPresentationMode?.('picture-in-picture')) v.webkitSetPresentationMode('picture-in-picture');
    else return false;
    byItself = auto;
    log(auto ? 'auto in' : 'in');
    return true;
  } catch (e) {
    log(`${auto ? 'auto ' : ''}refused ${(e as DOMException).name}`);
    return false;
  }
}
async function leave() {
  const v = feed as any;
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (v?.webkitPresentationMode === 'picture-in-picture') v.webkitSetPresentationMode('inline');
  } catch {}
}
/** the button. opens the mini window, or closes it. the answer says what to tell the person */
export async function popOut(): Promise<'in' | 'out' | 'none' | 'fail'> {
  if (!canPop() || !feed) return 'none';
  if (inPip(feed)) {
    await leave();
    return 'out';
  }
  return (await enter(false)) ? 'in' : 'fail';
}

const W = 640;
const H = 360;
/** a clock that keeps its pace when the page is hidden, where the page's own timers are slowed down */
function ticker(fn: () => void) {
  let ms = 0;
  let id: ReturnType<typeof setInterval> | null = null;
  let w: Worker | null = null;
  try {
    w = new Worker(URL.createObjectURL(new Blob(['let t=0;onmessage=(e)=>{clearInterval(t);if(e.data)t=setInterval(()=>postMessage(0),e.data)}'], { type: 'text/javascript' })));
    w.onmessage = fn;
    w.onerror = () => {
      // no workers from here. the page's own timer does it
      w = null;
      if (ms) id = setInterval(fn, ms);
    };
  } catch {
    w = null;
  }
  return {
    pace(next: number) {
      if (next === ms) return;
      ms = next;
      if (w) return w.postMessage(ms);
      if (id) clearInterval(id);
      id = ms ? setInterval(fn, ms) : null;
    },
    stop() {
      w?.terminate();
      if (id) clearInterval(id);
    },
  };
}

/**
 * the mini window, for the whole call. one video that is always playing, fed by the other person's camera when there is
 * exactly one, and otherwise by a drawing of the call: every person in a grid, a face or a name with its level.
 * it opens from the button, and by itself when the app is left, where the browser lets a page do that
 */
export function MiniFeed({ room, index, alone }: { room: Room; index?: (p: Peer) => number; alone: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const peers = room.peers.value.filter((p) => p.open);
  const seen = peers.filter((p) => p.cam && !!p.stream?.getVideoTracks().length);
  // one person with a camera: their picture goes in as it comes, so nothing has to be drawn while the page is hidden
  const direct = peers.length === 1 && seen.length === 1 ? seen[0].stream!.getVideoTracks()[0] : null;
  const live = useRef({ peers, index, alone });
  live.current = { peers, index, alone };
  const drawn = useRef<MediaStream | null>(null);
  const tick = useRef<ReturnType<typeof ticker> | null>(null);

  // the drawing: made once, kept for the whole call
  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const g = canvas.getContext('2d')!;
    const faces = new Map<string, { el: HTMLVideoElement; track: string }>();
    let ink = '#131313';
    let paper = '#ecebe7';
    let font = 'sans-serif';
    let styled = 0;
    const style = () => {
      const now = performance.now();
      if (now - styled < 2000 && styled) return;
      styled = now;
      const css = getComputedStyle(document.documentElement);
      ink = css.getPropertyValue('--tinta').trim() || ink;
      paper = css.getPropertyValue('--papel').trim() || paper;
      font = getComputedStyle(document.body).fontFamily || font;
    };
    const face = (p: Peer) => {
      const t = p.cam ? p.stream?.getVideoTracks()[0] : undefined;
      const have = faces.get(p.id);
      if (!t) {
        if (have) {
          have.el.srcObject = null;
          faces.delete(p.id);
        }
        return null;
      }
      if (have && have.track === t.id) return have.el;
      const el = have?.el ?? document.createElement('video');
      el.muted = true;
      el.playsInline = true;
      el.srcObject = new MediaStream([t]);
      el.play().catch(() => {});
      faces.set(p.id, { el, track: t.id });
      return el;
    };
    const fit = (text: string, max: number) => {
      if (g.measureText(text).width <= max) return text;
      let s = text;
      while (s.length > 1 && g.measureText(s + '…').width > max) s = s.slice(0, -1);
      return s + '…';
    };
    const draw = () => {
      style();
      const { peers, index, alone } = live.current;
      for (const id of [...faces.keys()]) if (!peers.some((p) => p.id === id)) face({ id, cam: false } as Peer);
      g.globalAlpha = 1;
      g.fillStyle = paper;
      g.fillRect(0, 0, W, H);
      g.textBaseline = 'middle';
      if (!peers.length) {
        g.fillStyle = ink;
        g.textAlign = 'center';
        g.font = `600 30px ${font}`;
        g.fillText(fit(alone, W - 60), W / 2, H / 2);
        return;
      }
      const cols = Math.ceil(Math.sqrt(peers.length));
      const rows = Math.ceil(peers.length / cols);
      const cw = W / cols;
      const ch = H / rows;
      const now = performance.now();
      peers.forEach((p, i) => {
        const x = (i % cols) * cw;
        const y = Math.floor(i / cols) * ch;
        const colour = voiceColor(index ? index(p) : i + 1);
        const level = now - p.level.at < 900 ? meterScale(p.level.peak) : 0;
        const el = face(p);
        const name = p.name || '?';
        const big = Math.max(18, Math.min(44, ch / 5));
        g.save();
        g.beginPath();
        g.rect(x, y, cw, ch);
        g.clip();
        if (el && el.videoWidth) {
          // the face fills its cell. what does not fit is cut at the sides, never squeezed
          const s = Math.max(cw / el.videoWidth, ch / el.videoHeight);
          const dw = el.videoWidth * s;
          const dh = el.videoHeight * s;
          g.drawImage(el, x + (cw - dw) / 2, y + (ch - dh) / 2, dw, dh);
          g.font = `600 ${Math.round(big * 0.55)}px ${font}`;
          g.textAlign = 'left';
          const label = fit(name, cw - 36);
          const tw = g.measureText(label).width;
          g.fillStyle = paper;
          g.globalAlpha = 0.85;
          g.fillRect(x + 10, y + ch - 14 - big * 0.9, tw + 16, big * 0.9);
          g.globalAlpha = 1;
          g.fillStyle = ink;
          g.fillText(label, x + 18, y + ch - 14 - big * 0.45);
        } else {
          g.fillStyle = ink;
          g.textAlign = 'center';
          g.font = `650 ${Math.round(big)}px ${font}`;
          g.fillText(fit(name, cw - 40), x + cw / 2, y + ch / 2 - big * 0.5);
        }
        // the level of the voice, along the bottom of the cell in the colour of that voice
        const bw = cw - 36;
        g.globalAlpha = 0.18;
        g.fillStyle = ink;
        g.fillRect(x + 18, y + ch - 10, bw, 4);
        g.globalAlpha = 1;
        g.fillStyle = colour;
        g.fillRect(x + 18, y + ch - 10, bw * level, 4);
        g.restore();
        if (cols > 1 || rows > 1) {
          g.strokeStyle = ink;
          g.globalAlpha = 0.18;
          g.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
          g.globalAlpha = 1;
        }
      });
    };
    draw();
    // a browser that cannot turn a drawing into video still has the window whenever the other person has a camera
    try {
      drawn.current = canvas.captureStream(15);
    } catch {
      drawn.current = null;
    }
    const tk = ticker(draw);
    tick.current = tk;
    return () => {
      tk.stop();
      tick.current = null;
      drawn.current?.getTracks().forEach((t) => t.stop());
      drawn.current = null;
      for (const f of faces.values()) f.el.srcObject = null;
    };
  }, []);

  // what the video shows. changing it does not close a window that is open
  const directId = direct?.id;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.srcObject = direct ? new MediaStream([direct]) : drawn.current;
    el.play().catch(() => {});
  }, [directId]);
  // the drawing moves smoothly while someone is looking at it, and otherwise only often enough to be current when the window opens
  const open = popped.value;
  useEffect(() => {
    tick.current?.pace(direct ? 0 : open ? 80 : 1000);
  }, [directId, open]);

  useEffect(() => {
    const el = ref.current!;
    feed = el;
    const sync = () => {
      popped.value = inPip(el);
      if (!popped.value) byItself = false;
    };
    for (const ev of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) el.addEventListener(ev, sync);
    // Chrome on a computer tells a page that holds the microphone or the camera when its tab is left. the window may open then without a tap
    let handled = false;
    try {
      (navigator as any).mediaSession?.setActionHandler('enterpictureinpicture', () => {
        log('asked by browser');
        enter(true);
      });
      handled = !!(navigator as any).mediaSession;
    } catch {}
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        // most browsers refuse this without a tap. it costs nothing to ask
        if (!inPip(el)) enter(true);
      } else {
        // Chrome closes the window it opened by itself, and asking it to at the same moment leaves the page believing
        // the window is still there. so it gets a moment first. a browser that left it open is asked then
        if (back) clearTimeout(back);
        back = setTimeout(() => {
          if (document.visibilityState === 'visible' && inPip(el) && byItself) leave();
        }, 900);
      }
    };
    let back: ReturnType<typeof setTimeout> | null = null;
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (back) clearTimeout(back);
      for (const ev of ['enterpictureinpicture', 'leavepictureinpicture', 'webkitpresentationmodechanged']) el.removeEventListener(ev, sync);
      if (handled)
        try {
          (navigator as any).mediaSession.setActionHandler('enterpictureinpicture', null);
        } catch {}
      if (inPip(el)) leave();
      if (feed === el) feed = null;
      popped.value = false;
      byItself = false;
    };
  }, []);
  // out of sight, never out of the page: a video that is not laid out cannot go into a floating window on every browser
  return (
    <video
      ref={ref}
      class="minifeed"
      autoplay
      muted
      playsInline
      aria-hidden="true"
      tabIndex={-1}
      {...{ autopictureinpicture: true }}
      style={{ position: 'fixed', left: 0, bottom: 0, width: '2px', height: '2px', opacity: 0, pointerEvents: 'none' }}
    />
  );
}

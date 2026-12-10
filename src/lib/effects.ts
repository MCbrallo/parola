// Background blur. A small model finds the person in each frame, on this device, and the rest is blurred.
// The blurred picture is a camera track of its own, so the call and the recording both get it.
// Nothing leaves the device. The model is fetched from this site the first time it is used.
export type FxMode = 'off' | 'blur' | 'strong';

let seg: any = null;
let loading: Promise<any> | null = null;
/** the result of the frame being worked on goes to the pipe that asked for it */
let deliver: ((r: any) => void) | null = null;

function script(src: string) {
  return new Promise<void>((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`) && (window as any).SelfieSegmentation) return res();
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => res();
    s.onerror = () => rej(new Error('load'));
    document.head.appendChild(s);
  });
}
async function model() {
  if (seg) return seg;
  if (loading) return loading;
  loading = (async () => {
    await script('/mp/selfie_segmentation.js');
    const S = (window as any).SelfieSegmentation;
    if (!S) throw new Error('load');
    const m = new S({ locateFile: (f: string) => `/mp/${f}` });
    // the landscape model is the lighter one, made for video calls
    m.setOptions({ modelSelection: 1, selfieMode: false });
    m.onResults((r: any) => deliver?.(r));
    await m.initialize();
    seg = m;
    return m;
  })();
  try {
    return await loading;
  } catch (e) {
    loading = null;
    throw e;
  }
}
/** loads the model ahead, when the person is about to choose a blur */
export const warmFx = () => model().catch(() => {});

/** the browser blurs on a canvas by itself. older Safari does not, and gets a scaled blur instead */
const canFilter = (() => {
  try {
    const c = document.createElement('canvas').getContext('2d')!;
    c.filter = 'blur(2px)';
    return c.filter === 'blur(2px)';
  } catch {
    return false;
  }
})();

export interface FxPipe {
  raw: MediaStreamTrack;
  track: MediaStreamTrack;
  mode: FxMode;
  setMode: (m: FxMode) => void;
  stop: () => void;
}

/** a camera track with the background blurred. throws when this device cannot run the model */
export async function blurred(raw: MediaStreamTrack, mode: FxMode): Promise<FxPipe> {
  const m = await model();
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([raw]);
  await video.play().catch(() => {});
  if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
  const set = raw.getSettings();
  const w = video.videoWidth || set.width || 1280;
  const h = video.videoHeight || set.height || 720;
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d')!;
  // the person, cut out by the mask
  const cut = document.createElement('canvas');
  cut.width = w;
  cut.height = h;
  const cctx = cut.getContext('2d')!;
  // the background, drawn small. small is cheap to blur and blurs again when it is scaled up
  const back = document.createElement('canvas');
  const bctx = back.getContext('2d')!;
  let level = mode;
  const size = () => {
    const k = level === 'strong' ? 10 : 5;
    back.width = Math.max(16, Math.round(w / k));
    back.height = Math.max(9, Math.round(h / k));
  };
  size();
  ctx.drawImage(video, 0, 0, w, h);
  const fps = Math.min(30, set.frameRate || 30);
  const track = (out as any).captureStream(fps).getVideoTracks()[0] as MediaStreamTrack;
  track.contentHint = 'motion';
  let live = true;
  let busy = false;

  const paint = (r: any) => {
    busy = false;
    if (!live) return;
    const img = r.image;
    // background
    bctx.filter = canFilter ? `blur(${level === 'strong' ? 6 : 3}px)` : 'none';
    bctx.drawImage(img, 0, 0, back.width, back.height);
    ctx.globalCompositeOperation = 'copy';
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(back, 0, 0, w, h);
    // person over it, with the soft edge the mask gives
    cctx.globalCompositeOperation = 'copy';
    cctx.filter = canFilter ? 'blur(2px)' : 'none';
    cctx.drawImage(r.segmentationMask, 0, 0, w, h);
    cctx.filter = 'none';
    cctx.globalCompositeOperation = 'source-in';
    cctx.drawImage(img, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(cut, 0, 0);
  };
  const frame = async () => {
    if (!live) return;
    if (!busy && video.readyState >= 2 && raw.readyState === 'live') {
      busy = true;
      deliver = paint;
      try {
        await m.send({ image: video });
      } catch {
        busy = false;
        // the model stopped. the plain camera keeps the picture going
        ctx.globalCompositeOperation = 'copy';
        ctx.drawImage(video, 0, 0, w, h);
      }
    }
    next();
  };
  // a video frame callback follows the camera. without one, the screen refresh does
  const next = () => {
    if (!live) return;
    if ('requestVideoFrameCallback' in video) (video as any).requestVideoFrameCallback(frame);
    else requestAnimationFrame(frame);
  };
  next();
  return {
    raw,
    track,
    get mode() {
      return level;
    },
    setMode(x: FxMode) {
      level = x;
      size();
    },
    stop() {
      live = false;
      if (deliver === paint) deliver = null;
      track.stop();
      video.pause();
      video.srcObject = null;
    },
  } as FxPipe;
}

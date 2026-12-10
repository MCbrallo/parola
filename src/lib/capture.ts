import { effect, signal } from '@preact/signals';
import { prefs } from './prefs';
import { blurred, type FxMode, type FxPipe } from './effects';

export type VideoQuality = 720 | 1080 | 2160;
export interface OpenOpts {
  deviceId?: string;
  cameraId?: string;
  raw: boolean; // no echo cancelling, no noise suppression, no automatic gain
  video: false | VideoQuality;
}
export interface Levels {
  peak: [number, number];
  hold: [number, number];
  clip: [number, number];
  clipAt: [number, number];
  chans: number;
  at: number;
}
const DIMS: Record<VideoQuality, [number, number]> = { 720: [1280, 720], 1080: [1920, 1080], 2160: [3840, 2160] };
const videoWants = (q: VideoQuality): MediaTrackConstraints => ({ width: { ideal: DIMS[q][0] }, height: { ideal: DIMS[q][1] }, frameRate: { ideal: 30 }, aspectRatio: { ideal: 16 / 9 } });

/** software devices that often deliver nothing. a real microphone or camera goes first */
const VIRTUAL = /virtual|\bobs\b|vb-audio|cable (in|out)put|voicemeeter|stereo mix|mezcla est|blackhole|loopback|\bndi\b|droidcam|iriun|epoccam|manycam|snap camera|splitcam|camo\b/i;
type Kind = 'audioinput' | 'videoinput';
async function ranked(kind: Kind): Promise<MediaDeviceInfo[]> {
  let all: MediaDeviceInfo[] = [];
  try {
    all = await navigator.mediaDevices.enumerateDevices();
  } catch {}
  const mine = all.filter((d) => d.kind === kind && d.deviceId && d.deviceId !== 'default' && d.deviceId !== 'communications');
  return [...mine.filter((d) => !VIRTUAL.test(d.label)), ...mine.filter((d) => VIRTUAL.test(d.label))];
}
const refused = (e: unknown) => ['NotAllowedError', 'SecurityError'].includes((e as DOMException)?.name);
/** one track of one kind. the wanted device first, then whatever the system offers, then every other device in turn */
async function firstWorking(kind: Kind, base: MediaTrackConstraints, wanted?: string, skip: string[] = []): Promise<MediaStreamTrack> {
  const key = kind === 'audioinput' ? 'audio' : 'video';
  const tries: (string | undefined)[] = [];
  if (wanted && !skip.includes(wanted)) tries.push(wanted);
  if (!skip.length) tries.push(undefined);
  let last: unknown = new DOMException('no device', 'NotFoundError');
  const seen = new Set<string>(skip);
  const attempt = async (id: string | undefined) => {
    const c: MediaTrackConstraints = { ...base };
    if (id) c.deviceId = { exact: id };
    else if (kind === 'videoinput' && !('facingMode' in c)) c.facingMode = 'user';
    const got = await navigator.mediaDevices.getUserMedia({ [key]: c });
    return got.getTracks()[0];
  };
  for (const id of tries) {
    try {
      const t = await attempt(id);
      if (!seen.has(t.getSettings().deviceId ?? '')) return t;
      t.stop();
    } catch (e) {
      if (refused(e)) throw e;
      last = e;
    }
    if (id) seen.add(id);
  }
  for (const d of await ranked(kind)) {
    if (seen.has(d.deviceId)) continue;
    seen.add(d.deviceId);
    try {
      return await attempt(d.deviceId);
    } catch (e) {
      if (refused(e)) throw e;
      last = e;
    }
  }
  throw last;
}

class Mic {
  ctx: AudioContext | null = null;
  stream: MediaStream | null = null;
  private node: AudioWorkletNode | null = null;
  private src: MediaStreamAudioSourceNode | null = null;
  /** read by the meters on every frame, never causes a render */
  levels: Levels = { peak: [0, 0], hold: [0, 0], clip: [0, 0], clipAt: [0, 0], chans: 1, at: 0 };
  onPcm: ((ch: Float32Array[], frames: number) => void) | null = null;
  onEnd: ((frames: number) => void) | null = null;
  onLevels: ((l: Levels) => void) | null = null;
  state = signal<'closed' | 'opening' | 'open' | 'blocked' | 'error'>('closed');
  error = signal<string>('');
  label = signal<string>('');
  devices = signal<MediaDeviceInfo[]>([]);
  interrupted = signal(false);
  muted = signal(false);
  /** a camera is open */
  cam = signal(false);
  /** goes up every time the tracks change, so a call can pick up the new ones */
  epoch = signal(0);
  opts: OpenOpts | null = null;
  /** devices found to work when the first choice did not. kept for the rest of the visit */
  private autoAudio: string | undefined;
  private autoVideo: string | undefined;
  private dog: ReturnType<typeof setInterval> | null = null;

  get sampleRate() {
    return this.ctx?.sampleRate ?? 48000;
  }
  /** the camera itself. everything that opens, swaps or heals the camera works on this one */
  get rawVideo() {
    return this.stream?.getVideoTracks()[0] ?? null;
  }
  /** what the call and the recording get: the camera, or the camera with its background blurred */
  get videoTrack() {
    const raw = this.rawVideo;
    return raw && this.pipe && this.pipe.raw === raw ? this.pipe.track : raw;
  }
  /** the stream to show this person's own picture. the same as the call sends */
  get view(): MediaStream | null {
    const s = this.stream;
    if (!s) return null;
    const v = this.videoTrack;
    if (!v || v === this.rawVideo) return s;
    if (this.viewCache?.track !== v) this.viewCache = { track: v, s: new MediaStream([v, ...s.getAudioTracks()]) };
    return this.viewCache.s;
  }
  private viewCache: { track: MediaStreamTrack; s: MediaStream } | null = null;
  /** the background behind the person, as chosen */
  fx = signal<FxMode>(prefs.value.fx ?? 'off');
  /** how that is going on this device */
  fxState = signal<'off' | 'loading' | 'on' | 'failed'>('off');
  private pipe: FxPipe | null = null;
  private fxGen = 0;
  setFx(mode: FxMode) {
    this.fx.value = mode;
    return this.refx();
  }
  /** puts the blur on the camera there is now, or takes it off. a camera that changes gets a new one */
  async refx() {
    const g = ++this.fxGen;
    const raw = this.rawVideo;
    const want = this.fx.value !== 'off' && !!raw && !this.screen.value && raw.readyState === 'live';
    if (this.pipe && (!want || this.pipe.raw !== raw)) {
      const p = this.pipe;
      this.pipe = null;
      p.stop();
      this.epoch.value++;
    }
    if (!want) return void (this.fxState.value = 'off');
    if (this.pipe) {
      this.pipe.setMode(this.fx.value);
      return void (this.fxState.value = 'on');
    }
    this.fxState.value = 'loading';
    try {
      const p = await blurred(raw!, this.fx.value);
      if (g !== this.fxGen || this.rawVideo !== raw) return p.stop();
      this.pipe = p;
      this.fxState.value = 'on';
      this.epoch.value++;
    } catch {
      if (g === this.fxGen) this.fxState.value = 'failed';
    }
  }
  get audioTrack() {
    return this.stream?.getAudioTracks()[0] ?? null;
  }

  /** goes up whenever the microphone is told to close. an opening that started before it lets go of what it got */
  private gen = 0;
  private opening: Promise<void> | null = null;
  private next: OpenOpts | null = null;
  /** asked again while it is still opening, the newest wish waits and is applied right after */
  open(opts: OpenOpts): Promise<void> {
    // never pull the microphone from under a running take
    if (this.onPcm && !this.sampling) return Promise.resolve();
    if (this.opening) {
      this.next = opts;
      return this.opening;
    }
    this.opening = (async () => {
      let o: OpenOpts | null = opts;
      let last = '';
      while (o) {
        this.next = null;
        const key = JSON.stringify(o);
        if (key !== last || this.state.value !== 'open') await this.openOnce(o);
        last = key;
        o = this.next;
      }
    })().finally(() => (this.opening = null));
    return this.opening;
  }
  private async openOnce(opts: OpenOpts) {
    this.shut();
    const g = this.gen;
    this.opts = opts;
    this.state.value = 'opening';
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    /** closed while this was waiting: stop what was opened, touch nothing else */
    const stale = () => {
      if (g === this.gen) return false;
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx !== this.ctx) ctx.close().catch(() => {});
      return true;
    };
    try {
      const audio: MediaTrackConstraints = {
        echoCancellation: !opts.raw,
        noiseSuppression: !opts.raw,
        autoGainControl: !opts.raw,
        channelCount: { ideal: 2 },
      };
      const audioId = opts.deviceId ?? this.autoAudio;
      const cameraId = opts.cameraId ?? this.autoVideo;
      const video: MediaTrackConstraints | false = opts.video ? videoWants(opts.video) : false;
      try {
        const a: MediaTrackConstraints = { ...audio };
        if (audioId) a.deviceId = { exact: audioId };
        let v: MediaTrackConstraints | false = false;
        if (video) {
          v = { ...video };
          if (cameraId) v.deviceId = { exact: cameraId };
          else v.facingMode = opts.video === 2160 ? 'environment' : 'user';
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: a, video: v });
      } catch (e) {
        if (refused(e) || g !== this.gen) throw e;
        // something did not open. take them one at a time and keep whatever works
        stream = new MediaStream([await firstWorking('audioinput', audio, audioId)]);
        if (video && g === this.gen) {
          try {
            stream.addTrack(await firstWorking('videoinput', video, cameraId));
          } catch (ve) {
            if (refused(ve)) throw ve;
            this.camError.value = (ve as DOMException).name || 'NotReadableError';
          }
        }
      }
      if (stale()) return;
      // left to choose by itself, a real device beats a software one
      if (!opts.deviceId && !this.autoAudio) await this.preferReal(stream, 'audioinput', audio);
      if (stale()) return;
      if (video && !opts.cameraId && !this.autoVideo) await this.preferReal(stream, 'videoinput', video);
      if (stale()) return;
      const Ctx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
      ctx = new Ctx({ latencyHint: 'interactive' });
      await ctx.audioWorklet.addModule('/capture-worklet.js');
      if (stale()) return;
      if (ctx.state !== 'running') await ctx.resume().catch(() => {});
      if (stale()) return;
      const live = ctx;
      this.stream = stream;
      this.ctx = live;
      this.src = live.createMediaStreamSource(stream);
      this.node = new AudioWorkletNode(live, 'capture', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      });
      const mute = live.createGain();
      mute.gain.value = 0;
      this.src.connect(this.node);
      this.node.connect(mute).connect(live.destination);
      this.node.port.onmessage = (e) => this.onMessage(e.data);
      live.onstatechange = () => {
        if (this.ctx === live) this.interrupted.value = live.state !== 'running' && this.state.value === 'open';
      };
      const at = stream.getAudioTracks()[0];
      this.label.value = at?.label ?? '';
      const mine = () => this.stream === stream;
      at?.addEventListener('ended', () => mine() && (this.interrupted.value = true));
      at?.addEventListener('mute', () => mine() && (this.interrupted.value = true));
      at?.addEventListener('unmute', () => mine() && (this.interrupted.value = live.state !== 'running'));
      if (at) at.enabled = !this.muted.value;
      this.cam.value = stream.getVideoTracks().length > 0;
      this.state.value = 'open';
      this.interrupted.value = live.state !== 'running';
      this.epoch.value++;
      this.refreshDevices();
      this.watch();
    } catch (e) {
      if (stale()) return;
      const err = e as DOMException;
      stream?.getTracks().forEach((t) => t.stop());
      if (ctx && ctx !== this.ctx) ctx.close().catch(() => {});
      this.shut();
      this.state.value = err.name === 'NotAllowedError' || err.name === 'SecurityError' ? 'blocked' : 'error';
      this.error.value = `${err.name}: ${err.message}`;
    }
  }
  private async preferReal(stream: MediaStream, kind: Kind, base: MediaTrackConstraints) {
    const cur = kind === 'audioinput' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
    if (!cur || !VIRTUAL.test(cur.label)) return;
    for (const d of await ranked(kind)) {
      if (VIRTUAL.test(d.label)) break;
      try {
        const got = await navigator.mediaDevices.getUserMedia({ [kind === 'audioinput' ? 'audio' : 'video']: { ...base, deviceId: { exact: d.deviceId } } });
        cur.stop();
        stream.removeTrack(cur);
        stream.addTrack(got.getTracks()[0]);
        if (kind === 'audioinput') this.autoAudio = d.deviceId;
        else this.autoVideo = d.deviceId;
        return;
      } catch {}
    }
  }
  /** the first seconds tell whether the chosen devices give anything. if not, the next ones are tried, once */
  private watch() {
    if (this.dog) clearInterval(this.dog);
    const s = this.stream;
    const from = performance.now();
    let heard = false;
    let triedAudio = false;
    let triedVideo = false;
    this.dog = setInterval(async () => {
      if (this.stream !== s || !s || !this.opts) return void clearInterval(this.dog!);
      const age = performance.now() - from;
      if (Math.max(this.levels.peak[0], this.levels.peak[1]) > 0) heard = true;
      const at = this.audioTrack;
      const vt = this.rawVideo;
      const busy = !!this.onPcm || this.sampling;
      // a microphone that the system holds back, or one that hands over pure digital silence
      const deaf = !!at && !this.muted.value && (at.muted || at.readyState === 'ended' || (this.opts.raw && !heard));
      if (age > 3000 && deaf && !triedAudio && !busy) {
        triedAudio = true;
        try {
          const t = await firstWorking('audioinput', {}, undefined, [at!.getSettings().deviceId ?? '', 'x']);
          const id = t.getSettings().deviceId;
          t.stop();
          // a take may have started while the other devices were being tried. it keeps the microphone it has
          if (id && this.stream === s && this.opts && !this.onPcm && !this.sampling) {
            this.autoAudio = id;
            await this.open({ ...this.opts, deviceId: undefined });
          }
        } catch {}
        return;
      }
      if (age > 3000 && vt && (vt.muted || vt.readyState === 'ended') && !triedVideo && !busy) {
        triedVideo = true;
        try {
          const q = (this.opts.video || 720) as VideoQuality;
          const t = await firstWorking('videoinput', videoWants(q), undefined, [vt.getSettings().deviceId ?? '', 'x']);
          // the same here: a camera that is being recorded is not swapped
          if (this.stream !== s || this.onPcm || this.sampling) return void t.stop();
          this.autoVideo = t.getSettings().deviceId;
          vt.stop();
          s.removeTrack(vt);
          s.addTrack(t);
          this.epoch.value++;
        } catch {}
      }
      if (age > 15000) clearInterval(this.dog!);
    }, 500);
  }
  private onMessage(m: any) {
    if (m.t === 'lv') {
      const l = this.levels;
      const now = performance.now();
      for (let c = 0; c < 2; c++) {
        l.peak[c] = m.peak[c];
        l.hold[c] = Math.max(m.peak[c], l.hold[c] * 0.93);
        if (m.clip[c] > 0) {
          l.clip[c] += m.clip[c];
          l.clipAt[c] = now;
        }
      }
      l.chans = m.chans;
      l.at = now;
      this.onLevels?.(l);
    }
    // samples of a run that was ended, still on their way, never land in the one that follows
    else if (m.run !== undefined && m.run !== this.run) return;
    else if (m.t === 'pcm') this.onPcm?.(m.ch, m.frames);
    else if (m.t === 'end') this.onEnd?.(m.frames);
  }
  async resume() {
    if (this.ctx && this.ctx.state !== 'running') await this.ctx.resume().catch(() => {});
    this.interrupted.value = !!this.ctx && this.ctx.state !== 'running';
  }
  /** counts the times the worklet was told to hand over samples */
  private run = 0;
  setRecording(rec: boolean) {
    if (rec) this.run++;
    this.node?.port.postMessage({ rec, run: this.run });
  }
  sampling = false;
  private sampleStop: (() => void) | null = null;
  private sampleDone: Promise<unknown> | null = null;
  /** end the measuring that is under way. whoever asked for it hears that it was cut short */
  sampleAbort() {
    this.sampleStop?.();
  }
  /** resolves when the measuring that is under way is over, however it ends */
  sampleEnd(): Promise<void> {
    return (this.sampleDone ?? Promise.resolve()).then(
      () => {},
      () => {},
    );
  }
  /** a few seconds of raw audio for measuring. never while a take is running */
  sample(seconds: number, onProgress?: (p: number) => void): Promise<Float32Array[]> {
    if (this.sampling || this.onPcm) return Promise.reject(new Error('busy'));
    this.sampling = true;
    const want = Math.round(seconds * this.sampleRate);
    const parts: Float32Array[][] = [[], []];
    let got = 0;
    const done = new Promise<Float32Array[]>((res, rej) => {
      const stop = () => {
        clearTimeout(guard);
        this.sampleStop = null;
        this.setRecording(false);
        this.onPcm = null;
        this.sampling = false;
      };
      // the microphone closed under it, or a take needs it: whoever waits hears so at once
      this.sampleStop = () => {
        stop();
        rej(new Error('closed'));
      };
      const finish = () => {
        stop();
        const join = (list: Float32Array[]) => {
          const out = new Float32Array(list.reduce((a, b) => a + b.length, 0));
          let o = 0;
          for (const b of list) {
            out.set(b, o);
            o += b.length;
          }
          return out;
        };
        res([join(parts[0]), join(parts[1])]);
      };
      const guard = setTimeout(finish, seconds * 1000 + 2500);
      this.onPcm = (ch) => {
        parts[0].push(ch[0]);
        parts[1].push(ch[1] ?? new Float32Array(ch[0].length));
        got += ch[0].length;
        onProgress?.(Math.min(1, got / want));
        if (got >= want) {
          clearTimeout(guard);
          finish();
        }
      };
      this.setRecording(true);
    });
    this.sampleDone = done;
    return done;
  }
  /** a muted microphone records silence and sends silence */
  setMuted(m: boolean) {
    this.muted.value = m;
    const t = this.audioTrack;
    if (t) t.enabled = !m;
  }
  private camWork: Promise<void> = Promise.resolve();
  /** the camera comes and goes without touching the microphone. one change at a time, so the last one asked is the one that stays */
  setCamera(on: boolean, quality: VideoQuality = 720, cameraId?: string): Promise<void> {
    const run = this.camWork.then(() => this.setCameraNow(on, quality, cameraId));
    this.camWork = run.catch(() => {});
    return run;
  }
  private async setCameraNow(on: boolean, quality: VideoQuality, cameraId?: string) {
    const s = this.stream;
    if (!s || !this.opts) return;
    const cur = this.rawVideo;
    if (!on) {
      if (cur) {
        cur.stop();
        s.removeTrack(cur);
      }
      this.opts.video = false;
      this.cam.value = false;
      this.epoch.value++;
      return;
    }
    if (cur) return;
    try {
      const vt = await firstWorking('videoinput', videoWants(quality), cameraId ?? this.autoVideo);
      if (this.stream !== s) {
        vt.stop();
        return;
      }
      s.addTrack(vt);
      this.opts.video = quality;
      this.cam.value = true;
      this.camError.value = '';
      this.epoch.value++;
      this.refreshDevices();
    } catch (e) {
      this.camError.value = (e as DOMException).name;
    }
  }
  /** the same camera, sharper or lighter. the picture does not go away while it changes */
  async setQuality(quality: VideoQuality) {
    const vt = this.rawVideo;
    if (!vt || !this.opts || this.opts.video === quality) return;
    await vt.applyConstraints(videoWants(quality)).catch(() => {});
    this.opts.video = quality;
    this.epoch.value++;
  }
  camError = signal('');
  /** the screen is going out instead of the camera */
  screen = signal(false);
  private hadCam = false;
  private lastQuality: VideoQuality = 1080;
  async shareScreen(on: boolean) {
    const s = this.stream;
    if (!s || !this.opts) return;
    const cur = this.rawVideo;
    if (on) {
      let t: MediaStreamTrack;
      try {
        t = (await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15 } }, audio: false })).getVideoTracks()[0];
      } catch {
        return;
      }
      this.hadCam = !!cur && !this.screen.value;
      if (this.opts.video) this.lastQuality = this.opts.video;
      if (cur) {
        cur.stop();
        s.removeTrack(cur);
      }
      t.contentHint = 'detail';
      s.addTrack(t);
      t.addEventListener('ended', () => this.screen.value && this.shareScreen(false));
      this.cam.value = true;
      this.screen.value = true;
      this.epoch.value++;
    } else if (this.screen.value) {
      this.screen.value = false;
      if (cur) {
        cur.stop();
        s.removeTrack(cur);
      }
      this.cam.value = false;
      this.opts.video = false;
      this.epoch.value++;
      if (this.hadCam) await this.setCamera(true, this.lastQuality, this.opts.cameraId);
    }
  }
  /** back from the background with a dead track: open the same things again */
  async heal() {
    await this.resume();
    if (this.state.value !== 'open' || !this.opts || this.onPcm || this.sampling) return;
    const dead = (t: MediaStreamTrack | null) => !!t && t.readyState === 'ended';
    if (dead(this.audioTrack)) await this.open({ ...this.opts });
    else if (dead(this.rawVideo)) {
      const q = (this.opts.video || 720) as VideoQuality;
      await this.setCamera(false);
      await this.setCamera(true, q, this.opts.cameraId);
    }
  }
  resetClips() {
    this.levels.clip = [0, 0];
  }
  async refreshDevices() {
    try {
      this.devices.value = await navigator.mediaDevices.enumerateDevices();
    } catch {}
  }
  close() {
    // whatever is still opening finds out and stops what it opened
    this.gen++;
    this.next = null;
    this.shut();
  }
  private shut() {
    this.pipe?.stop();
    this.pipe = null;
    this.fxGen++;
    this.fxState.value = 'off';
    this.sampleStop?.();
    if (this.dog) clearInterval(this.dog);
    this.node?.port.close();
    try {
      this.src?.disconnect();
      this.node?.disconnect();
    } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.stream = null;
    this.node = null;
    this.src = null;
    this.state.value = 'closed';
    this.cam.value = false;
    this.screen.value = false;
    this.interrupted.value = false;
    this.levels = { peak: [0, 0], hold: [0, 0], clip: [0, 0], clipAt: [0, 0], chans: 1, at: 0 };
  }
}
export const mic = new Mic();
// whenever the camera itself changes, the blur follows it
let lastRaw: MediaStreamTrack | null = null;
effect(() => {
  mic.epoch.value;
  mic.screen.value;
  const raw = mic.rawVideo;
  if (raw === lastRaw) return;
  lastRaw = raw;
  mic.refx();
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => mic.refreshDevices());

export const toDb = (v: number) => (v <= 0.00001 ? -100 : 20 * Math.log10(v));

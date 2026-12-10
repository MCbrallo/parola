import { signal } from '@preact/signals';
import { mic } from './capture';
import { failed, savedBytes, store } from './storage';
import type { TrackFile, VideoFile } from './types';

export interface Job {
  takeId: string;
  base: string;
  startedAt: number;
  tracks: TrackFile[];
  videos: VideoFile[];
  duration: number;
}
export const recState = signal<'idle' | 'recording' | 'saving'>('idle');
export const elapsed = signal(0);
let job: Job | null = null;
let media: MediaRecorder | null = null;
/** video chunks are written one after another, so none lands out of order or after the file is closed */
let videoTail: Promise<void> = Promise.resolve();
let frames = 0;

export const VIDEO_TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
export function videoType(): string {
  if (typeof MediaRecorder === 'undefined') return '';
  return VIDEO_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
}
// the screen stays on while anyone needs it: a take that is running, a track that is still being sent
type Sentinel = { release(): Promise<void>; addEventListener?(t: 'release', fn: () => void): void };
const holds = new Set<string>();
let lock: Sentinel | null = null;
let lockWork: Promise<void> = Promise.resolve();
function syncLock() {
  lockWork = lockWork.then(async () => {
    try {
      if (holds.size && !lock && document.visibilityState === 'visible') {
        const l: Sentinel | undefined = await (navigator as any).wakeLock?.request('screen');
        if (!l) return;
        lock = l;
        // the system takes it back when the app is hidden
        l.addEventListener?.('release', () => {
          if (lock === l) lock = null;
        });
      }
      if (!holds.size && lock) {
        const l = lock;
        lock = null;
        await l.release();
      }
    } catch {}
  });
}
export function awake(key: string, on: boolean) {
  if (on === holds.has(key)) return;
  if (on) holds.add(key);
  else holds.delete(key);
  syncLock();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') syncLock();
});

export function currentJob() {
  return job;
}
const videoBits = (height: number) => (height >= 2000 ? 35_000_000 : height >= 1000 ? 10_000_000 : 6_000_000);
/** minutes of recording that fit in the room that is left. null when the browser will not say how much that is */
export function minutesLeft(free: number | null, voices: number, video: boolean): number | null {
  if (free === null) return null;
  // sound, its levels, and the camera file when there is one
  let rate = voices * mic.sampleRate * 2.02;
  const vt = video && videoType() ? mic.videoTrack : null;
  if (vt) rate += (videoBits(vt.getSettings().height ?? 720) + 192_000) / 8;
  return free / rate / 60;
}
export async function startCapture(o: { base: string; takeId: string; voices: { id: string; channel: number }[]; video: boolean }): Promise<Job> {
  if (recState.value !== 'idle') throw new Error('busy');
  if (mic.state.value !== 'open') throw new Error('mic closed');
  await mic.resume();
  // a measurement that is still listening gives way. left alone, its end would switch this take's samples off
  mic.sampleAbort();
  const sr = mic.sampleRate;
  const tracks: TrackFile[] = o.voices.map((v) => ({
    voiceId: v.id,
    file: `${o.base}/${v.id}.pcm`,
    peaks: `${o.base}/${v.id}.pk`,
    sampleRate: sr,
    samples: 0,
    offset: 0,
    complete: false,
  }));
  const videos: VideoFile[] = [];
  frames = 0;
  elapsed.value = 0;
  mic.resetClips();
  mic.onPcm = (ch, f) => {
    frames = f;
    const used = new Set<Float32Array>();
    o.voices.forEach((v, i) => {
      let data = ch[v.channel] ?? ch[0];
      // a buffer is handed over to the worker, so a channel shared by two tracks is copied
      if (used.has(data)) data = data.slice();
      else used.add(data);
      store.pcm(tracks[i].file, tracks[i].peaks, sr, data);
    });
    const s = Math.floor((f / sr) * 10) / 10;
    if (s !== elapsed.value) elapsed.value = s;
  };
  const vt = mic.videoTrack;
  const type = videoType();
  if (o.video && vt && type) {
    const ext = type.startsWith('video/mp4') ? 'mp4' : 'webm';
    const set = vt.getSettings();
    const vf: VideoFile = { voiceId: o.voices[0].id, file: `${o.base}/${o.voices[0].id}.${ext}`, mime: type.split(';')[0], bytes: 0, offset: 0, complete: false, width: set.width, height: set.height };
    videos.push(vf);
    const tracksIn = [vt, ...(mic.audioTrack ? [mic.audioTrack] : [])];
    const h = set.height ?? 720;
    try {
      // a key frame every two seconds, so the file on disk is never far behind the camera
      const opts = { mimeType: type, videoBitsPerSecond: videoBits(h), audioBitsPerSecond: 192_000, videoKeyFrameIntervalDuration: 2000 };
      media = new MediaRecorder(new MediaStream(tracksIn), opts as MediaRecorderOptions);
      videoTail = Promise.resolve();
      let broken = false;
      media.ondataavailable = (e) => {
        const blob = e.data;
        if (!blob.size) return;
        videoTail = videoTail.then(async () => {
          // after one lost piece the rest would leave a hole in the file
          if (broken) return;
          try {
            const buf = await blob.arrayBuffer();
            const n = buf.byteLength;
            await store.append(vf.file, buf);
            vf.bytes += n;
          } catch (err) {
            broken = true;
            failed(err, (err as { full?: boolean }).full || undefined);
          }
        });
      };
      media.start(1000);
    } catch (err) {
      // no camera file can be made. better to say so now than to find out after the take
      media = null;
      mic.onPcm = null;
      throw err;
    }
  }
  job = { takeId: o.takeId, base: o.base, startedAt: Date.now(), tracks, videos, duration: 0 };
  mic.setRecording(true);
  recState.value = 'recording';
  awake('rec', true);
  return job;
}

export async function stopCapture(): Promise<Job> {
  if (!job || recState.value !== 'recording') throw new Error('not recording');
  recState.value = 'saving';
  const j = job;
  // whatever goes wrong on the way, the studio must not stay stuck on saving
  try {
    const ended = new Promise<void>((res) => {
      const t = setTimeout(res, 1500);
      mic.onEnd = (f) => {
        frames = f;
        clearTimeout(t);
        res();
      };
    });
    mic.setRecording(false);
    await ended;
    if (media && media.state !== 'inactive') {
      const m = media;
      await new Promise<void>((res) => {
        const t = setTimeout(res, 4000);
        m.onstop = () => (clearTimeout(t), res());
        try {
          m.stop();
        } catch {
          res();
        }
      });
    }
    // the last piece is handed over before the stop event. wait until it is on disk
    await videoTail;
    media = null;
    mic.onPcm = null;
    mic.onEnd = null;
    const size = (file: string) => store.size(file).catch(() => savedBytes.value[file] ?? 0);
    await store.close([...j.tracks.flatMap((t) => [t.file, t.peaks]), ...j.videos.map((v) => v.file)]).catch((err) => failed(err));
    for (const t of j.tracks) {
      t.samples = Math.floor((await size(t.file)) / 2);
      t.complete = true;
    }
    for (const v of j.videos) {
      v.bytes = await size(v.file);
      v.complete = true;
    }
    j.duration = Math.max(0, ...j.tracks.map((t) => t.samples / t.sampleRate));
    elapsed.value = j.duration;
    return j;
  } finally {
    media = null;
    mic.onPcm = null;
    mic.onEnd = null;
    awake('rec', false);
    job = null;
    recState.value = 'idle';
  }
}

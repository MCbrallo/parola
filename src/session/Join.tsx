import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { T, lang } from '../i18n';
import { mic } from '../lib/capture';
import { prefs, setPrefs } from '../lib/prefs';
import { awake, elapsed, recState, startCapture, stopCapture, videoType, currentJob, minutesLeft } from '../lib/recorder';
import { checkSpace, freeSpace, onSaved, store, storeError } from '../lib/storage';
import { bytes, tc } from '../lib/format';
import { give, named, pcmAsWav } from '../lib/deliver';
import { slug } from '../lib/wav';
import type { Card, MarkerKind, Stroke, Voice } from '../lib/types';
import type { VideoQuality } from '../lib/capture';
import { meterScale, type Meter } from '../ui/VoiceLine';
import { Tally } from '../ui/Tally';
import { CamIcon, ChatIcon, GearIcon, LeaveIcon, MicIcon, PipIcon, SaveIcon, ScreenIcon, ScriptIcon, StarIcon, RetakeIcon, FactIcon, ScissorsIcon } from '../ui/icons';
import { SignSheet } from '../ui/SignSheet';
import { StoreBanner } from '../ui/SaveSheet';
import { DriveSwitch, FxPicker, TakeDone, TakesSheet } from '../ui/TakeOut';
import type { OutFile, OutTake } from '../lib/outfiles';
import { Prompter } from '../ui/Prompter';
import { ask } from '../ui/Ask';
import { PIECE, Room, pack, randomCode, relayUrl, sendState, startLevels, type Link, type Peer } from './net';
import { CallGrid, Chat, RemoteAudio, chat, peerMeter, unread, type TileInfo } from './shared';
import { MiniFeed, canPop, popOut, popped } from './mini';

interface Part {
  file: string;
  sent: number;
  acked: number;
  total: number | null;
  ended: boolean;
  done: boolean;
}
interface Out {
  takeId: string;
  sr: number;
  /** when the take started, on the host's clock */
  at: number;
  pcm: Part;
  video: (Part & { mime: string }) | null;
  /** the host no longer has this take. the files stay here */
  gone?: boolean;
  /** why this take has no video: the camera here was off, or the host was recording audio only */
  noVideo?: 'cam' | 'host';
  /** the guest chose to send this take to the host. nothing is sent without that */
  share?: boolean;
}
const outs = signal<Out[]>([]);
/** how the mini window opens by itself was said once in this visit */
let miniTold = false;
/** the sheet with this device's own recordings is open */
const keepOpen = signal(false);
/** the session the list belongs to. it is kept on this device, so a reload does not lose track of what was recorded */
let outsCode = '';
let saveTimer: ReturnType<typeof setTimeout> | null = null;
const outsKey = (code: string) => `parola.outs.${code}`;
function keepOuts() {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = null;
  if (!outsCode) return;
  try {
    if (outs.value.length) localStorage.setItem(outsKey(outsCode), JSON.stringify(outs.value));
  } catch {}
}
const touch = () => {
  outs.value = [...outs.value];
  if (!saveTimer) saveTimer = setTimeout(keepOuts, 400);
};
addEventListener('pagehide', keepOuts);
/** the takes of an earlier visit to this session. one that was cut short by a reload is measured from its files */
function loadOuts(code: string) {
  if (outsCode === code) return;
  keepOuts();
  outsCode = code;
  let list: Out[] = [];
  try {
    const raw = JSON.parse(localStorage.getItem(outsKey(code)) || '[]');
    if (Array.isArray(raw)) list = raw.filter((o) => o && typeof o.takeId === 'string' && o.pcm?.file);
  } catch {}
  for (const o of list) for (const part of [o.pcm, o.video]) if (part) part.ended = false;
  outs.value = list;
  const open = list.filter((o) => o.takeId !== currentJob()?.takeId && (o.pcm.total === null || (o.video && o.video.total === null)));
  if (!open.length) return;
  (async () => {
    for (const o of open) {
      const size = await store.size(o.pcm.file).catch(() => 0);
      const video = o.video ? await store.size(o.video.file).catch(() => 0) : 0;
      if (o.pcm.total === null) o.pcm.total = size - (size % 2);
      if (o.video && o.video.total === null) o.video.total = video;
    }
    if (outsCode === code) touch();
  })();
}
let clock = 0; // host clock minus this clock, ms
let bestRtt = Infinity;
let waitingPong: (() => void)[] = [];
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
/** the clocks were compared at least once, or nobody answered for three seconds */
const clockKnown = () => (bestRtt < Infinity ? Promise.resolve() : Promise.race([new Promise<void>((res) => waitingPong.push(res)), sleep(3000)]));
let pumping = false;
let pumpAgain = false;
/** goes up whenever the host says where it is, or the link to it goes. a send that was under way stops there */
let pumpGen = 0;
let streamIds = 0;
/** the file being sent right now. it belongs to one link */
let stream: { link: Link; takeId: string; kind: 'pcm' | 'video'; sid: number } | null = null;
/** takes the host has spoken for, and on which link. nothing of a take is sent before that */
const knownOn = new Map<string, Link>();
/** the host's device cannot write right now */
const hostHeld = signal(false);
/** the take this device is getting ready to record, and the ones the host ended before it got going */
let starting = '';
const ended = new Set<string>();
/** takes that started here and were not yet told to the host, because the clocks are still being compared */
const unsaid = new Set<string>();

// an invitation can name its session server
const fromLink = new URLSearchParams(location.search).get('r');
if (fromLink && /^[a-z0-9.-]+(:\d+)?$/i.test(fromLink)) setPrefs({ relay: (/^(localhost|127\.)/.test(fromLink) ? 'http://' : 'https://') + fromLink });

function guestId() {
  let id = localStorage.getItem('parola.guest');
  if (!id) {
    id = 'g' + randomCode(11);
    localStorage.setItem('parola.guest', id);
  }
  return id;
}
const hostPeer = (room: Room) => room.peers.value.find((p) => p.host && p.link?.ready);

/** sends what is already on disk, in order, and never faster than the channel can take */
async function pump(room: Room) {
  if (pumping) {
    pumpAgain = true;
    return;
  }
  pumping = true;
  const g = pumpGen;
  try {
    for (const o of outs.value) {
      if (!o.share) continue;
      for (const kind of ['pcm', 'video'] as const) {
        const part = o[kind];
        if (!part || part.done) continue;
        const h = hostPeer(room);
        if (!h) return;
        const link = h.link!;
        // not before the host said, on this link, how much of the take it has
        if (knownOn.get(o.takeId) !== link || hostHeld.value) return;
        const size = part.total ?? (await store.size(part.file));
        if (g !== pumpGen) return;
        const avail = kind === 'pcm' ? size - (size % 2) : size;
        const begin = () => {
          if (stream && stream.link === link && stream.takeId === o.takeId && stream.kind === kind) return stream;
          stream = { link, takeId: o.takeId, kind, sid: ++streamIds };
          link.file!.send(JSON.stringify({ t: 'begin', takeId: o.takeId, kind, at: part.sent, sid: stream.sid }));
          return stream;
        };
        if (avail > part.sent) {
          const st = begin();
          while (part.sent < avail) {
            const at = part.sent;
            const buf = await store.read(part.file, at, Math.min(256 * 1024, avail - at));
            if (g !== pumpGen) return;
            if (!buf.byteLength) break;
            for (let i = 0; i < buf.byteLength; i += PIECE) {
              await link.drain();
              if (g !== pumpGen) return;
              link.file!.send(pack(st.sid, at + i, buf.slice(i, Math.min(buf.byteLength, i + PIECE))));
            }
            part.sent = at + buf.byteLength;
            touch();
          }
        }
        if (part.total === null) return; // the take is still running
        if (part.sent >= part.total && !part.ended) {
          begin();
          link.file!.send(JSON.stringify({ t: 'end', takeId: o.takeId, kind, total: part.total }));
          part.ended = true;
          stream = null;
        }
      }
    }
  } catch {
    // the link dropped. the host says what it has when it comes back
  } finally {
    pumping = false;
    if (pumpAgain) {
      pumpAgain = false;
      setTimeout(() => pump(room));
    }
  }
}

export function Join({ code }: { code: string }) {
  const t = T.value;
  loadOuts(code);
  const [name, setName] = useState(prefs.value.name);
  const [ink, setInk] = useState<Stroke[]>([]);
  const [signing, setSigning] = useState(false);
  const [sameRoom, setSameRoom] = useState(false);
  const [headphones, setHeadphones] = useState(false);
  const [wantCam, setWantCam] = useState(prefs.value.cam && !!videoType());
  const [room, setRoom] = useState<Room | null>(null);
  const [hostInfo, setHostInfo] = useState<{ name: string; title: string; cards: Card[]; video: boolean; known?: boolean }>({ name: '', title: '', cards: [], video: false });
  const [prompting, setPrompting] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [left, setLeft] = useState(false);
  const [canRec, setCanRec] = useState(false);
  const [kicked, setKicked] = useState(false);
  const [notice, setNotice] = useState('');
  const [setting, setSetting] = useState(false);
  // the take that just ended here. it asks where it goes
  const [justDone, setJustDone] = useState<string | null>(null);
  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), 7000);
  };
  const me = useMemo<Voice>(() => ({ id: 'me', name, ink: ink.length ? ink : undefined, seed: 4242, source: 'local' }), [name, ink]);
  const micState = mic.state.value;
  const camOn = mic.cam.value;
  const status = room?.status.value;
  const recording = recState.value === 'recording';
  const flags = useRef({ sameRoom, name, ink, record: hostInfo.video });
  flags.current = { sameRoom, name, ink, record: hostInfo.video };

  const roomRef = useRef<Room | null>(null);
  roomRef.current = room;
  const entered = useRef(false);
  const tell = () => {
    const r = roomRef.current;
    if (!r) return;
    r.setTracks();
    sendState(r);
  };
  const openMic = (cam = wantCam, raw = sameRoom || headphones) => mic.open({ deviceId: prefs.value.deviceId, cameraId: prefs.value.cameraId, raw, video: cam ? prefs.value.quality : false }).then(tell);
  const toggleMute = () => {
    mic.setMuted(!mic.muted.value);
    tell();
  };
  const toggleCam = async () => {
    const on = !mic.cam.value;
    setWantCam(on);
    setPrefs({ cam: on });
    await mic.setCamera(on, prefs.value.quality, prefs.value.cameraId);
    tell();
  };
  useEffect(
    () => () => {
      roomRef.current?.leave();
      if (recState.value === 'idle') mic.close();
    },
    [],
  );
  // a new microphone or camera, chosen here or found by itself, goes into the call
  const epoch = mic.epoch.value;
  useEffect(tell, [epoch]);
  // back from the background: wake the devices and call back whoever dropped
  useEffect(() => {
    const onVis = async () => {
      if (document.visibilityState !== 'visible') return;
      await mic.heal();
      roomRef.current?.wake();
      tell();
    };
    document.addEventListener('visibilitychange', onVis);
    addEventListener('online', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      removeEventListener('online', onVis);
    };
  }, []);
  // nothing keeps ticking once the session is over
  const over = left || status === 'denied' || status === 'ended' || status === 'removed';
  useEffect(() => {
    if (!room || over) return;
    const stop = startLevels(room);
    const off = onSaved(() => pump(room));
    const timer = setInterval(() => pump(room), 1000);
    return () => {
      stop();
      off();
      clearInterval(timer);
    };
  }, [room, over]);
  // the session ended under a take that is still running here. it is closed with everything it has, and the devices are let go
  const rs = recState.value;
  useEffect(() => {
    if (!over) return;
    if (rs === 'recording') finish.current();
    else if (rs === 'idle' && mic.state.value !== 'closed') mic.close();
  }, [over, rs]);
  // the host's device went away in the middle of a take. after a while this device may end its own part
  const hostUp = !!room && !!hostPeer(room);
  const [alone, setAlone] = useState(false);
  useEffect(() => {
    if (!recording || hostUp || over) return setAlone(false);
    const id = setTimeout(() => setAlone(true), 8000);
    return () => clearTimeout(id);
  }, [recording, hostUp, over]);
  const stopAlone = async () => {
    await finish.current();
    keepOpen.value = true;
  };
  // this device could not write. the take ends here, with everything up to this moment, and the host hears why
  const broke = storeError.value;
  useEffect(() => {
    if (!broke || recState.value !== 'recording') return;
    const r = roomRef.current;
    const takeId = currentJob()?.takeId;
    if (r) hostPeer(r)?.link?.send({ t: 'rec-failed', takeId, why: 'disk' });
    finish.current();
  }, [broke]);
  const meter = useMemo(
    () => (): Meter | null => {
      const l = mic.levels;
      const now = performance.now();
      if (now - l.at > 500) return null;
      return { level: meterScale(l.peak[0]), hold: meterScale(l.hold[0]), clip: now - l.clipAt[0] < 1500 && l.clipAt[0] > 0 };
    },
    [],
  );

  /** close the take that is running and line it up for sending */
  const finish = useRef(async () => {});
  finish.current = async () => {
    const takeId = currentJob()?.takeId;
    if (recState.value !== 'recording' || !takeId) return;
    let job;
    try {
      job = await stopCapture();
    } catch {
      return;
    }
    const r = roomRef.current;
    if (r) hostPeer(r)?.link?.send({ t: 'rec-stopped', takeId });
    const o = outs.value.find((x) => x.takeId === takeId);
    if (o) {
      o.pcm.total = job.tracks[0].samples * 2;
      if (o.video) o.video.total = job.videos[0]?.bytes ?? 0;
      touch();
      keepOuts();
    }
    checkSpace();
    if (r) pump(r);
    setJustDone(takeId);
  };
  // keep says the recording stays here. the host only learns that it exists
  const announce = (r: Room, o: Out, t: 'rec-started' | 'track') => hostPeer(r)?.link?.send({ t, takeId: o.takeId, at: o.at, sr: o.sr, video: o.video ? o.video.mime : null, keep: !o.share });
  /** the guest asked to send these takes to the host after all */
  const sendTakes = (ids: string[]) => {
    const r = roomRef.current;
    if (!r) return;
    for (const o of outs.value) {
      if (!ids.includes(o.takeId) || o.share || o.gone) continue;
      o.share = true;
      announce(r, o, 'track');
    }
    touch();
    keepOuts();
  };
  /** the host started a take. if this device is still busy with the last one it gets a moment, and if it cannot record both sides are told */
  const record = async (r: Room, takeId: string, video?: boolean) => {
    if (currentJob()?.takeId === takeId) {
      // the host asks again after the link came back. this device never stopped
      const o = outs.value.find((x) => x.takeId === takeId);
      if (o && recState.value === 'recording' && !unsaid.has(takeId)) announce(r, o, 'rec-started');
      return;
    }
    if (starting === takeId) return;
    const miss = (why: string) => {
      hostPeer(r)?.link?.send({ t: 'rec-failed', takeId, why });
      flash(T.value.join.missed);
    };
    if (outs.value.some((o) => o.takeId === takeId)) return miss('again');
    starting = takeId;
    const until = Date.now() + 3000;
    while ((recState.value !== 'idle' || mic.state.value === 'opening') && Date.now() < until && starting === takeId && !ended.has(takeId)) await sleep(100);
    if (starting !== takeId) return;
    if (ended.has(takeId)) return void (starting = '');
    if (recState.value !== 'idle' || mic.state.value !== 'open') return void ((starting = ''), miss('busy'));
    storeError.value = null;
    let job;
    // the camera is recorded whenever it is on and the host records video
    const hostVideo = video ?? flags.current.record;
    const withVideo = hostVideo && mic.cam.value;
    try {
      const left = minutesLeft(freeSpace(), 1, withVideo);
      if (left !== null && left < 0.5) throw new Error('full');
      if (left !== null && left < 10) flash(T.value.studio.lowSpace(Math.floor(left)));
      job = await startCapture({ base: `guest/${code}/${takeId}`, takeId, voices: [{ id: 'me', channel: 0 }], video: withVideo });
    } catch (e) {
      return miss((e as Error).message === 'full' ? 'disk' : 'start');
    } finally {
      if (starting === takeId) starting = '';
    }
    const vf = job.videos[0];
    const part = (file: string): Part => ({ file, sent: 0, acked: 0, total: null, ended: false, done: false });
    const o: Out = { takeId, sr: job.tracks[0].sampleRate, at: job.startedAt + clock, pcm: part(job.tracks[0].file), video: vf ? { ...part(vf.file), mime: vf.mime } : null };
    if (!vf) o.noVideo = hostVideo ? 'cam' : 'host';
    unsaid.add(takeId);
    outs.value = [...outs.value, o];
    keepOuts();
    // where this track sits in the take depends on the two clocks. wait until they were compared
    await clockKnown();
    o.at = job.startedAt + clock;
    unsaid.delete(takeId);
    touch();
    announce(r, o, 'rec-started');
    // the host stopped while this device was still getting going
    if (ended.has(takeId)) finish.current();
  };
  const enter = () => {
    setPrefs({ name });
    const r = new Room(code, guestId(), 'guest');
    clock = 0;
    bestRtt = Infinity;
    checkSpace();
    const hello = (p: Peer) => p.link?.send({ t: 'hello', name: flags.current.name, ink: flags.current.ink, sameRoom: flags.current.sameRoom, muted: mic.muted.value, cam: mic.cam.value });
    r.onOpen = (p) => {
      hello(p);
      if (p.host) for (let i = 0; i < 5; i++) setTimeout(() => p.link?.send({ t: 'ping', t0: Date.now() }), i * 250);
    };
    r.onDown = (p) => {
      if (!p.host) return;
      // whatever was being sent on that link is over. the next one starts from what the host says it has
      pumpGen++;
      stream = null;
    };
    /** what the host holds of one take */
    const heard = (h: any, link: Link) => {
      const o = outs.value.find((x) => x.takeId === h.takeId);
      if (!o) return;
      if (h.gone) {
        o.gone = true;
        o.pcm.done = true;
        if (o.video) o.video.done = true;
      } else {
        Object.assign(o.pcm, { sent: h.pcm, acked: h.pcm, ended: false, done: !!h.pcmDone });
        if (o.video) Object.assign(o.video, { sent: h.video, acked: h.video, ended: false, done: !!h.videoDone });
      }
      knownOn.set(o.takeId, link);
    };
    r.onCtl = async (p, m) => {
      if (m.t === 'hello' && p.host) {
        setHostInfo((h) => ({ name: m.name || h.name, title: m.title ?? h.title, cards: m.cards ?? h.cards, video: m.video ?? h.video, known: true }));
        // what the host records is read by a take that starts before the next render
        if (m.video !== undefined) flags.current.record = !!m.video;
        if (m.perm !== undefined) setCanRec(!!m.perm);
        // the host is not recording the take this device is on, after a reload for one. close it and send it
        if (m.rec !== undefined && recState.value === 'recording' && currentJob()?.takeId !== m.rec) finish.current();
      } else if (m.t === 'perm' && p.host) {
        setCanRec(!!m.rec);
        if (m.rec) flash(T.value.call.youCan);
      } else if (m.t === 'req-no' && p.host) flash(m.why === 'away' ? T.value.call.away : T.value.call.noPerm);
      else if (m.t === 'mute-you' && p.host) {
        if (!mic.muted.value) {
          mic.setMuted(true);
          sendState(r);
          flash(T.value.call.mutedByHost);
        }
      } else if (m.t === 'bye' && p.host && recState.value === 'idle') {
        r.close();
        mic.close();
        setKicked(true);
        setLeft(true);
      }
      else if (m.t === 'script') setHostInfo((h) => ({ ...h, title: m.title ?? h.title, cards: m.cards ?? h.cards }));
      else if (m.t === 'pong') {
        const now = Date.now();
        const rtt = now - m.t0;
        if (rtt < bestRtt) {
          bestRtt = rtt;
          clock = m.th - (m.t0 + rtt / 2);
        }
        waitingPong.splice(0).forEach((fn) => fn());
      } else if (m.t === 'chat') {
        chat.value = [...chat.value, { from: m.from || p.name || '?', text: String(m.text).slice(0, 500) }];
        unread.value++;
      } else if (m.t === 'rec-start' && p.host) {
        if (typeof m.video === 'boolean') {
          flags.current.record = m.video;
          setHostInfo((h) => (h.video === m.video ? h : { ...h, video: m.video }));
        }
        record(r, m.takeId, typeof m.video === 'boolean' ? m.video : undefined);
      }
      else if (m.t === 'rec-stop' && p.host) {
        if (recState.value === 'recording' && currentJob()?.takeId === m.takeId) finish.current();
        // not started yet, or still starting. it must not start after the host stopped
        else ended.add(m.takeId);
      } else if ((m.t === 'have' || m.t === 'sync') && p.host && p.link) {
        const link = p.link;
        const list: any[] = m.t === 'sync' ? (Array.isArray(m.have) ? m.have : []) : [m];
        for (const h of list) heard(h, link);
        if (m.t === 'sync') {
          hostHeld.value = list.some((h) => h.hold);
          // takes the host never heard of, because the word was lost with a link. said again
          for (const o of outs.value) if (!o.gone && !list.some((h) => h.takeId === o.takeId) && !unsaid.has(o.takeId)) announce(r, o, o.takeId === currentJob()?.takeId ? 'rec-started' : 'track');
        } else hostHeld.value = !!m.hold;
        pumpGen++;
        stream = null;
        touch();
        pump(r);
      } else if (m.t === 'ack' && p.host) {
        const o = outs.value.find((x) => x.takeId === m.takeId);
        const part = o && (m.kind === 'video' ? o.video : o.pcm);
        if (!part) return;
        part.acked = m.n;
        if (m.done) part.done = true;
        touch();
        if (m.done) pump(r);
      }
    };
    chat.value = [];
    setRoom(r);
    r.connect().then(() => r.knock(flags.current.name, flags.current.ink));
  };
  // knock again once the door is known
  useEffect(() => {
    if (status === 'door') room!.knock(name, ink);
  }, [status]);

  const list = outs.value;
  const sentAll = list.reduce((a, o) => a + (o.share ? o.pcm.acked + (o.video?.acked ?? 0) : 0), 0);
  const totalAll = list.reduce((a, o) => a + (o.share ? (o.pcm.total ?? o.pcm.sent) + (o.video ? o.video.total ?? o.video.sent : 0) : 0), 0);
  const shared = list.filter((o) => o.share && !o.gone);
  const allDone = !recording && shared.every((o) => o.pcm.done && (!o.video || o.video.done));
  const sizeHere = list.reduce((a, o) => a + (o.pcm.total ?? 0) + (o.video?.total ?? 0), 0);
  const others = room?.peers.value ?? [];
  // the screen stays on until the host has every part, not only until the take stops
  const sending = !!room && !left && shared.some((o) => !o.pcm.done || (o.video && !o.video.done));
  useEffect(() => {
    awake('send', sending);
    return () => awake('send', false);
  }, [sending]);
  const leave = async () => {
    if (recording) return;
    if (shared.length && !allDone && !(await ask(t.session.leaveAsk, t.session.leave, t.session.leaveStay))) return;
    room?.leave();
    mic.close();
    setLeft(true);
  };

  const selfTile: TileInfo = {
    id: 'me',
    voice: me,
    index: 0,
    stream: mic.view,
    self: true,
    camera: micState === 'open' && camOn,
    meter: micState === 'open' ? meter : undefined,
    writing: recording,
    recording,
    // once the host has said what it records, the picture itself says whether this camera ends up in a file
    chips: micState === 'open' ? [...(mic.muted.value ? [t.session.muted] : []), ...(hostInfo.known && !over ? [camOn ? (hostInfo.video ? t.vid.on : t.vid.off) : t.vid.audioOnly] : [])] : [],
    legend: micState === 'open' ? mic.label.value || t.studio.thisDevice : undefined,
    onSign: room ? undefined : () => setSigning(true),
  };

  const shell = (inner: preact.ComponentChildren) => (
    <div class="shell">
      <a class="skip" href="#main">
        {t.skip}
      </a>
      <header class="top">
        <div class="brand">
          <span class="wordmark">Parola</span>
          <span class="ep">{hostInfo.title}</span>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {inner}
      </main>
      {signing ? (
        <SignSheet
          voice={me}
          index={0}
          onClose={() => setSigning(false)}
          onSave={(r) => {
            setName(r.name);
            setInk(r.ink);
            setSigning(false);
          }}
        />
      ) : null}
    </div>
  );

  if (!relayUrl()) return shell(<div class="gate pad-x"><p class="title measure">{t.session.noServer}</p></div>);
  if (over)
    return shell(
      <div class="gate pad-x">
        <p class="title measure">{kicked || status === 'removed' ? t.call.removed : left ? t.join.left : status === 'denied' ? t.join.denied : list.length ? t.join.done : t.join.closed}</p>
        {list.length ? <Keep /> : null}
        <KeepSheet list={list} name={name} title={hostInfo.title} />
      </div>,
    );

  // once let in, a gap in the connection to the server does not send anyone back to the door
  if (status === 'open') entered.current = true;
  else if (status !== 'offline') entered.current = false;
  if (!entered.current) {
    const devs = mic.devices.value;
    const inputs = devs.filter((d) => d.kind === 'audioinput' && d.deviceId);
    const cams = devs.filter((d) => d.kind === 'videoinput' && d.deviceId);
    return shell(
      <div class="green">
        <CallGrid tiles={[selfTile]} />
        <div class="form pad-x scroll">
          <div>
            <p class="legend">{t.join.step}</p>
            <h1 class="title" style={{ marginTop: '4px' }}>
              {t.join.title(hostInfo.name)}
            </h1>
            <p class="muted measure" style={{ marginTop: '8px' }}>
              {t.join.lead}
            </p>
          </div>
          <label class="field">
            <span class="legend">{t.join.name}</span>
            <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} maxLength={28} autocomplete="name" disabled={!!room} />
          </label>
          {micState === 'open' && inputs.length > 1 ? (
            <label class="field">
              <span class="legend">{t.join.mic}</span>
              <select
                value={prefs.value.deviceId ?? ''}
                disabled={!!room}
                onChange={(e) => {
                  setPrefs({ deviceId: (e.target as HTMLSelectElement).value || undefined });
                  openMic();
                }}
              >
                <option value="">{t.studio.defaultInput}</option>
                {inputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {micState === 'open' && camOn && cams.length > 1 ? (
            <label class="field">
              <span class="legend">{t.studio.camera}</span>
              <select
                value={prefs.value.cameraId ?? ''}
                disabled={!!room}
                onChange={async (e) => {
                  setPrefs({ cameraId: (e.target as HTMLSelectElement).value || undefined });
                  await mic.setCamera(false);
                  await mic.setCamera(true, prefs.value.quality, prefs.value.cameraId);
                }}
              >
                <option value="">{t.studio.defaultInput}</option>
                {cams.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div>
            {videoType() ? (
              <button class="toggle" role="switch" aria-checked={micState === 'open' ? camOn : wantCam} onClick={() => (micState === 'open' ? toggleCam() : (setWantCam(!wantCam), setPrefs({ cam: !wantCam })))}>
                <span class="sw" />
                <span class="txt">
                  <span>{t.join.camera}</span>
                  <small>{t.join.cameraHint}</small>
                </span>
              </button>
            ) : null}
            <button class="toggle" role="switch" aria-checked={sameRoom} disabled={!!room} onClick={() => (setSameRoom(!sameRoom), micState === 'open' && openMic(camOn, !sameRoom || headphones))}>
              <span class="sw" />
              <span class="txt">
                <span>{t.session.sameRoom}</span>
                <small>{t.session.sameRoomHint}</small>
              </span>
            </button>
            {!sameRoom ? (
              <button class="toggle" role="switch" aria-checked={headphones} disabled={!!room} onClick={() => (setHeadphones(!headphones), micState === 'open' && openMic(camOn, !headphones))}>
                <span class="sw" />
                <span class="txt">
                  <span>{t.studio.headphones}</span>
                  <small>{t.studio.headphonesHint}</small>
                </span>
              </button>
            ) : null}
            <DriveSwitch />
          </div>
          {micState === 'blocked' ? <p class="notice">{t.studio.blocked}</p> : null}
          {micState === 'error' ? (
            <p class="notice">
              {t.studio.micError} <span class="data">{mic.error.value}</span>
            </p>
          ) : null}
          {mic.camError.value ? <p class="notice">{t.session.noCam}</p> : null}
          {list.length && !room ? (
            <div class="notice earlier">
              <span>{allDone ? t.join.earlierDone : t.join.earlier}</span>
              <Keep />
              <KeepSheet list={list} name={name} title={hostInfo.title} />
            </div>
          ) : null}
          <div class="row">
            {micState !== 'open' ? (
              <button class="key solid big" onClick={() => openMic()} disabled={micState === 'opening'}>
                {wantCam ? t.join.prepareBoth : t.join.prepare}
              </button>
            ) : !room ? (
              <>
                <button class="key solid big" onClick={enter} disabled={!name.trim()}>
                  {t.join.knock}
                </button>
                <button class="key big" aria-pressed={mic.muted.value} onClick={toggleMute}>
                  <MicIcon off={mic.muted.value} />
              {mic.muted.value ? t.session.unmute : t.session.mute}
                </button>
              </>
            ) : (
              <p class="waiting" role="status">
                {status === 'offline' ? t.session.offline : t.join.waiting}
              </p>
            )}
          </div>
        </div>
      </div>,
    );
  }

  /** the mini window, by hand. a browser that cannot do it says so instead of doing nothing */
  const mini = async () => {
    const r = await popOut();
    if (r === 'none') flash(T.value.vid.miniNo);
    else if (r === 'fail') flash(T.value.vid.miniFail);
    else if (r === 'in' && !miniTold) {
      miniTold = true;
      flash(T.value.vid.miniAuto);
    }
  };
  const ask2 = (m: unknown) => hostPeer(room!)?.link?.send(m);
  const tiles: TileInfo[] = [
    selfTile,
    ...others.map((p, i) => {
      const chips: string[] = [];
      if (p.host && p.name) chips.push(t.session.host);
      if (!p.open) chips.push(p.online ? t.session.reconnecting : t.session.lost);
      if (p.muted) chips.push(t.session.muted);
      return {
        id: p.id,
        voice: { id: p.id, name: p.name || (p.host ? t.session.host : ''), ink: p.ink, seed: i },
        index: i + 1,
        stream: p.stream,
        camera: p.open && p.cam && !!p.stream?.getVideoTracks().length,
        meter: p.open ? peerMeter(p) : undefined,
        writing: recording,
        recording: recording && p.open,
        chips,
        legend: p.host ? t.session.host : t.studio.remote,
      } as TileInfo;
    }),
  ];
  return shell(
    <div class={`studio${recording ? ' live' : ''}${prefs.value.mirror ? '' : ' no-mirror'}`}>
      <div class="notes">
        <p class="sr" role="status" aria-live="polite">
          {recording ? t.studio.recOn : ''}
        </p>
        {notice ? (
          <button class="banner" onClick={() => setNotice('')}>
            <span>{notice}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
        {mic.interrupted.value ? (
          <button class="banner" onClick={() => mic.resume()}>
            {t.studio.interrupted}
          </button>
        ) : null}
        {alone ? (
          <div class="banner" role="alert">
            <span>{t.join.hostGone}</span>
            <button class="key solid" onClick={stopAlone}>
              {t.join.stopKeep}
            </button>
          </div>
        ) : null}
        {status === 'offline' ? <div class="banner">{t.session.offline}</div> : null}
        {room!.p2pFailed.value ? <div class="banner">{t.session.p2pFail}</div> : null}
        <StoreBanner />
        {hostHeld.value && sending ? <div class="banner">{t.join.hostFull}</div> : null}
        {mic.camError.value ? (
          <button class="banner" onClick={() => (mic.camError.value = '')}>
            <span>{t.session.noCam}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
      </div>
      <div class={`stagearea${prompting ? ' with-side' : ''}`}>
        {prompting ? <Prompter cards={hostInfo.cards} running={recording} focus={false} onFocus={() => {}} onClose={() => setPrompting(false)} /> : null}
        <div class={`callwrap${chatOpen ? ' with-chat' : ''}`}>
          <CallGrid tiles={tiles} />
          {chatOpen ? (
            <aside class="sidepanel">
              <Chat
                onClose={() => setChatOpen(false)}
                onSend={(text) => {
                  chat.value = [...chat.value, { from: '', text, mine: true }];
                  hostPeer(room!)?.link?.send({ t: 'chat', text });
                }}
              />
            </aside>
          ) : null}
        </div>
      </div>
      <div class="dock incall guest">
        <div class="dock-time">
          <div class="time" role="timer">
            {tc(recording ? elapsed.value : 0)}
          </div>
          <span class="dock-state legend">{recording ? `${t.studio.recording} · ${t.studio.rate(mic.sampleRate)}` : canRec ? t.call.youCan : t.join.in}</span>
        </div>
        <div class="dock-rec">
          {canRec ? <Tally state={recording ? 'on' : 'off'} disabled={!hostPeer(room!)} onPress={() => ask2({ t: 'req-rec', on: !recording })} /> : <Tally state={recording ? 'on' : 'off'} onPress={() => {}} readOnly />}
        </div>
        <div class="callctl" role="group" aria-label={t.session.title}>
          <button class="key" aria-pressed={mic.muted.value} onClick={toggleMute}>
            <MicIcon off={mic.muted.value} />
              {mic.muted.value ? t.session.unmute : t.session.mute}
          </button>
          {videoType() ? (
            <button class="key" onClick={toggleCam} disabled={recording} title={recording ? t.session.camLocked : undefined}>
              <CamIcon off={!camOn} />
              {camOn ? t.session.camOff : t.session.camOn}
            </button>
          ) : null}
          {/* with the first controls, so it can never scroll out of reach on a phone */}
          {!recording ? (
            <button class="key" onClick={leave}>
              <LeaveIcon />
              {t.session.leave}
            </button>
          ) : null}
        </div>
        {canRec && recording ? (
          <div class="marks" role="group" aria-label={t.markers.title}>
            {(['clip', 'repeat', 'fact', 'cut'] as MarkerKind[]).map((k) => (
              <button key={k} class="key" onClick={() => ask2({ t: 'req-mark', kind: k })}>
                {k === 'clip' ? <StarIcon /> : k === 'repeat' ? <RetakeIcon /> : k === 'fact' ? <FactIcon /> : <ScissorsIcon />}
                {t.markers[k]}
              </button>
            ))}
          </div>
        ) : (
        <div class="sendline" role="status" aria-live="polite">
          {list.length ? (
            <>
              {sending ? (
                <>
                  <span style={{ fontWeight: 600 }}>{t.saved.dontClose}</span>
                  <span class="legend data">{t.session.sending(bytes(sentAll, lang.value), bytes(totalAll, lang.value))}</span>
                </>
              ) : (
                <span style={{ fontWeight: 600 }}>{recording ? t.saved.writing : t.out.inBrowser(bytes(sizeHere, lang.value))}</span>
              )}
              {hostInfo.known ? <span class="legend vidstate">{camOn ? (hostInfo.video ? t.vid.on : t.vid.off) : t.vid.audioOnly}</span> : null}
              {sending ? (
                <div class="count">
                  <i style={{ transform: `scaleX(${totalAll ? Math.min(1, sentAll / totalAll) : 0})` }} />
                </div>
              ) : null}
            </>
          ) : (
            <span class="legend vidstate">{!hostInfo.known ? t.studio.background : camOn ? (hostInfo.video ? t.join.recorded : t.join.notRecorded) : hostInfo.video && videoType() ? t.vid.camOffRec : t.studio.background}</span>
          )}
        </div>
        )}
        <div class="tools">
          <button class="key quiet" aria-pressed={prompting} onClick={() => setPrompting(!prompting)} disabled={!hostInfo.cards.length}>
            <ScriptIcon />
            {t.studio.script}
          </button>
          {!recording ? (
            <button class="key quiet" aria-pressed={popped.value} onClick={mini} title={canPop() ? t.call.miniHint : t.vid.miniNo}>
              <PipIcon />
              {t.call.mini}
            </button>
          ) : null}
          {!recording && 'getDisplayMedia' in (navigator.mediaDevices ?? {}) ? (
            <button class="key quiet" aria-pressed={mic.screen.value} onClick={() => mic.shareScreen(!mic.screen.value)}>
              <ScreenIcon />
              {mic.screen.value ? t.call.stopShare : t.call.share}
            </button>
          ) : null}
          {!recording ? (
            <button class="key quiet" onClick={() => setSetting(true)}>
              <GearIcon />
              {t.common.settings}
            </button>
          ) : null}
          <button class="key quiet" aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
            <ChatIcon />
            {t.session.chat}
            {unread.value && !chatOpen ? <span class="n">{unread.value}</span> : null}
          </button>
          {list.length && !recording ? <Keep short /> : null}
        </div>
      </div>
      <RemoteAudio room={room!} muteAll={sameRoom} />
      <MiniFeed room={room!} alone={t.session.host} />
      {setting ? <GuestSettings onClose={() => setSetting(false)} reopen={() => openMic(mic.cam.value)} /> : null}
      {!recording ? <KeepSheet list={list} name={name} title={hostInfo.title} onSend={hostUp && !over ? sendTakes : undefined} /> : null}
      {justDone && !recording && list.some((o) => o.takeId === justDone) ? (
        <TakeDone take={guestTakes([list.find((o) => o.takeId === justDone)!], name, hostInfo.title, list.findIndex((o) => o.takeId === justDone))[0]} folder={hostInfo.title || 'Parola'} onRemove={() => dropOuts([justDone])} onClose={() => setJustDone(null)} />
      ) : null}
    </div>,
  );
}

/** the guest's own camera and microphone, changed without leaving the call */
function GuestSettings({ onClose, reopen }: { onClose: () => void; reopen: () => void }) {
  const t = T.value;
  const p = prefs.value;
  const devs = mic.devices.value;
  const inputs = devs.filter((d) => d.kind === 'audioinput' && d.deviceId);
  const cams = devs.filter((d) => d.kind === 'videoinput' && d.deviceId);
  const outs2 = devs.filter((d) => d.kind === 'audiooutput' && d.deviceId);
  const canRoute = 'setSinkId' in HTMLMediaElement.prototype;
  const cam = async (patch: Partial<typeof p>) => {
    setPrefs(patch);
    if (!mic.cam.value) return;
    await mic.setCamera(false);
    await mic.setCamera(true, prefs.value.quality, prefs.value.cameraId);
  };
  const pick = (list: MediaDeviceInfo[]) =>
    list.map((d) => (
      <option key={d.deviceId} value={d.deviceId}>
        {d.label || d.deviceId.slice(0, 8)}
      </option>
    ));
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="gs-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet">
        <h2 id="gs-h" class="title">
          {t.call.settings}
        </h2>
        <label class="field">
          <span class="legend">{t.preview.mic}</span>
          <select value={p.deviceId ?? ''} onChange={(e) => (setPrefs({ deviceId: (e.target as HTMLSelectElement).value || undefined }), reopen())}>
            <option value="">{t.studio.defaultInput}</option>
            {pick(inputs)}
          </select>
        </label>
        <label class="field">
          <span class="legend">{t.preview.camera}</span>
          <select value={p.cameraId ?? ''} onChange={(e) => cam({ cameraId: (e.target as HTMLSelectElement).value || undefined })}>
            <option value="">{t.studio.defaultInput}</option>
            {pick(cams)}
          </select>
        </label>
        <label class="field">
          <span class="legend">{t.preview.quality}</span>
          <select value={String(p.quality)} onChange={(e) => cam({ quality: Number((e.target as HTMLSelectElement).value) as VideoQuality })}>
            <option value="720">720p</option>
            <option value="1080">1080p</option>
            <option value="2160">4K</option>
          </select>
        </label>
        {canRoute && outs2.length ? (
          <label class="field">
            <span class="legend">{t.preview.speaker}</span>
            <select value={p.speakerId ?? ''} onChange={(e) => setPrefs({ speakerId: (e.target as HTMLSelectElement).value || undefined })}>
              <option value="">{t.studio.defaultInput}</option>
              {pick(outs2)}
            </select>
          </label>
        ) : null}
        <button class="toggle" role="switch" aria-checked={p.mirror} onClick={() => setPrefs({ mirror: !p.mirror })}>
          <span class="sw" />
          <span class="txt">
            <span>{t.studio.mirror}</span>
            <small>{t.studio.mirrorHint}</small>
          </span>
        </button>
        <FxPicker />
        <DriveSwitch />
        <p class="legend" role="status">
          {mic.label.value ? t.call.picked(mic.label.value) : ''}
        </p>
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

/** the guest's own recordings, kept on this device as files. one button, however many takes there are */
function Keep({ short }: { short?: boolean }) {
  const t = T.value;
  useEffect(() => () => void (keepOpen.value = false), []);
  // in the call bar there is room for one word under the icon. the full name is still what a screen reader hears
  return (
    <button class="key quiet" onClick={() => (keepOpen.value = true)} aria-label={t.join.keepAll} title={short ? t.join.keepAll : undefined}>
      <SaveIcon />
      {short ? t.join.keepShort : t.join.keepAll}
    </button>
  );
}
/** the guest's takes as files, under the names they will have */
function guestTakes(list: Out[], name: string, title: string, first = 0): OutTake[] {
  const t = T.value;
  const who = name || t.common.voice(1);
  const base = `${slug(title || 'parola')}-${slug(who)}`;
  return list.map((o, j) => {
    const i = first + j;
    const files: OutFile[] = [];
    if (o.video)
      files.push({
        path: o.video.file,
        label: t.save.video(who),
        who,
        kind: 'video',
        name: `${base}-take${i + 1}.${o.video.mime.includes('mp4') ? 'mp4' : 'webm'}`,
        mime: o.video.mime.split(';')[0],
        src: { path: o.video.file },
        bytes: o.video.total ?? 0,
        ready: (o.video.total ?? 0) > 0,
      });
    files.push({
      path: o.pcm.file,
      label: t.save.voice(who),
      who,
      kind: 'voice',
      name: `${base}-take${i + 1}.wav`,
      mime: 'audio/wav',
      src: { path: o.pcm.file, wav: o.sr },
      bytes: (o.pcm.total ?? 0) + 44,
      ready: o.pcm.total !== null,
    });
    const why = o.video ? '' : o.noVideo === 'cam' ? t.vid.guestCam : o.noVideo === 'host' ? t.vid.guestHost : t.vid.guestOld;
    const sent = o.share ? (o.pcm.done && (!o.video || o.video.done) ? t.out.sentHost : t.out.sendingHost(Math.floor(((o.pcm.acked + (o.video?.acked ?? 0)) / Math.max(1, (o.pcm.total ?? 0) + (o.video?.total ?? 0))) * 100))) : '';
    return { id: o.takeId, title: t.studio.take(i + 1), seconds: (o.pcm.total ?? 0) / 2 / (o.sr || 48000), files, note: [why, sent].filter(Boolean).join(' ') || undefined };
  });
}
/** takes leave this device for good. the host keeps nothing of them unless they were sent */
async function dropOuts(ids: string[]) {
  const code = outsCode;
  outs.value = outs.value.filter((o) => !ids.includes(o.takeId));
  try {
    if (outs.value.length) localStorage.setItem(outsKey(code), JSON.stringify(outs.value));
    else localStorage.removeItem(outsKey(code));
  } catch {}
  for (const id of ids) await store.remove(`guest/${code}/${id}`).catch(() => {});
  checkSpace();
}
/** the sheet that button opens. it is rendered beside the page, never inside a bar, so no bar styles reach its buttons */
function KeepSheet({ list, name, title, onSend }: { list: Out[]; name: string; title: string; onSend?: (ids: string[]) => void }) {
  const t = T.value;
  if (!keepOpen.value || !list.length) return null;
  return (
    <TakesSheet
      title={t.join.keepAll}
      takes={guestTakes(list, name, title)}
      folder={title || 'Parola'}
      onRemove={dropOuts}
      extra={onSend ? (picked) => (picked.some((k) => !list.find((o) => o.takeId === k.id)?.share) ? <button class="key" onClick={() => onSend(picked.map((k) => k.id))}>{t.out.sendHost}</button> : null) : undefined}
      onClose={() => (keepOpen.value = false)}
    />
  );
}

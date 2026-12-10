import { useEffect, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { T, lang } from '../i18n';
import { beforeLeave, current, hasMedia, inUse, newVoice, update } from '../lib/state';
import { failed, store } from '../lib/storage';
import { mic } from '../lib/capture';
import { recState, currentJob } from '../lib/recorder';
import { bytes } from '../lib/format';
import { prefs, setPrefs } from '../lib/prefs';
import type { Episode, MarkerKind, TrackFile } from '../lib/types';
import { VoiceLine, type Meter } from '../ui/VoiceLine';
import { ask } from '../ui/Ask';
import { Room, randomCode, relayUrl, sendState, startLevels, unpack, type Peer } from './net';
import { CallGrid, Chat, Qr, RemoteAudio, chat, peerMeter, unread, type TileInfo } from './shared';

interface Rx {
  takeId: string;
  voiceId: string;
  pcm: { file: string; peaks: string; sr: number; got: number; done: boolean };
  video: { file: string; mime: string; got: number; done: boolean } | null;
  /** this device could not write a piece. nothing more is taken for a while */
  hold: boolean;
}
export const host = signal<{ room: Room; code: string; link: string; epId: string; stop: () => void } | null>(null);
/** the studio, when it is on screen. a guest with permission reaches the record button through this */
export const hostCtl = signal<{ record: (on: boolean) => void; mark: (k: MarkerKind) => void } | null>(null);
const cohost = (id: string) => !!current.value?.session?.cohosts?.includes(id);
/** let one guest start and stop the recording and add marks, or take that back */
export function setCohost(p: Peer, on: boolean) {
  update((e) => {
    if (!e.session) return;
    const rest = (e.session.cohosts ?? []).filter((x) => x !== p.id);
    e.session.cohosts = on ? [...rest, p.id] : rest;
  }, true);
  p.link?.send({ t: 'perm', rec: on });
}
export const isCohost = cohost;
export const mutePeer = (p: Peer) => p.link?.send({ t: 'mute-you' });
export const muteAll = () => host.value?.room.sendAll({ t: 'mute-you' });
/** out of the call, and out of the session: the server forgets the guest, so a reload does not bring them back */
export function removePeer(p: Peer) {
  p.link?.send({ t: 'bye' });
  const room = host.value?.room;
  if (!room) return;
  update((e) => {
    if (e.session?.cohosts) e.session.cohosts = e.session.cohosts.filter((x) => x !== p.id);
  }, true);
  room.kick(p.id);
  // the word above needs a moment to get through before the link closes
  setTimeout(() => room.forget(p.id), 300);
}
/** tell every guest again who hosts and what is being recorded, after a setting changed */
export function sayHello() {
  const h = host.value;
  if (h) for (const p of h.room.peers.value) hello(p);
}
/** bytes received from each person, for the screen */
export const rx = signal<Record<string, { got: number; done: boolean }>>({});
const incoming = new Map<string, Map<string, Rx>>(); // peer id, take id
/** the file each person is sending right now. it belongs to one link and ends with it */
const streams = new Map<string, { sid: number; r: Rx; kind: 'pcm' | 'video' }>();
/** what one person sends is handled one piece at a time, in the order it came */
const queues = new Map<string, Promise<void>>();
function inOrder(peerId: string, fn: () => Promise<void> | void) {
  const q = (queues.get(peerId) ?? Promise.resolve()).then(fn).catch((err) => console.warn('session', err));
  queues.set(peerId, q);
}
/** when each person was last told how much of a file is here. one clock per person, take and file */
const lastAck = new Map<string, number>();
/** someone who could not record the take that is running. said on the studio screen */
export const missedTake = signal<{ name: string; disk: boolean } | null>(null);

export function hostAudioMode(e: Episode): 'raw' | 'call' {
  return e.headphones || e.sameRoom ? 'raw' : 'call';
}
const voiceOf = (peerId: string) => current.value?.voices.find((v) => v.peerId === peerId);
const takeNow = () => (recState.value === 'recording' ? currentJob()?.takeId ?? null : null);

/** who is hosting and what is going on. rec tells a guest which take is running, so one that kept recording alone can stop */
function helloMsg(e: Episode) {
  const me = e.voices.find((v) => v.source === 'local');
  return { t: 'hello', name: me?.name || prefs.value.name, ink: me?.ink, title: e.title, cards: e.cards, sameRoom: !!e.sameRoom, video: e.video, muted: mic.muted.value, cam: mic.cam.value, rec: takeNow() };
}
function hello(p: Peer) {
  const e = current.value;
  if (e) p.link?.send({ ...helloMsg(e), perm: cohost(p.id) });
}
const haveOf = (r: Rx) => ({ takeId: r.takeId, pcm: r.pcm.got, video: r.video?.got ?? 0, pcmDone: r.pcm.done, videoDone: r.video ? r.video.done : true, hold: r.hold });
function tell(p: Peer, takeId: string) {
  const r = incoming.get(p.id)?.get(takeId);
  if (r) p.link?.send({ t: 'have', ...haveOf(r) });
}
function show(peerId: string) {
  const m = incoming.get(peerId);
  if (!m?.size) return;
  // the figure is for the take that is still arriving, or the last one. complete means every take is here
  const whole = (r: Rx) => r.pcm.done && (!r.video || r.video.done);
  let cur: Rx | null = null;
  let done = true;
  for (const r of m.values()) {
    if (!whole(r)) {
      done = false;
      cur = r;
    } else if (!cur || whole(cur)) cur = r;
  }
  rx.value = { ...rx.value, [peerId]: { got: cur ? cur.pcm.got + (cur.video?.got ?? 0) : 0, done } };
}
/** after a reload the last moment of a track may be on disk only in part. the voice and its levels go back to the same whole block */
async function cleanEnd(tr: TrackFile) {
  const block = Math.round(tr.sampleRate / 100);
  const samples = Math.floor((await store.size(tr.file)) / 2);
  const blocks = Math.min(Math.floor(samples / block), Math.floor((await store.size(tr.peaks)) / 2));
  await store.trim(tr.peaks, blocks * 2);
  return store.trim(tr.file, blocks * block * 2);
}
/** what this device already holds from one person, read from the episode. after a reload nothing of it is in memory */
async function recall(p: Peer) {
  const e = current.value;
  const v = voiceOf(p.id);
  if (!e || !v) return;
  if (!incoming.has(p.id)) incoming.set(p.id, new Map());
  const known = incoming.get(p.id)!;
  for (const tk of e.takes) {
    if (known.has(tk.id)) continue;
    const tr = tk.tracks.find((q) => q.voiceId === v.id);
    if (!tr) continue;
    const vf = tk.videos.find((q) => q.voiceId === v.id);
    const r: Rx = {
      takeId: tk.id,
      voiceId: v.id,
      pcm: { file: tr.file, peaks: tr.peaks, sr: tr.sampleRate, got: tr.complete ? tr.samples * 2 : await cleanEnd(tr), done: tr.complete },
      video: vf ? { file: vf.file, mime: vf.mime, got: vf.complete ? vf.bytes : await store.size(vf.file), done: vf.complete } : null,
      hold: false,
    };
    // the take may have been taken in by a message that came while the files were being measured
    if (!known.has(tk.id)) known.set(tk.id, r);
  }
  show(p.id);
}
/** a guest says it recorded a take. the lines for it are made once, and the guest hears how much of it is here */
function started(p: Peer, m: any) {
  const e = current.value;
  const v = voiceOf(p.id);
  const tk = e?.takes.find((k) => k.id === m.takeId);
  if (!e || !v || !tk) return void p.link?.send({ t: 'have', takeId: m.takeId, gone: true });
  // the guest keeps this recording on their own device. nothing comes here unless they send it later
  if (m.keep) {
    if (!(tk.kept ?? []).includes(v.id) && !tk.tracks.some((q) => q.voiceId === v.id))
      update((x) => {
        const k = x.takes.find((q) => q.id === m.takeId);
        if (k) k.kept = [...(k.kept ?? []), v.id];
      }, true);
    return;
  }
  if ((tk.kept ?? []).includes(v.id))
    update((x) => {
      const k = x.takes.find((q) => q.id === m.takeId);
      if (k) k.kept = (k.kept ?? []).filter((id) => id !== v.id);
    }, true);
  if (!incoming.has(p.id)) incoming.set(p.id, new Map());
  const takes = incoming.get(p.id)!;
  if (!takes.has(m.takeId)) {
    const base = `ep/${e.id}/${m.takeId}`;
    const video = typeof m.video === 'string' ? m.video : '';
    const r: Rx = {
      takeId: m.takeId,
      voiceId: v.id,
      pcm: { file: `${base}/${v.id}.pcm`, peaks: `${base}/${v.id}.pk`, sr: m.sr, got: 0, done: false },
      video: video ? { file: `${base}/${v.id}.${video.includes('mp4') ? 'mp4' : 'webm'}`, mime: video, got: 0, done: false } : null,
      hold: false,
    };
    takes.set(m.takeId, r);
    const offset = Math.max(0, (m.at - tk.startedAt) / 1000);
    update((x) => {
      const k = x.takes.find((q) => q.id === m.takeId);
      if (!k || k.tracks.some((q) => q.voiceId === v.id)) return;
      k.tracks.push({ voiceId: v.id, file: r.pcm.file, peaks: r.pcm.peaks, sampleRate: m.sr, samples: 0, offset, complete: false });
      if (r.video) k.videos.push({ voiceId: v.id, file: r.video.file, mime: r.video.mime, bytes: 0, offset, complete: false });
    }, true);
  }
  tell(p, m.takeId);
  show(p.id);
}

function onCtl(room: Room, p: Peer, m: any) {
  const e = current.value;
  if (!e) return;
  if (m.t === 'hello') {
    update((x) => {
      let v = x.voices.find((k) => k.peerId === p.id);
      if (!v) {
        v = newVoice(x.voices.length + 1, 'remote');
        v.peerId = p.id;
        x.voices.push(v);
      }
      v.name = m.name || v.name;
      v.ink = m.ink?.length ? m.ink : v.ink;
    }, true);
    // someone who walks in while the lamp is on starts recording too
    const take = takeNow();
    if (take) p.link?.send({ t: 'rec-start', takeId: take, video: !!current.value?.video });
    // and hears what is already here of every take, so the sending goes on from there
    inOrder(p.id, async () => {
      await recall(p);
      p.link?.send({ t: 'sync', have: [...(incoming.get(p.id)?.values() ?? [])].map(haveOf) });
    });
  } else if (m.t === 'ping') p.link?.send({ t: 'pong', t0: m.t0, th: Date.now() });
  else if (m.t === 'req-rec' || m.t === 'req-mark') {
    // only someone the host trusted, and only while the studio is in front of the host
    const ctl = hostCtl.value;
    if (!cohost(p.id) || !ctl) p.link?.send({ t: 'req-no', why: cohost(p.id) ? 'away' : 'perm' });
    else if (m.t === 'req-rec') ctl.record(!!m.on);
    else if (['clip', 'repeat', 'fact', 'cut'].includes(m.kind)) ctl.mark(m.kind);
  }
  else if (m.t === 'chat') {
    chat.value = [...chat.value, { from: p.name || '?', text: String(m.text).slice(0, 500) }];
    unread.value++;
    for (const o of room.peers.value) if (o !== p) o.link?.send({ t: 'chat', text: m.text, from: p.name });
  } else if (m.t === 'rec-started' || m.t === 'track') inOrder(p.id, () => started(p, m));
  else if (m.t === 'rec-failed') {
    if (m.takeId === takeNow()) missedTake.value = { name: p.name || '?', disk: m.why === 'disk' };
  }
}

function onFile(p: Peer, d: string | ArrayBuffer) {
  inOrder(p.id, () => filePiece(p, d));
}
async function filePiece(p: Peer, d: string | ArrayBuffer) {
  const takes = incoming.get(p.id);
  if (!takes) return;
  if (typeof d === 'string') {
    let m: any;
    try {
      m = JSON.parse(d);
    } catch {
      return;
    }
    const r = takes.get(m.takeId);
    if (!r) return;
    const kind: 'pcm' | 'video' = m.kind === 'video' ? 'video' : 'pcm';
    const part = r[kind];
    if (!part) return;
    if (m.t === 'begin') {
      // only continue from exactly where this device stopped
      if (r.hold || part.done || m.at !== part.got || typeof m.sid !== 'number') {
        streams.delete(p.id);
        tell(p, m.takeId);
      } else streams.set(p.id, { sid: m.sid, r, kind });
    } else if (m.t === 'end') {
      const s = streams.get(p.id);
      if (s && s.r === r && s.kind === kind) streams.delete(p.id);
      if (part.done) return tell(p, m.takeId);
      // done only when the file on this device is as long as the one that was sent
      const size = await store.size(part.file);
      if (m.total !== part.got || size !== part.got) {
        part.got = Math.min(part.got, kind === 'pcm' ? size - (size % 2) : size);
        return tell(p, m.takeId);
      }
      part.done = true;
      await store.close(kind === 'video' ? [r.video!.file] : [r.pcm.file, r.pcm.peaks]);
      // a camera file that ends before its first picture is of no use to anyone
      const blank = kind === 'video' && !(await hasMedia(r.video!.file, r.video!.mime));
      if (blank) await store.remove(r.video!.file);
      update((x) => {
        const k = x.takes.find((q) => q.id === r.takeId);
        if (!k) return;
        if (kind === 'pcm') {
          const tr = k.tracks.find((q) => q.voiceId === r.voiceId);
          if (tr) {
            tr.samples = Math.floor(r.pcm.got / 2);
            tr.complete = true;
            k.duration = Math.max(k.duration, tr.offset + tr.samples / tr.sampleRate);
          }
        } else {
          const vf = k.videos.find((q) => q.voiceId === r.voiceId);
          if (vf && blank) k.videos = k.videos.filter((q) => q !== vf);
          else if (vf) {
            vf.bytes = r.video!.got;
            vf.complete = true;
          }
        }
      }, true);
      p.link?.send({ t: 'ack', takeId: r.takeId, kind, n: part.got, done: true });
      show(p.id);
    }
    return;
  }
  const s = streams.get(p.id);
  if (!s) return;
  const r = s.r;
  const part = s.kind === 'pcm' ? r.pcm : r.video!;
  const piece = unpack(d);
  // anything that is not the next piece of this stream ends it. the guest hears where to go on from
  if (!piece || piece.sid !== s.sid || piece.at !== part.got || (s.kind === 'pcm' && piece.data.byteLength % 2)) {
    streams.delete(p.id);
    return tell(p, r.takeId);
  }
  const n = piece.data.byteLength;
  try {
    if (s.kind === 'pcm') await store.pcm16(r.pcm.file, r.pcm.peaks, r.pcm.sr, piece.data);
    else await store.append(r.video!.file, piece.data);
    part.got += n;
  } catch (err) {
    // most likely this device is full. say so here, tell the guest to wait, and try again in a while
    streams.delete(p.id);
    failed(err, (err as { full?: boolean }).full || undefined);
    r.hold = true;
    tell(p, r.takeId);
    setTimeout(() => {
      r.hold = false;
      const now = host.value?.room.peer(p.id);
      if (now?.link && incoming.get(p.id)?.get(r.takeId) === r) tell(now, r.takeId);
    }, 20000);
    return;
  }
  const now = performance.now();
  const key = `${p.id}/${r.takeId}/${s.kind}`;
  if (now - (lastAck.get(key) ?? 0) > 400) {
    lastAck.set(key, now);
    p.link?.send({ t: 'ack', takeId: r.takeId, kind: s.kind, n: part.got });
    show(p.id);
  }
}

export function openSession(saved?: { code: string; key: string; me: string }) {
  if (host.value) return;
  const s = saved ?? { code: randomCode(8), key: randomCode(24), me: 'h' + randomCode(11) };
  if (!saved) update((e) => (e.session = s), true);
  const room = new Room(s.code, s.me, 'host', s.key);
  room.onOpen = hello;
  room.onCtl = (p, m) => onCtl(room, p, m);
  room.onFile = onFile;
  room.onDown = (p) => streams.delete(p.id);
  const stopLevels = startLevels(room);
  room.connect();
  chat.value = [];
  // when the relay address was typed in here, the link carries it so guests find the same server
  const typed = !import.meta.env.VITE_RELAY || prefs.value.relay ? `?r=${encodeURIComponent(relayUrl().replace(/^https?:\/\//, ''))}` : '';
  host.value = { room, code: s.code, link: `${location.origin}/join/${s.code}${typed}`, epId: current.value!.id, stop: stopLevels };
}
export function resumeSession() {
  const s = current.value?.session;
  if (s && !host.value && relayUrl()) openSession(s);
}
export function closeSession() {
  const h = host.value;
  if (!h) return;
  h.stop();
  h.room.end();
  host.value = null;
  incoming.clear();
  streams.clear();
  queues.clear();
  lastAck.clear();
  rx.value = {};
  update((e) => (e.session = undefined), true);
  // away from the studio nobody else would turn the microphone off
  if (!hostCtl.value && recState.value === 'idle') mic.close();
}
// a call belongs to one episode. opening another one ends it, after the library asked
beforeLeave.push((next) => {
  if (host.value && host.value.epId !== next) closeSession();
});
// the episode of a live call cannot be deleted. the call is ended first, on purpose, with its own button
inUse.push((id) => host.value?.epId === id);
export function hostStartTake(takeId: string, _at: number) {
  // the take says itself whether cameras are recorded. a guest never has to rely on an older message for that
  host.value?.room.sendAll({ t: 'rec-start', takeId, video: !!current.value?.video });
}
export function hostStopTake(takeId: string, _d: number) {
  host.value?.room.sendAll({ t: 'rec-stop', takeId });
}
/** a take was thrown away here. nothing more of it is taken in, and the guests hear that their part stays with them */
export function hostDropTake(takeId: string) {
  for (const [peerId, takes] of incoming) {
    if (!takes.delete(takeId)) continue;
    if (streams.get(peerId)?.r.takeId === takeId) streams.delete(peerId);
    host.value?.room.peer(peerId)?.link?.send({ t: 'have', takeId, gone: true });
    if (takes.size) show(peerId);
    else {
      const { [peerId]: _, ...rest } = rx.value;
      rx.value = rest;
    }
  }
}
export function hostSaved(): { name: string; text: string }[] {
  const t = T.value;
  const h = host.value;
  if (!h) return [];
  return h.room.peers.value
    .filter((p) => rx.value[p.id])
    .map((p) => ({ name: p.name || '?', text: rx.value[p.id].done ? `${t.session.complete}. ${bytes(rx.value[p.id].got, lang.value)}` : t.session.receiving(bytes(rx.value[p.id].got, lang.value)) }));
}

/** keeps guests in step with the script, and plays their voices */
export function SessionLive() {
  const h = host.value;
  const e = current.value;
  const cards = e?.cards;
  const title = e?.title;
  useEffect(() => {
    if (!h) return;
    const id = setTimeout(() => h.room.sendAll({ t: 'script', cards, title }), 500);
    return () => clearTimeout(id);
  }, [cards, title]);
  if (!h || !e) return null;
  return <RemoteAudio room={h.room} muteAll={!!e.sameRoom} />;
}

/** the way in: a link and a code to scan. before that, the button that opens the session */
export function InvitePanel() {
  const t = T.value;
  const h = host.value;
  const [copied, setCopied] = useState(false);
  const [relay, setRelay] = useState(prefs.value.relay);
  const hasRelay = !!relayUrl();
  if (!h)
    return (
      <div class="invite-panel">
        <h3 class="title">{t.session.inviteTitle}</h3>
        <p class="muted">{t.session.openLead}</p>
        {!hasRelay ? (
          <label class="field">
            <span class="legend">{t.session.noServer}</span>
            <input value={relay} placeholder="https://parola-relay.example.workers.dev" onInput={(ev) => setRelay((ev.target as HTMLInputElement).value)} onBlur={() => setPrefs({ relay: relay.trim() })} inputMode="url" autocapitalize="off" />
          </label>
        ) : null}
        <button
          class="key solid big"
          disabled={!hasRelay && !relay.trim()}
          onClick={() => {
            if (relay.trim()) setPrefs({ relay: relay.trim() });
            openSession();
          }}
        >
          {t.session.create}
        </button>
      </div>
    );
  const status = h.room.status.value;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(h.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  return (
    <div class="invite-panel">
      <h3 class="title">{t.session.inviteTitle}</h3>
      <p class="muted">{t.session.inviteLead}</p>
      {status === 'offline' || status === 'connecting' ? <p class="notice">{status === 'offline' ? t.session.offline : t.session.connecting}</p> : null}
      <div class="invite-way">
        <Qr text={h.link} />
        <div class="stack" style={{ gap: '10px', minWidth: 0 }}>
          <div class="linkbox">{h.link}</div>
          <div class="row">
            <button class="key solid" onClick={copy}>
              <span aria-live="polite">{copied ? t.session.copied : t.session.copy}</span>
            </button>
            {navigator.share ? (
              <button class="key" onClick={() => navigator.share({ url: h.link, title: 'Parola' }).catch(() => {})}>
                {t.common.share}
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** people asking to come in. answered right where the host is looking */
export function Knocks() {
  const t = T.value;
  const h = host.value;
  if (!h) return null;
  return (
    <>
      {h.room.knocks.value.map((k) => (
        <div class="banner" key={k.id} role="alert">
          <span>{t.session.wants(k.name || '?')}</span>
          <span class="acts">
            <button class="key" onClick={() => h.room.deny(k.id)}>
              {t.session.deny}
            </button>
            <button class="key solid" onClick={() => h.room.admit(k.id)}>
              {t.session.admit}
            </button>
          </span>
        </div>
      ))}
      {h.room.p2pFailed.value ? <div class="banner">{t.session.p2pFail}</div> : null}
    </>
  );
}

/** the host's view of the call */
export function HostCall({ recording, meter, onSign }: { recording: boolean; meter: () => Meter | null; onSign?: () => void }) {
  const t = T.value;
  const h = host.value;
  const e = current.value!;
  const me = e.voices.find((v) => v.source === 'local')!;
  const open = mic.state.value === 'open';
  const got = rx.value;
  const tiles: TileInfo[] = [
    {
      id: 'me',
      voice: me,
      index: e.voices.indexOf(me),
      stream: mic.view,
      self: true,
      camera: open && mic.cam.value,
      meter: open ? meter : undefined,
      writing: recording,
      recording,
      // whether this camera ends up in a file is said on the picture itself, all the time
      chips: open ? [...(mic.muted.value ? [t.session.muted] : []), mic.cam.value ? (e.video ? t.vid.on : t.vid.off) : t.vid.audioOnly] : [],
      legend: open ? mic.label.value || t.studio.thisDevice : undefined,
      onSign,
    },
  ];
  for (const p of h?.room.peers.value ?? []) {
    const v = e.voices.find((x) => x.peerId === p.id);
    if (!v) continue;
    const r = got[p.id];
    const chips: string[] = [];
    if (!p.open) chips.push(p.online ? t.session.reconnecting : t.session.lost);
    else if (recording && !p.recording) chips.push(t.session.notRecording);
    if (p.muted) chips.push(t.session.muted);
    if (p.open && p.cam && !e.video) chips.push(t.vid.off);
    if (r) chips.push(r.done ? t.session.complete : t.session.receiving(bytes(r.got, lang.value)));
    tiles.push({
      id: p.id,
      voice: v,
      index: e.voices.indexOf(v),
      stream: p.stream,
      camera: p.open && p.cam && !!p.stream?.getVideoTracks().length,
      meter: p.open ? peerMeter(p) : undefined,
      writing: recording,
      recording: p.recording,
      chips,
      legend: t.studio.remote,
      onMute: p.open && !p.muted ? () => mutePeer(p) : undefined,
      // someone whose connection is gone for good can be taken off the stage
      onDismiss: !p.open && !p.online ? () => h!.room.forget(p.id) : undefined,
    });
  }
  return <CallGrid tiles={tiles}>{tiles.length === 1 ? <InvitePanel /> : null}</CallGrid>;
}

/** messages, beside the call */
export function HostChat({ onClose }: { onClose: () => void }) {
  const t = T.value;
  const h = host.value;
  const e = current.value!;
  return (
    <Chat
      onClose={onClose}
      onSend={(text) => {
        chat.value = [...chat.value, { from: '', text, mine: true }];
        h?.room.sendAll({ t: 'chat', text, from: e.voices[0]?.name || t.session.host });
      }}
    />
  );
}

export function SessionSheet({ onClose }: { onClose: () => void }) {
  const t = T.value;
  const h = host.value;
  const e = current.value!;
  const flip = (k: 'sameRoom' | 'headphones') => {
    update((x) => (x[k] = !x[k]), true);
    const now = current.value!;
    h?.room.sendAll(helloMsg(now));
    if (mic.state.value === 'open' && recState.value === 'idle') {
      const p = prefs.value;
      mic.open({ deviceId: p.deviceId, cameraId: p.cameraId, raw: hostAudioMode(now) === 'raw', video: p.cam ? (now.video ? p.quality : 720) : false }).then(() => {
        h?.room.setTracks();
        if (h) sendState(h.room);
      });
    }
  };
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="ses-h" onClick={(ev) => ev.target === ev.currentTarget && onClose()}>
      <div class="sheet wide">
        <div>
          <h2 id="ses-h" class="title">
            {t.session.title}
          </h2>
          <p class="muted measure" style={{ marginTop: '8px' }}>
            {t.session.lead}
          </p>
        </div>
        <InvitePanel />
        {h ? (
          <>
            <div>
              <div class="row" style={{ justifyContent: 'space-between' }}>
                <h3 class="legend">{t.session.people}</h3>
                {h.room.peers.value.filter((p) => p.open).length > 1 ? (
                  <button class="key quiet" onClick={muteAll}>
                    {t.call.muteAll}
                  </button>
                ) : null}
              </div>
              <ul class="people" style={{ marginTop: '6px' }}>
                {h.room.knocks.value.map((k) => (
                  <li key={k.id}>
                    <b>{t.session.wants(k.name || '?')}</b>
                    <div class="row">
                      <button class="key" onClick={() => h.room.deny(k.id)}>
                        {t.session.deny}
                      </button>
                      <button class="key solid" onClick={() => h.room.admit(k.id)}>
                        {t.session.admit}
                      </button>
                    </div>
                  </li>
                ))}
                {h.room.peers.value.length ? (
                  h.room.peers.value.map((p) => (
                    <li key={p.id}>
                      <span class="who">
                        <b>{p.name || '…'}</b>
                        <span class="legend">{p.open ? t.session.connected : p.online ? t.session.connecting : t.session.lost}</span>
                      </span>
                      <span class="row">
                        <button class="key" disabled={!p.open || p.muted} onClick={() => mutePeer(p)}>
                          {p.muted ? t.session.muted : t.session.mute}
                        </button>
                        {!p.open && !p.online ? (
                          <button class="key quiet" onClick={() => h.room.forget(p.id)}>
                            {t.call.dismiss}
                          </button>
                        ) : (
                          <button class="key quiet" disabled={!p.open || recState.value !== 'idle'} onClick={async () => (await ask(t.call.removeAsk(p.name || '?'), t.call.remove)) && removePeer(p)}>
                            {t.call.remove}
                          </button>
                        )}
                      </span>
                      <button class="toggle" role="switch" aria-checked={isCohost(p.id)} onClick={() => setCohost(p, !isCohost(p.id))}>
                        <span class="sw" />
                        <span class="txt">
                          <span>{t.call.cohost}</span>
                          <small>{t.call.cohostHint}</small>
                        </span>
                      </button>
                    </li>
                  ))
                ) : !h.room.knocks.value.length ? (
                  <li class="muted">{t.session.nobody}</li>
                ) : null}
              </ul>
            </div>
            <div>
              <h3 class="legend">{t.session.options}</h3>
              <button class="toggle" role="switch" aria-checked={!!e.sameRoom} onClick={() => flip('sameRoom')}>
                <span class="sw" />
                <span class="txt">
                  <span>{t.session.sameRoomHost}</span>
                  <small>{t.session.sameRoomHint}</small>
                </span>
              </button>
              {!e.sameRoom ? (
                <button class="toggle" role="switch" aria-checked={e.headphones} onClick={() => flip('headphones')}>
                  <span class="sw" />
                  <span class="txt">
                    <span>{t.studio.headphones}</span>
                    <small>{t.studio.headphonesHint}</small>
                  </span>
                </button>
              ) : null}
            </div>
          </>
        ) : null}
        <div class="row" style={{ justifyContent: 'space-between' }}>
          {h ? (
            <button
              class="key quiet"
              disabled={recState.value !== 'idle'}
              onClick={async () => {
                if (!(await ask(t.session.endAsk, t.session.end))) return;
                closeSession();
                onClose();
              }}
            >
              {t.session.end}
            </button>
          ) : (
            <span />
          )}
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

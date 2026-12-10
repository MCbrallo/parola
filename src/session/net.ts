import { signal } from '@preact/signals';
import { mic } from '../lib/capture';
import { prefs } from '../lib/prefs';
import type { Stroke } from '../lib/types';

export const relayUrl = () => (prefs.value.relay || (import.meta.env.VITE_RELAY as string | undefined) || '').replace(/\/$/, '');
export const randomCode = (n = 8) => {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return [...crypto.getRandomValues(new Uint8Array(n))].map((b) => abc[b % abc.length]).join('');
};

// every piece of a file names its stream and its place in the file, so a piece from a link that dropped can never land in the wrong spot
const MAGIC = 0x50415231;
const HEAD = 16;
/** bytes of file in one message. with its header a message stays at 16 KB, which every browser takes */
export const PIECE = 16384 - HEAD;
export function pack(sid: number, at: number, data: ArrayBuffer): ArrayBuffer {
  const out = new Uint8Array(HEAD + data.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, MAGIC);
  v.setUint32(4, sid);
  v.setFloat64(8, at);
  out.set(new Uint8Array(data), HEAD);
  return out.buffer;
}
export function unpack(d: ArrayBuffer): { sid: number; at: number; data: ArrayBuffer } | null {
  if (d.byteLength < HEAD) return null;
  const v = new DataView(d);
  if (v.getUint32(0) !== MAGIC) return null;
  return { sid: v.getUint32(4), at: v.getFloat64(8), data: d.slice(HEAD) };
}

export interface Peer {
  id: string;
  name: string;
  ink?: Stroke[];
  host: boolean;
  sameRoom: boolean;
  muted: boolean;
  cam: boolean;
  recording: boolean;
  open: boolean; // data channel up
  online: boolean; // seen on the relay
  heard: number; // when anything last came over the link
  stream: MediaStream | null;
  level: { peak: number; hold: number; clipAt: number; at: number };
  link: Link | null;
}
/** k names the link a signal belongs to, so one that arrives late never lands on the link that replaced it */
type Sig = { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit; k?: string };

/** one WebRTC connection to one person: the call, a control channel and a file channel */
export class Link {
  pc: RTCPeerConnection;
  ctl: RTCDataChannel | null = null;
  file: RTCDataChannel | null = null;
  closed = false;
  private pending: Sig[] = [];
  private key = '';
  private grace: ReturnType<typeof setTimeout> | null = null;
  /** set by the room: gives up on a link that never opened */
  slow: ReturnType<typeof setTimeout> | null = null;
  born = performance.now();
  constructor(
    public peerId: string,
    private offerer: boolean,
    ice: RTCIceServer[],
    private sendSig: (d: Sig) => void,
    private hooks: { ctl: (m: any) => void; file: (d: string | ArrayBuffer) => void; open: () => void; track: (t: MediaStreamTrack) => void; down: (failed: boolean) => void },
  ) {
    this.pc = new RTCPeerConnection({ iceServers: ice });
    if (offerer) this.key = randomCode(6);
    this.pc.onicecandidate = (e) => e.candidate && this.sendSig({ ice: e.candidate.toJSON(), k: this.key });
    this.pc.ontrack = (e) => this.hooks.track(e.track);
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (this.grace) clearTimeout(this.grace);
      this.grace = null;
      if (this.closed) return;
      if (s === 'failed' || s === 'closed') this.hooks.down(s === 'failed');
      // a short gap in the network often mends itself. give it a moment before starting over
      else if (s === 'disconnected')
        this.grace = setTimeout(() => {
          if (!this.closed && this.pc.connectionState === 'disconnected') this.hooks.down(false);
        }, 5000);
    };
    this.pc.ondatachannel = (e) => this.adopt(e.channel);
    if (offerer) {
      this.adopt(this.pc.createDataChannel('ctl'));
      this.adopt(this.pc.createDataChannel('file'));
      this.pc.addTransceiver('audio', { direction: 'sendrecv' });
      this.pc.addTransceiver('video', { direction: 'sendrecv' });
      this.setTracks().then(() => this.offer());
    }
  }
  private adopt(dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer';
    if (dc.label === 'ctl') {
      this.ctl = dc;
      dc.onmessage = (e) => {
        try {
          this.hooks.ctl(JSON.parse(e.data));
        } catch {}
      };
      dc.onopen = () => this.hooks.open();
      // without its control channel a link is of no use, whatever the connection says
      dc.onclose = () => !this.closed && this.hooks.down(false);
    } else {
      this.file = dc;
      dc.bufferedAmountLowThreshold = 256 * 1024;
      dc.onmessage = (e) => this.hooks.file(e.data);
    }
  }
  private async offer() {
    // the link may have been replaced before it got this far
    if (this.closed) return;
    try {
      const o = await this.pc.createOffer();
      await this.pc.setLocalDescription(o);
      if (!this.closed) this.sendSig({ sdp: this.pc.localDescription!.toJSON(), k: this.key });
    } catch (e) {
      if (!this.closed) console.warn('offer', e);
    }
  }
  async signal(d: Sig) {
    try {
      // the link that is answered takes the name the caller gave it
      if (d.sdp?.type === 'offer' && d.k) this.key = d.k;
      const ours = (x: Sig) => !x.k || !this.key || x.k === this.key;
      if (!ours(d)) return;
      if (d.sdp) {
        await this.pc.setRemoteDescription(d.sdp);
        for (const c of this.pending.splice(0)) if (ours(c)) await this.pc.addIceCandidate(c.ice!).catch(() => {});
        if (d.sdp.type === 'offer') {
          for (const tr of this.pc.getTransceivers()) tr.direction = 'sendrecv';
          await this.setTracks();
          await this.pc.setLocalDescription(await this.pc.createAnswer());
          this.sendSig({ sdp: this.pc.localDescription!.toJSON(), k: this.key });
        }
      } else if (d.ice) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(d.ice).catch(() => {});
        else this.pending.push(d);
      }
    } catch (e) {
      console.warn('signal', e);
    }
  }
  /** the microphone and camera that are open right now go into the call */
  async setTracks(people = 1) {
    for (const tr of this.pc.getTransceivers()) {
      const kind = tr.receiver.track?.kind;
      const track = kind === 'audio' ? mic.audioTrack : kind === 'video' ? mic.videoTrack : null;
      if (tr.sender.track !== track) await tr.sender.replaceTrack(track).catch(() => {});
      if (kind === 'video' && track) {
        // the call shows a sharp 720p picture. with more people each link takes a smaller share of the upload
        const p = tr.sender.getParameters();
        if (p.encodings?.length) {
          p.encodings[0].maxBitrate = people <= 1 ? 2_500_000 : people <= 3 ? 1_400_000 : 800_000;
          p.encodings[0].scaleResolutionDownBy = Math.max(1, (track.getSettings().height ?? 720) / (people <= 3 ? 720 : 480));
          p.encodings[0].maxFramerate = 30;
          (p as any).degradationPreference = 'maintain-resolution';
          await tr.sender.setParameters(p).catch(() => {});
        }
      }
      if (kind === 'audio' && track) {
        const p = tr.sender.getParameters();
        if (p.encodings?.length) {
          p.encodings[0].maxBitrate = 96_000;
          await tr.sender.setParameters(p).catch(() => {});
        }
      }
    }
  }
  send(m: unknown) {
    if (this.ctl?.readyState === 'open') this.ctl.send(JSON.stringify(m));
  }
  get ready() {
    return this.ctl?.readyState === 'open' && this.file?.readyState === 'open';
  }
  /** wait until the file channel has room */
  async drain() {
    const f = this.file;
    if (!f || f.readyState !== 'open') throw new Error('closed');
    if (f.bufferedAmount < 1024 * 1024) return;
    await new Promise<void>((res, rej) => {
      const done = () => {
        f.removeEventListener('bufferedamountlow', done);
        f.removeEventListener('close', fail);
        res();
      };
      const fail = () => {
        f.removeEventListener('bufferedamountlow', done);
        rej(new Error('closed'));
      };
      f.addEventListener('bufferedamountlow', done);
      f.addEventListener('close', fail);
    });
  }
  close() {
    this.closed = true;
    if (this.grace) clearTimeout(this.grace);
    if (this.slow) clearTimeout(this.slow);
    try {
      this.pc.close();
    } catch {}
  }
}

export type RoomStatus = 'connecting' | 'door' | 'open' | 'denied' | 'ended' | 'offline' | 'none' | 'removed';

/** the session: a door kept by the relay, then a direct link to every other person */
export class Room {
  status = signal<RoomStatus>('connecting');
  peers = signal<Peer[]>([]);
  knocks = signal<{ id: string; name: string; ink?: Stroke[] }[]>([]);
  hostPresent = signal(false);
  p2pFailed = signal(false);
  onCtl: (p: Peer, m: any) => void = () => {};
  onFile: (p: Peer, d: string | ArrayBuffer) => void = () => {};
  onOpen: (p: Peer) => void = () => {};
  /** the link to someone went away. what was agreed on it no longer holds */
  onDown: (p: Peer) => void = () => {};
  /** someone left for good */
  onGone: (p: Peer) => void = () => {};
  private ws: WebSocket | null = null;
  private ice: RTCIceServer[] = [{ urls: 'stun:stun.cloudflare.com:3478' }];
  private dead = false;
  private retry = 0;
  private beat: ReturnType<typeof setInterval> | null = null;
  private lastKnock: { name: string; ink?: Stroke[] } | null = null;
  /** handshakes the server turned down while it could be reached */
  private refused = 0;
  /** what could not be said while the socket was down. a signal belongs to one link */
  private outbox: { m: unknown; link?: Link }[] = [];

  constructor(public code: string, public me: string, public role: 'host' | 'guest', private key = '') {}

  async connect() {
    const base = relayUrl();
    if (!base) {
      this.status.value = 'none';
      return;
    }
    try {
      const r = await fetch(base.replace(/^ws/, 'http') + '/ice');
      const j = await r.json();
      if (Array.isArray(j.iceServers)) this.ice = j.iceServers;
    } catch {}
    this.dial();
  }
  private dial() {
    if (this.dead || (this.ws && this.ws.readyState <= 1)) return;
    const url = `${relayUrl().replace(/^http/, 'ws')}/room/${this.code}?id=${this.me}&role=${this.role}${this.key ? `&key=${this.key}` : ''}`;
    const ws = new WebSocket(url);
    this.ws = ws;
    let opened = false;
    ws.onopen = () => {
      opened = true;
      this.retry = 0;
      this.refused = 0;
      if (this.beat) clearInterval(this.beat);
      this.beat = setInterval(() => ws.readyState === 1 && ws.send('{"t":"ping"}'), 25000);
      for (const o of this.outbox.splice(0)) if (!o.link || !o.link.closed) ws.send(JSON.stringify(o.m));
    };
    ws.onmessage = (e) => {
      let m: any;
      try {
        m = JSON.parse(e.data);
      } catch {
        return;
      }
      this.handle(m);
    };
    ws.onclose = (e) => {
      if (this.beat) clearInterval(this.beat);
      if (this.dead || e.code === 4001 || e.code === 4003 || e.code === 4000) return;
      if (this.status.value === 'ended' || this.status.value === 'denied') return;
      // before ever getting in, a refused socket means the session is gone
      if (this.status.value === 'connecting' && this.role === 'guest' && this.retry >= 2) {
        this.status.value = 'ended';
        return;
      }
      if (this.status.value !== 'connecting') this.status.value = 'offline';
      setTimeout(() => this.dial(), Math.min(8000, 600 * 2 ** this.retry++));
      // the server says the session is gone: it ended while this device was away
      if (!opened && this.role === 'guest')
        this.gone().then((gone) => {
          if (!gone || this.dead || this.ws?.readyState === 1) return;
          if (++this.refused >= 2) {
            this.status.value = 'ended';
            this.close();
          }
        });
    };
  }
  /** asked over plain http, so a network that is down is never taken for a session that ended */
  private async gone() {
    try {
      return (await fetch(`${relayUrl().replace(/^ws/, 'http')}/room/${this.code}`, { cache: 'no-store' })).status === 404;
    } catch {
      return false;
    }
  }
  /** after the app was in the background: reach the relay again and call back anyone whose link died */
  wake() {
    if (this.dead || this.status.value === 'ended' || this.status.value === 'denied' || this.status.value === 'removed') return;
    this.dial();
    for (const p of this.peers.value) {
      const st = p.link?.pc.connectionState;
      if (p.online && (!p.link || st === 'failed' || st === 'closed')) {
        if (p.link) this.drop(p);
        this.meet(p);
      }
    }
  }
  private wsSend(m: unknown, link?: Link) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
    // kept for when the socket is back. a lost offer or answer would leave a link waiting for ever
    else if (!this.dead && (link || ['admit', 'deny', 'kick'].includes((m as { t: string }).t))) {
      this.outbox = this.outbox.filter((o) => !o.link || !o.link.closed);
      if (this.outbox.length < 300) this.outbox.push({ m, link });
    }
  }
  private touch() {
    this.peers.value = [...this.peers.value];
  }
  peer(id: string) {
    return this.peers.value.find((p) => p.id === id);
  }
  private ensure(id: string, name = '', host = false): Peer {
    let p = this.peer(id);
    if (!p) {
      p = { id, name, host, sameRoom: false, muted: false, cam: false, recording: false, open: false, online: true, heard: 0, stream: null, level: { peak: 0, hold: 0, clipAt: 0, at: 0 }, link: null };
      this.peers.value = [...this.peers.value, p];
    }
    p.online = true;
    if (name && !p.name) p.name = name;
    if (host) p.host = true;
    return p;
  }
  private handle(m: any) {
    switch (m.t) {
      case 'open':
      case 'admitted':
        this.status.value = 'open';
        for (const x of m.peers ?? []) this.meet(this.ensure(x.id, x.name, !!x.host));
        this.hostPresent.value = this.role === 'host' || (m.peers ?? []).some((x: any) => x.host);
        break;
      case 'door':
        this.status.value = 'door';
        this.hostPresent.value = !!m.host;
        if (this.lastKnock) this.wsSend({ t: 'knock', ...this.lastKnock });
        break;
      case 'peer':
        if (m.host) this.hostPresent.value = true;
        this.meet(this.ensure(m.id, m.name, !!m.host));
        break;
      case 'knock':
        this.knocks.value = [...this.knocks.value.filter((k) => k.id !== m.from), { id: m.from, name: m.name, ink: m.ink }];
        break;
      case 'unknock':
        this.knocks.value = this.knocks.value.filter((k) => k.id !== m.from);
        break;
      case 'denied':
        this.status.value = 'denied';
        break;
      case 'removed':
        this.status.value = 'removed';
        this.close();
        break;
      case 'ended':
        this.status.value = 'ended';
        this.close();
        break;
      case 'left': {
        const p = this.peer(m.id);
        if (!p) break;
        // they left on purpose, or the host took them out. nothing of them stays on screen
        if (m.gone) {
          this.forget(p.id);
          break;
        }
        p.online = false;
        // only the server lost them. a direct link that still works is kept, and asked: an answer means they are still there
        const l = p.link;
        if (l && !l.closed && l.pc.connectionState === 'connected') {
          const asked = performance.now();
          l.send({ t: 'there' });
          setTimeout(() => p.link === l && !p.online && p.heard < asked && this.drop(p), 3000);
          this.touch();
        } else this.drop(p);
        break;
      }
      case 'sig': {
        const p = this.ensure(m.from);
        if (m.data?.want) {
          // the other side has no link and cannot call. start over from here, unless a call just went out and is on its way
          const fresh = !!p.link && !p.link.closed && !p.open && performance.now() - p.link.born < 4000;
          if (this.me < p.id && !fresh) {
            if (p.link) this.drop(p);
            this.link(p, true);
          }
          break;
        }
        if (m.data?.sdp?.type === 'offer' && p.link && !p.link.closed) this.drop(p);
        if (!p.link || p.link.closed) this.link(p, false);
        p.link!.signal(m.data);
        break;
      }
    }
  }
  private meet(p: Peer) {
    // the smaller id calls. the other one waits for the offer
    if (p.link && !p.link.closed && p.open) return;
    if (this.me < p.id) {
      if (p.link) this.drop(p);
      this.link(p, true);
    } else if (!p.link || p.link.closed) this.wsSend({ t: 'sig', to: p.id, data: { want: true } });
    this.touch();
  }
  private link(p: Peer, offerer: boolean) {
    // a link that was replaced may still deliver a late event. only the current one is heard
    const mine = () => p.link === l;
    const l: Link = new Link(p.id, offerer, this.ice, (d) => this.wsSend({ t: 'sig', to: p.id, data: d }, l), {
      ctl: (m) => {
        if (!mine()) return;
        p.heard = performance.now();
        if (m.t === 'there') return void l.send({ t: 'here' });
        if (m.t === 'here') return;
        if (m.t === 'lv') {
          const l = p.level;
          l.peak = m.p;
          l.hold = Math.max(m.p, l.hold * 0.9);
          if (m.c) l.clipAt = performance.now();
          l.at = performance.now();
          return;
        }
        if (m.t === 'hello') {
          p.name = m.name || p.name;
          p.ink = m.ink;
          p.sameRoom = !!m.sameRoom;
        }
        if (m.t === 'hello' || m.t === 'state') {
          if (m.muted !== undefined) p.muted = !!m.muted;
          if (m.cam !== undefined) p.cam = !!m.cam;
          this.touch();
          if (m.t === 'state') return;
        }
        if (m.t === 'rec-started') p.recording = true;
        if (m.t === 'rec-stopped') p.recording = false;
        if (m.t === 'rec-started' || m.t === 'rec-stopped') this.touch();
        this.onCtl(p, m);
      },
      file: (d) => mine() && this.onFile(p, d),
      open: () => {
        if (!mine()) return;
        p.open = true;
        this.p2pFailed.value = false;
        this.touch();
        this.onOpen(p);
        // one more person in the call: every link takes its share of the upload
        this.setTracks();
      },
      // every track of one person lives in one stream, so their voice and their picture stay together
      track: (t) => {
        if (!mine()) return;
        const old = (p.stream?.getTracks() ?? []).filter((o) => o !== t && o.kind !== t.kind && o.readyState === 'live');
        p.stream = new MediaStream([...old, t]);
        this.touch();
      },
      down: (failed) => {
        if (!mine()) return;
        if (failed && !p.open) this.p2pFailed.value = true;
        const again = p.online && !this.dead;
        this.drop(p);
        if (again && this.me < p.id) setTimeout(() => !this.dead && p.online && !p.link && this.peer(p.id) === p && this.meet(p), 1200);
      },
    });
    p.link = l;
    // an offer or an answer that got lost leaves a link that never opens. after a while it is dropped and made again
    const giveUp = (late: boolean) => {
      if (!mine() || l.closed || p.open || this.dead) return;
      // both sides heard each other and still nothing: that is the network, and it gets as long again before it is said
      if (l.pc.remoteDescription && !late) return void (l.slow = setTimeout(() => giveUp(true), 15000));
      if (late) this.p2pFailed.value = true;
      this.drop(p);
      if (p.online) this.meet(p);
    };
    l.slow = setTimeout(() => giveUp(false), 15000);
  }
  private drop(p: Peer) {
    const had = !!p.link;
    p.link?.close();
    p.link = null;
    p.open = false;
    p.recording = false;
    p.stream = null;
    this.touch();
    if (had) {
      this.onDown(p);
      this.setTracks();
    }
  }
  /** take someone off the list: they left, or the host no longer wants to see a lost one */
  forget(id: string) {
    const p = this.peer(id);
    if (!p) return;
    this.drop(p);
    p.online = false;
    this.peers.value = this.peers.value.filter((x) => x !== p);
    this.onGone(p);
  }
  /** host only: the server forgets the guest and closes their door, so a reload does not bring them back */
  kick(id: string) {
    this.wsSend({ t: 'kick', to: id });
  }
  knock(name: string, ink?: Stroke[]) {
    this.lastKnock = { name, ink };
    this.wsSend({ t: 'knock', name, ink });
  }
  admit(id: string) {
    this.wsSend({ t: 'admit', to: id });
    this.knocks.value = this.knocks.value.filter((k) => k.id !== id);
  }
  deny(id: string) {
    this.wsSend({ t: 'deny', to: id });
    this.knocks.value = this.knocks.value.filter((k) => k.id !== id);
  }
  sendAll(m: unknown) {
    for (const p of this.peers.value) p.link?.send(m);
  }
  setTracks() {
    const n = this.peers.value.filter((p) => p.link).length;
    for (const p of this.peers.value) p.link?.setTracks(n);
  }
  end() {
    this.wsSend({ t: 'end' });
    this.close();
  }
  /** walk out on purpose. the others see this person go instead of a lost connection */
  leave() {
    this.close(4002);
  }
  close(code?: number) {
    this.dead = true;
    this.outbox = [];
    if (this.beat) clearInterval(this.beat);
    for (const p of this.peers.value) {
      const had = !!p.link;
      p.link?.close();
      p.link = null;
      p.open = false;
      if (had) this.onDown(p);
    }
    try {
      if (code) this.ws?.close(code, 'left');
      else this.ws?.close();
    } catch {}
  }
}

/** tell everyone whether this microphone and camera are on */
export function sendState(room: Room) {
  room.sendAll({ t: 'state', muted: mic.muted.value, cam: mic.cam.value });
}

/** level readings for the other people's lines */
export function startLevels(room: Room) {
  const id = setInterval(() => {
    const l = mic.levels;
    if (performance.now() - l.at > 600) return;
    room.sendAll({ t: 'lv', p: Math.round(l.peak[0] * 1000) / 1000, c: performance.now() - l.clipAt[0] < 400 && l.clipAt[0] > 0 ? 1 : 0 });
  }, 160);
  return () => clearInterval(id);
}

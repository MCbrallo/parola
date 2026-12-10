import type { ComponentChildren } from 'preact';
import { prefs } from '../lib/prefs';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import qrcode from 'qrcode-generator';
import { T } from '../i18n';
import type { Peer, Room } from './net';
import { mic } from '../lib/capture';
import type { Stroke } from '../lib/types';
import { VoiceLine, meterScale, type Meter } from '../ui/VoiceLine';
import { CloseIcon, ExpandIcon, MicIcon, ShrinkIcon } from '../ui/icons';

export interface ChatLine {
  from: string;
  text: string;
  mine?: boolean;
}
export const chat = signal<ChatLine[]>([]);
export const unread = signal(0);

const meters = new WeakMap<Peer, () => Meter | null>();
/** one stable reader per person, so their line keeps what it has written between renders */
export function peerMeter(p: Peer) {
  let m = meters.get(p);
  if (!m) {
    m = () => {
      const l = p.level;
      const now = performance.now();
      if (now - l.at > 900) return null;
      return { level: meterScale(l.peak), hold: meterScale(l.hold), clip: now - l.clipAt < 1500 && l.clipAt > 0 };
    };
    meters.set(p, m);
  }
  return m;
}

/** the other people's voices, played here unless they sit in the same room */
export function RemoteAudio({ room, muteAll }: { room: Room; muteAll: boolean }) {
  const peers = room.peers.value;
  return (
    <div hidden>
      {peers.map((p) => (p.stream ? <Sound key={p.id + p.stream.id} stream={p.stream} muted={muteAll || p.sameRoom} /> : null))}
    </div>
  );
}
function Sound({ stream, muted }: { stream: MediaStream; muted: boolean }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.srcObject = stream;
    el.play().catch(() => {});
  }, [stream]);
  const out = prefs.value.speakerId;
  useEffect(() => {
    const el = ref.current as any;
    if (el && 'setSinkId' in el) el.setSinkId(out || '').catch(() => {});
  }, [out, stream]);
  useEffect(() => {
    if (ref.current) ref.current.muted = muted;
  }, [muted]);
  return <audio ref={ref} autoplay />;
}
export function Qr({ text }: { text: string }) {
  const d = useMemo(() => {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    let path = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) path += `M${c + 2} ${r + 2}h1v1h-1z`;
    return { n: n + 4, path };
  }, [text]);
  return (
    <svg class="qr" viewBox={`0 0 ${d.n} ${d.n}`} role="img" aria-label="QR" shape-rendering="crispEdges">
      <rect width={d.n} height={d.n} fill="#fff" />
      <path d={d.path} fill="#000" />
    </svg>
  );
}

export function Chat({ onSend, onClose }: { onSend: (text: string) => void; onClose?: () => void }) {
  const t = T.value;
  const [text, setText] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const lines = chat.value;
  useEffect(() => {
    unread.value = 0;
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [lines.length]);
  const send = (e: Event) => {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    onSend(v);
    setText('');
  };
  return (
    <section class="chat" aria-label={t.session.chat}>
      <div class="chat-head">
        <h3 class="legend">{t.session.chat}</h3>
        {onClose ? (
          <button class="key quiet" onClick={onClose}>
            {t.common.close}
          </button>
        ) : null}
      </div>
      <div class="chat-lines" ref={box} aria-live="polite">
        {lines.map((l, i) => (
          <p key={i} class={l.mine ? 'mine' : ''}>
            <b>{l.mine ? t.session.you : l.from}</b>
            <span>{l.text}</span>
          </p>
        ))}
      </div>
      <form class="row" onSubmit={send} style={{ flexWrap: 'nowrap' }}>
        <input class="input" value={text} placeholder={t.session.chatPlaceholder} aria-label={t.session.chatPlaceholder} onInput={(e) => setText((e.target as HTMLInputElement).value)} maxLength={500} enterkeyhint="send" />
        <button class="key" type="submit">
          {t.session.send}
        </button>
      </form>
    </section>
  );
}

export interface TileInfo {
  id: string;
  voice: { id: string; name: string; ink?: Stroke[]; seed: number };
  index: number;
  stream: MediaStream | null;
  self?: boolean;
  camera: boolean;
  meter?: () => Meter | null;
  writing?: boolean;
  recording?: boolean;
  chips?: string[];
  legend?: string;
  onSign?: () => void;
  /** the host can silence this person */
  onMute?: () => void;
  /** the host can take away the tile of someone who is not coming back */
  onDismiss?: () => void;
}
/** the call: one tile per person. a face when the camera is on, their line when it is not. it fills the stage */
export function CallGrid({ tiles, children }: { tiles: TileInfo[]; children?: ComponentChildren }) {
  const n = tiles.length + (children ? 1 : 0);
  // one person can take the stage. the rest wait in a strip
  const [big, setBig] = useState<string | null>(null);
  const pinned = n > 1 && tiles.some((t) => t.id === big) ? big : null;
  // the room the call is given. the grid inside lays itself out by the shape of this box, not of the screen
  return (
    <div class="callroom">
      <div class={`call n${Math.min(6, n)}${pinned ? ' pinned' : ''}`}>
        {tiles.map((t) => (
          <Tile key={t.id} t={t} big={pinned === t.id} onBig={n > 1 ? () => setBig(pinned === t.id ? null : t.id) : undefined} />
        ))}
        {children ? <div class="tile invite">{children}</div> : null}
      </div>
    </div>
  );
}
function Tile({ t, big, onBig }: { t: TileInfo; big?: boolean; onBig?: () => void }) {
  const tr = T.value;
  const ref = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const face = t.camera && !!t.stream;
  const vid = t.stream?.getVideoTracks()[0]?.id;
  useEffect(() => {
    const el = ref.current;
    if (!el || !face || !t.stream) return;
    // a fresh object for every new camera track. a camera that comes back shows on every browser
    el.srcObject = new MediaStream(t.stream.getVideoTracks());
    el.play().catch(() => {});
  }, [t.stream, face, vid]);
  // a rule under the picture marks whoever is speaking
  useEffect(() => {
    if (!t.meter || !face) return;
    const id = setInterval(() => {
      const m = t.meter!();
      box.current?.classList.toggle('speaking', !!m && m.level > 0.5);
    }, 160);
    return () => clearInterval(id);
  }, [t.meter, face]);
  // what is happening with this person. on a picture it sits along the bottom edge, away from the buttons at the top
  const chips = (
    <div class="tile-chips">
      {t.recording ? (
        <span class="chip rec">
          <i aria-hidden="true" />
          {tr.studio.recording}
        </span>
      ) : null}
      {(t.chips ?? []).map((c) => (
        <span class="chip" key={c}>
          {c}
        </span>
      ))}
    </div>
  );
  return (
    <div class={`tile${face ? ' pic' : ''}${big ? ' big' : ''}`} ref={box}>
      {onBig || t.onMute || t.onDismiss ? (
        <div class="tile-acts">
          {onBig ? (
            <button class="chip act" onClick={onBig} aria-pressed={!!big} aria-label={big ? tr.call.grid : tr.call.bigger} title={big ? tr.call.grid : tr.call.bigger}>
              {big ? <ShrinkIcon /> : <ExpandIcon />}
              <span class="lbl">{big ? tr.call.grid : tr.call.bigger}</span>
            </button>
          ) : null}
          {t.onMute ? (
            <button class="chip act" onClick={t.onMute} aria-label={tr.session.mute} title={tr.session.mute}>
              <MicIcon off />
              <span class="lbl">{tr.session.mute}</span>
            </button>
          ) : null}
          {t.onDismiss ? (
            <button class="chip act" onClick={t.onDismiss} aria-label={tr.call.dismiss} title={tr.call.dismiss}>
              <CloseIcon />
              <span class="lbl">{tr.call.dismiss}</span>
            </button>
          ) : null}
        </div>
      ) : null}
      {face ? (
        <div class="tile-video">
          <video ref={ref} class={t.self && !mic.screen.value ? 'mirror' : t.self ? 'shared' : ''} autoplay muted playsInline />
          {chips}
        </div>
      ) : null}
      <VoiceLine voice={t.voice} index={t.index} size={face ? 'md' : 'lg'} legend={face ? undefined : t.legend} meter={t.meter} writing={t.writing} onSign={t.onSign} />
      {face ? null : chips}
    </div>
  );
}

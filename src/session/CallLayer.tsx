import { useEffect, useRef } from 'preact/hooks';
import { T } from '../i18n';
import { go, path } from '../lib/router';
import { mic } from '../lib/capture';
import { MicIcon } from '../ui/icons';
import { sendState } from './net';
import { host, Knocks, SessionLive } from './hostui';
import { unread } from './shared';
import { MiniFeed } from './mini';
import { current } from '../lib/state';

function Mini({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.srcObject = stream;
  }, [stream]);
  return <video ref={ref} autoplay muted playsInline />;
}

/** the call does not live in one screen. it is heard everywhere, and one tap brings it back */
export function CallLayer() {
  const t = T.value;
  const h = host.value;
  const epoch = mic.epoch.value;
  // whenever the microphone or camera changes, the people in the call get the new ones
  useEffect(() => {
    if (!h) return;
    h.room.setTracks();
    sendState(h.room);
  }, [epoch, h]);
  // back from the background: wake the devices and call back whoever dropped
  useEffect(() => {
    if (!h) return;
    const onVis = async () => {
      if (document.visibilityState !== 'visible') return;
      await mic.heal();
      h.room.wake();
    };
    document.addEventListener('visibilitychange', onVis);
    addEventListener('online', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      removeEventListener('online', onVis);
    };
  }, [h]);
  const studio = h ? `/e/${h.epId}/record` : '';
  const away = !!h && path.value !== studio;
  // the bar gets its own strip at the bottom, so it never sits on top of a button
  useEffect(() => {
    document.documentElement.classList.toggle('callbar-on', away);
    return () => document.documentElement.classList.remove('callbar-on');
  }, [away]);
  if (!h) return null;
  const peers = h.room.peers.value.filter((p) => p.open);
  const seen = peers.find((p) => p.cam && p.stream?.getVideoTracks().length);
  const muted = mic.muted.value;
  return (
    <>
      <SessionLive />
      {/* the mini window belongs to the call, not to one screen: it is there wherever the host is in the app */}
      <MiniFeed room={h.room} alone={t.call.alone} index={(p) => Math.max(0, current.value?.voices.findIndex((v) => v.peerId === p.id) ?? 0)} />
      {away ? (
        <div class="callbar-wrap">
          <Knocks />
          <section class="callbar" aria-label={t.call.on}>
            {seen?.stream ? <Mini stream={seen.stream} /> : <span class="callbar-dot" aria-hidden="true" />}
            <span class="callbar-txt">
              <b>{t.call.on}</b>
              <span class="legend">{peers.length ? t.call.withPeople(peers.map((p) => p.name || '?').join(', ')) : t.call.alone}</span>
            </span>
            {mic.state.value === 'open' ? (
              <button
                class="key"
                aria-pressed={muted}
                onClick={() => {
                  mic.setMuted(!muted);
                  sendState(h.room);
                }}
              >
                <MicIcon off={muted} />
                {muted ? t.session.unmute : t.session.mute}
              </button>
            ) : null}
            <button class="key solid" onClick={() => go(studio)}>
              {t.call.back}
              {/* the chat lives in the studio. what arrived meanwhile is counted here */}
              {unread.value ? (
                <>
                  <span class="n" style={{ opacity: 1 }} aria-hidden="true">
                    {unread.value}
                  </span>
                  <span class="sr">{t.call.unread(unread.value)}</span>
                </>
              ) : null}
            </button>
          </section>
        </div>
      ) : null}
    </>
  );
}

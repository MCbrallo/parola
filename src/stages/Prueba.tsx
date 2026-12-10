import { useEffect, useRef, useState } from 'preact/hooks';
import { T, lang } from '../i18n';
import { go, onLink } from '../lib/router';
import { host } from '../session/hostui';
import { mic, toDb, type VideoQuality } from '../lib/capture';
import { prefs, setPrefs } from '../lib/prefs';
import { store } from '../lib/storage';
import { videoType } from '../lib/recorder';
import { relation } from '../lib/analysis';
import { bytes } from '../lib/format';
import { wavHeader } from '../lib/wav';
import { meterScale } from '../ui/VoiceLine';
import { FxPicker } from '../ui/TakeOut';
import { CamIcon, MicIcon } from '../ui/icons';

type Rows = Record<string, string>;
type Level = 'none' | 'low' | 'good' | 'hot';

/** the room before the recording. see yourself, hear yourself, pick what to use */
export function Prueba() {
  const t = T.value;
  const h = host.value;
  // a call is using the microphone and the camera. the check would take them away from it
  if (!h) return <Check />;
  return (
    <div class="shell">
      <header class="top">
        <div class="brand">
          <a class="wordmark" href="/" onClick={onLink}>
            Parola
          </a>
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        <div class="gate pad-x">
          <p class="title measure">{t.preview.inCall}</p>
          <button class="key solid big" onClick={() => go(`/e/${h.epId}/record`)}>
            {t.call.back}
          </button>
        </div>
      </main>
    </div>
  );
}
function Check() {
  const t = T.value;
  const p = prefs.value;
  const state = mic.state.value;
  const camLive = mic.cam.value;
  const muted = mic.muted.value;
  const devs = mic.devices.value;
  const [wantCam, setWantCam] = useState(true);
  const [level, setLevel] = useState<Level>('none');
  const [hear, setHear] = useState<'' | 'rec' | 'play'>('');
  const [tone, setTone] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const bar = useRef<HTMLElement>(null);
  const hold = useRef<HTMLElement>(null);
  const dbEl = useRef<HTMLSpanElement>(null);
  const prog = useRef<HTMLElement>(null);
  const out = useRef<HTMLAudioElement>(null);

  const open = (patch: Partial<typeof p> = {}, cam = wantCam) => {
    setPrefs(patch);
    const q = prefs.value;
    return mic.open({ deviceId: q.deviceId, cameraId: q.cameraId, raw: !q.clean, video: cam ? q.quality : false });
  };
  useEffect(
    () => () => {
      mic.setMuted(false);
      mic.close();
    },
    [],
  );
  // start by itself when the browser already trusts this page
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const [a, b] = await Promise.all([navigator.permissions.query({ name: 'microphone' as PermissionName }), navigator.permissions.query({ name: 'camera' as PermissionName })]);
        if (live && a.state === 'granted' && b.state === 'granted' && mic.state.value === 'closed') open();
      } catch {}
    })();
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.srcObject = camLive && mic.videoTrack ? new MediaStream([mic.videoTrack]) : null;
  }, [state, camLive, mic.epoch.value]);

  // the meter, read straight from the capture, never through a render
  useEffect(() => {
    if (state !== 'open') return;
    let raf = 0;
    let quiet = 0;
    let shown: Level = 'none';
    let n = 0;
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const l = mic.levels;
      const pk = Math.max(l.peak[0], l.chans > 1 ? l.peak[1] : 0);
      const hd = Math.max(l.hold[0], l.chans > 1 ? l.hold[1] : 0);
      if (bar.current) bar.current.style.transform = `scaleX(${meterScale(pk).toFixed(3)})`;
      if (hold.current) hold.current.style.left = `${(meterScale(hd) * 100).toFixed(1)}%`;
      if (n++ % 6) return;
      const db = toDb(hd);
      if (dbEl.current) dbEl.current.textContent = db <= -60 ? '' : `${Math.round(db)} dB`;
      const clipped = performance.now() - Math.max(l.clipAt[0], l.clipAt[1]) < 1200 && Math.max(l.clipAt[0], l.clipAt[1]) > 0;
      let next: Level = clipped || db > -3 ? 'hot' : db > -30 ? 'good' : db > -48 ? 'low' : 'none';
      // silence between words is not a problem. only say it after a while
      if (next === 'none' || next === 'low') {
        quiet++;
        if (quiet < 14 && (shown === 'good' || shown === 'hot')) next = shown;
      } else quiet = 0;
      if (next !== shown) {
        shown = next;
        setLevel(next);
      }
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state]);

  const toggleCam = async () => {
    const on = !camLive;
    setWantCam(on);
    if (state !== 'open') return;
    await mic.setCamera(on, p.quality, p.cameraId);
  };
  const pickCam = async (patch: Partial<typeof p>) => {
    setPrefs(patch);
    if (state !== 'open' || !camLive) return;
    await mic.setCamera(false);
    await mic.setCamera(true, prefs.value.quality, prefs.value.cameraId);
  };
  const route = async (el: HTMLAudioElement) => {
    const id = prefs.value.speakerId;
    if ('setSinkId' in el) await (el as any).setSinkId(id || '').catch(() => {});
  };
  const listen = async () => {
    if (hear || state !== 'open') return;
    setHear('rec');
    try {
      const [a] = await mic.sample(5, (f) => prog.current && (prog.current.style.transform = `scaleX(${f})`));
      const pcm = new Int16Array(a.length);
      for (let i = 0; i < a.length; i++) pcm[i] = Math.max(-1, Math.min(1, a[i])) * 32767;
      const url = URL.createObjectURL(new Blob([wavHeader(pcm.byteLength, mic.sampleRate), pcm.buffer], { type: 'audio/wav' }));
      const el = out.current!;
      el.srcObject = null;
      el.src = url;
      await route(el);
      setHear('play');
      el.ontimeupdate = () => prog.current && el.duration && (prog.current.style.transform = `scaleX(${1 - el.currentTime / el.duration})`);
      el.onended = el.onerror = () => {
        URL.revokeObjectURL(url);
        setHear('');
      };
      await el.play();
    } catch {
      setHear('');
    }
  };
  const beep = async () => {
    if (tone) return;
    setTone(true);
    const Ctx: typeof AudioContext = window.AudioContext || (window as any).webkitAudioContext;
    const ctx = new Ctx();
    const dest = ctx.createMediaStreamDestination();
    const g = ctx.createGain();
    g.connect(dest);
    [523.25, 659.25, 783.99].forEach((f, i) => {
      const o = ctx.createOscillator();
      o.frequency.value = f;
      o.connect(g);
      const at = ctx.currentTime + i * 0.28;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.22, at + 0.03);
      g.gain.exponentialRampToValueAtTime(0.0001, at + 0.26);
      o.start(at);
      o.stop(at + 0.27);
    });
    const el = out.current!;
    el.removeAttribute('src');
    el.srcObject = dest.stream;
    await route(el);
    await el.play().catch(() => {});
    setTimeout(() => {
      el.srcObject = null;
      ctx.close().catch(() => {});
      setTone(false);
    }, 1100);
  };

  const inputs = devs.filter((d) => d.kind === 'audioinput' && d.deviceId);
  const cams = devs.filter((d) => d.kind === 'videoinput' && d.deviceId);
  const outs = devs.filter((d) => d.kind === 'audiooutput' && d.deviceId);
  const canRoute = typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;
  const live = state === 'open';
  const vs = mic.videoTrack?.getSettings();
  return (
    <div class="shell">
      <a class="skip" href="#main">
        {t.skip}
      </a>
      <header class="top">
        <div class="brand">
          <a class="wordmark" href="/" onClick={onLink}>
            Parola
          </a>
        </div>
        <a class="key quiet" href="/" onClick={onLink}>
          {t.preview.back}
        </a>
      </header>
      <main id="main" class="scroll precheck pad-x" tabIndex={-1}>
        <div class="pre-head">
          <h1 class="title">{t.preview.title}</h1>
          <p class="muted measure">{t.preview.lead}</p>
        </div>
        <div class={`pre-grid${p.mirror ? '' : ' no-mirror'}`}>
          <section class="pre-view" aria-label={t.preview.camera}>
            <div class="pre-video">
              <video ref={video} autoplay muted playsInline hidden={!camLive} />
              {!live ? (
                <div class="pre-off">
                  {state === 'blocked' ? <p class="muted measure">{t.preview.blocked}</p> : state === 'error' ? <p class="muted measure">{mic.error.value}</p> : null}
                  <button class="key solid big" onClick={() => open()} disabled={state === 'opening'}>
                    {t.preview.start}
                  </button>
                </div>
              ) : !camLive ? (
                <div class="pre-off">
                  <CamIcon off />
                  <p class="muted">{t.preview.camOff}</p>
                </div>
              ) : (
                <span class="legend data pre-res">
                  {vs?.width} × {vs?.height}
                </span>
              )}
            </div>
            <div class="pre-meter">
              <span class="pre-bar" aria-hidden="true">
                <i ref={bar} />
                <b ref={hold} />
              </span>
              <span class="data pre-db" ref={dbEl} aria-hidden="true" />
              <p class={`pre-level ${level}`} role="status" aria-live="polite">
                {live ? (muted ? t.preview.muted : t.preview.level[level]) : ''}
              </p>
            </div>
            <div class="row pre-ctl">
              <button class="key" aria-pressed={muted} disabled={!live} onClick={() => mic.setMuted(!muted)}>
                <MicIcon off={muted} />
                {muted ? t.session.unmute : t.session.mute}
              </button>
              <button class="key" disabled={!live} onClick={toggleCam}>
                <CamIcon off={!camLive} />
                {camLive ? t.session.camOff : t.session.camOn}
              </button>
            </div>
          </section>
          <section class="pre-set" aria-label={t.common.settings}>
            <label class="field">
              <span class="legend">{t.preview.mic}</span>
              <select value={p.deviceId ?? ''} onChange={(e) => (live ? open({ deviceId: (e.target as HTMLSelectElement).value || undefined }, camLive) : setPrefs({ deviceId: (e.target as HTMLSelectElement).value || undefined }))}>
                <option value="">{t.preview.def}</option>
                {inputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <label class="field">
              <span class="legend">{t.preview.camera}</span>
              <select value={p.cameraId ?? ''} onChange={(e) => pickCam({ cameraId: (e.target as HTMLSelectElement).value || undefined })}>
                <option value="">{t.preview.def}</option>
                {cams.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            {canRoute && outs.length ? (
              <label class="field">
                <span class="legend">{t.preview.speaker}</span>
                <select value={p.speakerId ?? ''} onChange={(e) => setPrefs({ speakerId: (e.target as HTMLSelectElement).value || undefined })}>
                  <option value="">{t.preview.def}</option>
                  {outs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || d.deviceId.slice(0, 8)}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            <label class="field">
              <span class="legend">{t.preview.quality}</span>
              <select value={String(p.quality)} onChange={(e) => pickCam({ quality: Number((e.target as HTMLSelectElement).value) as VideoQuality })}>
                <option value="720">720p</option>
                <option value="1080">1080p</option>
                <option value="2160">4K</option>
              </select>
            </label>
            <button class="toggle" role="switch" aria-checked={p.clean} onClick={() => (live ? open({ clean: !p.clean }, camLive) : setPrefs({ clean: !p.clean }))}>
              <span class="sw" />
              <span class="txt">
                <span>{t.studio.clean}</span>
                <small>{t.studio.cleanHint}</small>
              </span>
            </button>
            <button class="toggle" role="switch" aria-checked={p.mirror} onClick={() => setPrefs({ mirror: !p.mirror })}>
              <span class="sw" />
              <span class="txt">
                <span>{t.studio.mirror}</span>
                <small>{t.studio.mirrorHint}</small>
              </span>
            </button>
            {camLive ? <FxPicker /> : null}
            <div class="pre-tests">
              <button class="key" onClick={listen} disabled={!live || !!hear || muted}>
                {hear === 'rec' ? t.preview.hearing : hear === 'play' ? t.preview.playing : t.preview.hear}
              </button>
              <button class="key" onClick={beep} disabled={tone || !!hear}>
                {t.preview.tone}
              </button>
              <span class="count" aria-hidden="true" hidden={!hear}>
                <i ref={prog} />
              </span>
            </div>
            <audio ref={out} hidden />
          </section>
        </div>
        <Report live={live} reopen={() => open({}, wantCam)} />
      </main>
    </div>
  );
}

/** what this device really gives. made to be opened on the iPad and read back */
function Report({ live, reopen }: { live: boolean; reopen: () => void }) {
  const t = T.value;
  const [rows, setRows] = useState<Rows>({});
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const yn = (b: boolean) => (b ? t.test.yes : t.test.no);
  const set = (k: string, v: string) => setRows((r) => ({ ...r, [k]: v }));

  useEffect(() => {
    (async () => {
      set('standalone', yn(matchMedia('(display-mode: standalone)').matches || !!(navigator as any).standalone));
      set('storage', yn(await store.ok()));
      const est = await navigator.storage?.estimate?.().catch(() => null);
      set('quota', est?.quota ? bytes(est.quota - (est.usage ?? 0), lang.value) : t.test.unknown);
      set('persist', yn(!!(await navigator.storage?.persisted?.().catch(() => false))));
      set('worklet', yn(typeof AudioWorkletNode !== 'undefined'));
      set('recorder', videoType() || t.test.no);
      set('wake', yn('wakeLock' in navigator));
      let can = false;
      try {
        can = !!navigator.canShare?.({ files: [new File(['x'], 'x.wav', { type: 'audio/wav' })] });
      } catch {}
      set('share', yn(can));
      set('rtc', yn(typeof RTCPeerConnection !== 'undefined'));
    })();
  }, [lang.value]);

  const cam = async (c: MediaTrackConstraints) => {
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: c });
      const st = s.getVideoTracks()[0].getSettings();
      s.getTracks().forEach((x) => x.stop());
      return `${st.width}×${st.height} · ${Math.round(st.frameRate ?? 0)} fps`;
    } catch (e) {
      return `${t.test.no} (${(e as DOMException).name})`;
    }
  };
  const run = async () => {
    setBusy(true);
    await mic.open({ raw: true, video: false });
    if (mic.state.value === 'open') {
      set('rate', `${mic.sampleRate} Hz`);
      const st = mic.audioTrack?.getSettings() ?? {};
      set('raw', `echoCancellation ${st.echoCancellation ?? '?'} · noiseSuppression ${st.noiseSuppression ?? '?'} · autoGainControl ${st.autoGainControl ?? '?'}`);
      await new Promise((r) => setTimeout(r, 400));
      try {
        const [a, b] = await mic.sample(1.5);
        const rel = relation(a, b);
        set('channels', `${t.check.channels[rel]} (track ${st.channelCount ?? '?'})`);
      } catch {
        set('channels', t.test.unknown);
      }
      await mic.refreshDevices();
      set(
        'inputs',
        mic.devices.value
          .filter((d) => d.kind === 'audioinput')
          .map((d) => d.label || '?')
          .join(' · ') || t.test.unknown,
      );
    } else {
      set('rate', `${t.test.no} (${mic.error.value})`);
    }
    mic.close();
    set('camera', await cam({ facingMode: 'user', width: { ideal: 1920 }, height: { ideal: 1080 } }));
    set('camera4k', await cam({ facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } }));
    setBusy(false);
    if (live) reopen();
  };
  const keys = Object.keys(t.test.rows) as (keyof typeof t.test.rows)[];
  const report = () => [`Parola · ${new Date().toISOString().slice(0, 16)}`, navigator.userAgent, `${screen.width}×${screen.height} @${devicePixelRatio}`, ...keys.map((k) => `${t.test.rows[k]}: ${rows[k] ?? t.test.unknown}`)].join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(report());
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {}
  };
  return (
    <details class="pre-report">
      <summary>{t.preview.report}</summary>
      <p class="muted measure">{t.test.lead}</p>
      <div class="row">
        <button class="key solid" onClick={run} disabled={busy}>
          {t.test.run}
        </button>
        <button class="key" onClick={copy}>
          {copied ? t.session.copied : t.test.copy}
        </button>
      </div>
      <dl class="report" aria-live="polite">
        {keys.map((k) => (
          <div key={k}>
            <dt>{t.test.rows[k]}</dt>
            <dd>{rows[k] ?? t.test.unknown}</dd>
          </div>
        ))}
      </dl>
      <p class="muted data" style={{ fontSize: '12px', overflowWrap: 'anywhere' }}>
        {navigator.userAgent}
      </p>
    </details>
  );
}

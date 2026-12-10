import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { T, LANGS, lang, setLang, type Lang } from '../i18n';
import { current, update } from '../lib/state';
import { mic, type VideoQuality } from '../lib/capture';
import { elapsed, recState, startCapture, stopCapture, currentJob, minutesLeft } from '../lib/recorder';
import { prefs, setPrefs } from '../lib/prefs';
import { checkSpace, freeSpace, store, storeError } from '../lib/storage';
import { tc } from '../lib/format';
import { total } from '../lib/timeline';
import { uid, type Episode, type MarkerKind, type Mode, type Voice } from '../lib/types';
import { newVoice } from '../lib/state';
import { VoiceLine, meterScale, type Meter } from '../ui/VoiceLine';
import { Tally } from '../ui/Tally';
import { LeaveIcon, PipIcon, SaveIcon, ScreenIcon, CamIcon, ChatIcon, CheckIcon, FactIcon, GearIcon, MicIcon, PeopleIcon, RetakeIcon, ScissorsIcon, ScriptIcon, StarIcon } from '../ui/icons';
import { setTheme, theme, type Theme } from '../lib/theme';
import { SignSheet } from '../ui/SignSheet';
import { ask } from '../ui/Ask';
import { CheckSheet } from '../ui/CheckSheet';
import { useDocAdder } from '../ui/Docs';
import { SaveSheet, StoreBanner, epFolder, hostTake } from '../ui/SaveSheet';
import { DriveSwitch, FxPicker, TakeDone } from '../ui/TakeOut';
import { removeTakes } from '../lib/outfiles';
import { Prompter, coachState, type Coach } from '../ui/Prompter';
import { relation, type Channels } from '../lib/analysis';
import { closeSession, host, hostCtl, missedTake, SessionSheet, HostCall, HostChat, Knocks, hostStartTake, hostStopTake, hostDropTake, hostAudioMode, resumeSession, sayHello } from '../session/hostui';
import { sendState } from '../session/net';
import { unread } from '../session/shared';
import { canPop, popOut, popped } from '../session/mini';

export function activeLocal(e: Episode): Voice[] {
  const local = e.voices.filter((v) => v.source === 'local');
  return e.mode === 'split' ? local.slice(0, 2) : local.slice(0, 1);
}
function applyMode(e: Episode, mode: Mode) {
  e.mode = mode;
  const local = e.voices.filter((v) => v.source === 'local');
  if (!local.length) e.voices.unshift(newVoice(1));
  const first = e.voices.find((v) => v.source === 'local')!;
  first.channel = 0;
  first.joint = mode === 'joint';
  if (mode === 'split') {
    let second = e.voices.filter((v) => v.source === 'local')[1];
    if (!second) {
      second = newVoice(2);
      if (first.name2) second.name = first.name2;
      e.voices.splice(e.voices.indexOf(first) + 1, 0, second);
    }
    second.channel = 1;
  }
}
const micMeter = (c: number) => (): Meter | null => {
  const l = mic.levels;
  const now = performance.now();
  if (now - l.at > 500) return null;
  return { level: meterScale(l.peak[c]), hold: meterScale(l.hold[c]), clip: now - l.clipAt[c] < 1500 && l.clipAt[c] > 0 };
};

/** how the mini window opens by itself was said once in this visit */
let miniTold = false;
/** the episode whose studio was left with the microphone on. coming back to it turns it on again, during the same visit */
let micLeftOn = '';
/** what the channel probe heard last. read by a take that waited for it */
let probed: Channels | null = null;

export function openMicFor(e: Episode) {
  const p = prefs.value;
  const raw = e.mode !== 'session' ? !p.clean : hostAudioMode(e) === 'raw';
  // in a session the camera is part of the call. it is recorded at full quality unless the host turned that off
  const video = e.mode === 'session' ? (p.cam ? (e.video ? p.quality : 720) : false) : e.video ? p.quality : false;
  // the call picks up the new tracks by itself
  return mic.open({ deviceId: p.deviceId, cameraId: p.cameraId, raw, video });
}

export function Grabar() {
  const t = T.value;
  const ep = current.value!;
  const state = recState.value;
  const micState = mic.state.value;
  const recording = state === 'recording';
  const [sheet, setSheet] = useState<null | 'mode' | 'settings' | 'check' | 'session' | 'save'>(ep.mode ? null : 'mode');
  // the take that just ended. it asks where it goes: this device, Google Drive, or nowhere
  const [justDone, setJustDone] = useState<string | null>(null);
  const [signing, setSigning] = useState<string | null>(null);
  const [prompting, setPrompting] = useState(false);
  const [focus, setFocus] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [count, setCount] = useState(0);
  const [notice, setNotice] = useState('');
  const [hit, setHit] = useState<MarkerKind | null>(null);
  const [rel, setRel] = useState<Channels | null>(null);
  const [noSplit, setNoSplit] = useState(false);
  const videoEl = useRef<HTMLVideoElement>(null);
  const count0 = useRef<ReturnType<typeof setTimeout> | null>(null);
  // after a stop the guests need a moment to close their own files. the next take waits for them, but not for ever
  const [settling, setSettling] = useState(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const guestsBusy = useRef(false);
  const adder = useDocAdder();
  const local = activeLocal(ep);
  const sess = host.value;
  const guestsSaving = settling && state === 'idle' && !!sess && sess.room.peers.value.some((p) => p.open && p.recording);
  guestsBusy.current = guestsSaving;

  // leave the microphone when leaving the studio, unless something is running
  useEffect(() => {
    if (micLeftOn === ep.id && ep.mode && mic.state.value === 'closed') openMicFor(ep);
    micLeftOn = '';
    return () => {
      micLeftOn = mic.state.value === 'open' ? ep.id : '';
      if (count0.current) clearTimeout(count0.current);
      if (settle.current) clearTimeout(settle.current);
      if (recState.value === 'idle' && !host.value) mic.close();
    };
  }, []);
  useEffect(() => {
    if (ep.mode !== 'session') return;
    // in a session every camera that is on is recorded, unless the host said no in the settings
    if (!ep.video && !ep.videoOff) {
      update((e) => (e.video = true), true);
      sayHello();
      if (mic.cam.value && !mic.screen.value) mic.setQuality(prefs.value.quality);
    }
    resumeSession();
  }, [ep.mode]);
  const camLive = mic.cam.value;
  useEffect(() => {
    const v = videoEl.current;
    if (!v || !mic.stream || !ep.video) return;
    // a new object each time, so a camera added to a running stream shows on every browser
    v.srcObject = camLive && mic.videoTrack ? new MediaStream([mic.videoTrack]) : null;
  }, [micState, ep.video, prompting, camLive, mic.epoch.value]);

  // two microphones on one interface: listen for a moment and see what really arrives
  const idle = state === 'idle';
  useEffect(() => {
    // a new microphone, or a new way of recording, is listened to afresh
    setRel(null);
    probed = null;
  }, [micState, ep.mode]);
  useEffect(() => {
    // once is enough. a probe that a take cut short is run again when the take is over
    if (micState !== 'open' || (ep.mode !== 'split' && ep.mode !== 'joint') || !idle || probed !== null) return;
    let live = true;
    const id = setTimeout(() => {
      mic
        .sample(1.2)
        .then(([a, b]) => {
          if (!live) return;
          probed = relation(a, b);
          setRel(probed);
        })
        .catch(() => {});
    }, 500);
    return () => {
      live = false;
      clearTimeout(id);
    };
  }, [micState, ep.mode, idle]);

  // leaving the app stops capture on an iPad. say so, and keep what was recorded
  useEffect(() => {
    const onVis = async () => {
      if (document.visibilityState === 'hidden') {
        if (recState.value === 'recording') mark('gap');
        return;
      }
      await mic.resume();
      const dead = mic.audioTrack?.readyState === 'ended';
      if (recState.value === 'recording' && (dead || mic.interrupted.value)) {
        await stop();
        setNotice(T.value.studio.left);
        if (dead) await openMicFor(current.value!);
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);

  /** a word from the studio that goes away by itself */
  const flash = (text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((n) => (n === text ? '' : n)), 8000);
  };
  const mark = (kind: MarkerKind) => {
    const job = currentJob();
    if (!job) return;
    const at = elapsed.value;
    update((e) => e.takes.find((x) => x.id === job.takeId)?.markers.push({ id: uid(), t: at, kind }), true);
    if (kind !== 'gap') {
      setHit(kind);
      setTimeout(() => setHit((h) => (h === kind ? null : h)), 500);
    }
  };
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input,textarea')) return;
      const k = ({ '1': 'clip', '2': 'repeat', '3': 'fact', '4': 'cut' } as Record<string, MarkerKind>)[e.key];
      if (k) mark(k);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [recording]);

  // the room on the device is read when the studio opens and after every take, not when record is pressed
  useEffect(() => {
    if (state === 'idle') checkSpace();
  }, [state, micState]);
  const starting = useRef(false);
  async function start() {
    if (starting.current || recState.value !== 'idle' || guestsBusy.current) return;
    starting.current = true;
    setNotice('');
    storeError.value = null;
    missedTake.value = null;
    try {
      // the channel probe is listening for a moment. the press is not lost. with two channels to tell apart
      // the take waits for the answer, otherwise the probe gives way and the take starts at once
      const e = current.value!;
      if (mic.sampling && e.mode === 'split') await mic.sampleEnd();
      else if (mic.sampling) mic.sampleAbort();
      if (recState.value !== 'idle' || mic.state.value !== 'open') return;
      if (e.mode === 'split' && probed !== null && probed !== 'distinct') return;
      const voices = activeLocal(e).map((v) => ({ id: v.id, channel: e.mode === 'split' ? v.channel ?? 0 : 0 }));
      // a take that fills the device loses its end. look at the room first
      const left = minutesLeft(freeSpace(), voices.length, e.video);
      if (left !== null && left < 0.5) return flash(T.value.studio.noSpace);
      const takeId = uid();
      const job = await startCapture({ base: `ep/${e.id}/${takeId}`, takeId, voices, video: e.video });
      update((x) => x.takes.push({ id: takeId, startedAt: job.startedAt, duration: 0, tracks: structuredClone(job.tracks), videos: structuredClone(job.videos), markers: [], wantVideo: e.video }), true);
      hostStartTake(takeId, job.startedAt);
      if (prefs.value.promptAuto && (current.value!.cards.length || current.value!.docs?.length)) setPrompting(true);
      if (left !== null && left < 10) flash(T.value.studio.lowSpace(Math.floor(left)));
      else if (!prefs.value.seenMarks) {
        setPrefs({ seenMarks: true });
        flash(T.value.goal.marksHint);
      }
    } catch {
      flash(T.value.studio.cantStart);
    } finally {
      starting.current = false;
    }
  }
  async function stop() {
    if (recState.value !== 'recording') return;
    const takeId = currentJob()?.takeId;
    const ran = Date.now() - (currentJob()?.startedAt ?? 0);
    // the guests stop at this moment, not after this device has saved its own part
    if (takeId) hostStopTake(takeId, 0);
    if (takeId && host.value) {
      setSettling(true);
      if (settle.current) clearTimeout(settle.current);
      settle.current = setTimeout(() => setSettling(false), 6000);
    }
    let job: Awaited<ReturnType<typeof stopCapture>>;
    try {
      job = await stopCapture();
    } catch {
      // the files are measured again the next time the episode opens
      return flash(T.value.saved.failed);
    }
    setFocus(false);
    // a take this short is a slip of the finger. it is not kept, and neither are its files.
    // one that ran for longer and measures short was not measured well, and stays
    if (job.duration < 0.5 && ran < 2000) {
      update((x) => (x.takes = x.takes.filter((k) => k.id !== job.takeId)), true);
      hostDropTake(job.takeId);
      await store.remove(job.base).catch(() => {});
      return;
    }
    update((x) => {
      const tk = x.takes.find((k) => k.id === job.takeId);
      if (!tk) return;
      for (const tr of job.tracks) {
        const i = tk.tracks.findIndex((o) => o.voiceId === tr.voiceId);
        if (i >= 0) tk.tracks[i] = tr;
        else tk.tracks.push(tr);
      }
      tk.videos = [...job.videos, ...tk.videos.filter((v) => !job.videos.some((j) => j.voiceId === v.voiceId))];
      tk.duration = Math.max(job.duration, tk.duration);
    }, true);
    setJustDone(job.takeId);
  }
  // this device could not write what it records. the take ends at once, with everything up to here
  const broke = storeError.value;
  useEffect(() => {
    if (broke && recState.value === 'recording') stop();
  }, [broke]);
  /** a second tap that lands right after the first must not end the take it just started */
  const tooSoon = () => Date.now() - (currentJob()?.startedAt ?? 0) < 700;
  const press = () => {
    if (recording) return tooSoon() ? undefined : stop();
    // a second press during the countdown calls it off
    if (count0.current) {
      clearTimeout(count0.current);
      count0.current = null;
      return setCount(0);
    }
    if (!prefs.value.countdown) return start();
    // three seconds to breathe in
    setCount(3);
    const tick = (n: number) => {
      count0.current = setTimeout(() => {
        count0.current = null;
        if (n > 1) {
          setCount(n - 1);
          tick(n - 1);
        } else {
          setCount(0);
          start();
        }
      }, 1000);
    };
    tick(3);
  };
  // a guest the host trusted presses these from their own device
  const remote = useRef({ start, stop, mark });
  remote.current = { start, stop, mark };
  useEffect(() => {
    hostCtl.value = {
      record: (on) => {
        if (on && recState.value === 'idle' && mic.state.value === 'open') remote.current.start();
        else if (!on && !tooSoon()) remote.current.stop();
      },
      mark: (k) => remote.current.mark(k),
    };
    return () => {
      hostCtl.value = null;
    };
  }, []);
  /** whether the episode keeps the camera. only the camera changes: the microphone and its line stay as they are */
  const setVideo = async (on: boolean) => {
    update((e) => {
      e.video = on;
      // in a session this switch is the only way to stop recording the cameras. it is remembered as a choice
      if (e.mode === 'session') e.videoOff = !on;
    }, true);
    const e = current.value!;
    // guests record their camera only when the episode does. they hear the change at once
    sayHello();
    if (mic.state.value !== 'open') return;
    const p = prefs.value;
    if (e.mode !== 'session') return mic.setCamera(on, p.quality, p.cameraId);
    // in a call the camera stays on for the others. what changes is how sharp it has to be
    if (mic.cam.value && !mic.screen.value) await mic.setQuality(on ? p.quality : 720);
  };
  const toggleVideo = () => setVideo(!current.value!.video);

  const setMode = async (m: Mode, video: boolean, micOn = mic.state.value !== 'closed') => {
    update((e) => {
      applyMode(e, m);
      e.video = video;
      if (m === 'session' && video) e.videoOff = false;
    }, true);
    setSheet(null);
    sayHello();
    if (micOn) await openMicFor(current.value!);
    else if (mic.state.value !== 'closed' && recState.value === 'idle') {
      // turned off in the sheet: it goes off, and a call stops carrying it
      mic.close();
      host.value?.room.setTracks();
      if (host.value) sendState(host.value.room);
    }
  };
  const useJoint = () => setMode('joint', ep.video);

  const done = total(ep);
  const takes = ep.takes.length;
  // the clock against the time the episode should run
  const goal = (ep.goal ?? 0) * 60;
  const spent = done + (recording ? elapsed.value : 0);
  const coach: Coach | undefined = goal ? { goal, spent, running: recording } : undefined;
  const lastSpent = useRef(spent);
  useEffect(() => {
    const prev = lastSpent.current;
    lastSpent.current = spent;
    if (!recording || !goal || spent <= prev) return;
    const hit = (at: number) => prev < at && spent >= at;
    const g = T.value.goal;
    if (hit(goal)) flash(g.reached);
    else if (goal >= 120 && hit(goal - 60)) flash(g.warn1);
    else if (goal < 120 && hit(goal - 30)) flash(g.warn30);
    else if (goal > 600 && hit(goal - 300)) flash(g.warn5);
    else if (goal >= 240 && hit(goal / 2)) flash(g.half);
  }, [spent]);
  const dev = mic.label.value || t.studio.thisDevice;
  const legend = (v: Voice) => (micState !== 'open' ? undefined : ep.mode === 'split' ? `${t.studio.channel((v.channel ?? 0) + 1)} · ${dev}` : ep.mode === 'joint' ? `${t.studio.jointTrack} · ${dev}` : dev);
  const meters = useMemo(() => [micMeter(0), micMeter(1)], []);
  const canRecord = micState === 'open' && !mic.interrupted.value && !(ep.mode === 'split' && rel !== 'distinct' && rel !== null);
  const signVoice = signing ? ep.voices.find((v) => v.id === signing) : null;

  const call = ep.mode === 'session';
  const camOn = !call && ep.video && micState === 'open';
  const toggleMute = () => {
    mic.setMuted(!mic.muted.value);
    if (sess) sendState(sess.room);
  };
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
  const toggleCam = async () => {
    const on = !mic.cam.value;
    setPrefs({ cam: on });
    // a camera that is turned on is recorded, unless the host said no in the settings
    if (on && !current.value!.video && !current.value!.videoOff) {
      update((e) => (e.video = true), true);
      sayHello();
    }
    await mic.setCamera(on, current.value!.video ? prefs.value.quality : 720, prefs.value.cameraId);
    sess?.room.setTracks();
    if (sess) sendState(sess.room);
  };
  return (
    <div class={`studio${recording ? ' live' : ''}${focus ? ' focus' : ''}${prefs.value.mirror ? '' : ' no-mirror'}`}>
      <div class="notes">
        <p class="sr" role="status" aria-live="polite">
          {recording ? t.studio.recOn : state === 'saving' ? t.studio.saving : guestsSaving ? t.session.guestsSaving : ''}
        </p>
        {notice ? (
          <button class="banner" onClick={() => setNotice('')}>
            <span>{notice}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
        {adder.msg ? (
          <button class="banner" onClick={() => adder.setMsg('')}>
            <span>{adder.msg}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
        <StoreBanner />
        {call && missedTake.value ? (
          <button class="banner" onClick={() => (missedTake.value = null)}>
            <span>{missedTake.value.disk ? t.session.missedDisk(missedTake.value.name) : t.session.missed(missedTake.value.name)}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
        {mic.interrupted.value && micState === 'open' ? (
          <button class="banner" onClick={() => mic.resume()}>
            {t.studio.interrupted}
          </button>
        ) : null}
        {call ? <Knocks /> : null}
        {call && mic.camError.value ? (
          <button class="banner" onClick={() => (mic.camError.value = '')}>
            <span>{t.session.noCam}</span>
            <span class="legend">{t.common.close}</span>
          </button>
        ) : null}
        {ep.mode === 'split' && rel && rel !== 'distinct' && !recording ? (
          <div class="banner">
            <span>{t.check.channels[rel]}</span>
            <button class="key solid" onClick={useJoint}>
              {t.check.useJoint}
            </button>
          </div>
        ) : null}
        {ep.mode === 'joint' && rel === 'distinct' && !recording && !noSplit ? (
          <div class="banner">
            <span>{t.mode.splitHint}</span>
            <span class="acts">
              <button class="key quiet" onClick={() => setNoSplit(true)}>
                {t.common.no}
              </button>
              <button class="key solid" onClick={() => setMode('split', ep.video)}>
                {t.mode.split}
              </button>
            </span>
          </div>
        ) : null}
      </div>

      {adder.input}
      {count ? (
        <div class="countdown" role="status" aria-live="assertive">
          {count}
        </div>
      ) : null}
      <div class={`stagearea${prompting ? ' with-side' : ''}${camOn ? ' with-cam' : ''}`}>
        {prompting ? <Prompter cards={ep.cards} docs={ep.docs ?? []} coach={coach} onAddDoc={() => adder.open()} running={recording} focus={focus} onFocus={setFocus} onClose={() => (setPrompting(false), setFocus(false))} /> : null}
        {call ? (
          <div class={`callwrap${chatOpen ? ' with-chat' : ''}`}>
            <HostCall recording={recording} meter={meters[0]} onSign={recording ? undefined : () => setSigning(local[0].id)} />
            {chatOpen ? (
              <aside class="sidepanel">
                <HostChat onClose={() => setChatOpen(false)} />
              </aside>
            ) : null}
          </div>
        ) : (
        <div class="lanes">
          {local.map((v, i) => (
            <VoiceLine
              key={v.id}
              voice={v}
              index={ep.voices.indexOf(v)}
              second={v.joint ? v.name2 || t.common.voice(2) : undefined}
              legend={legend(v)}
              meter={micState === 'open' ? meters[ep.mode === 'split' ? v.channel ?? i : 0] : undefined}
              writing={recording}
              onSign={recording ? undefined : () => setSigning(v.id)}
            />
          ))}
        </div>
        )}
        {camOn ? (
          <div class="cam">
            <video ref={videoEl} autoplay muted playsInline />
            <span class="legend data">
              {t.vid.on} · {mic.videoTrack?.getSettings().width} × {mic.videoTrack?.getSettings().height}
            </span>
          </div>
        ) : null}
      </div>

      <div class={`dock${micState === 'open' ? '' : ' nomic'}${call ? ' incall' : ''}`}>
        <div class="dock-time">
          <div class="time" role="timer" aria-label={t.studio.recording}>
            {tc(recording || state === 'saving' ? elapsed.value : 0)}
          </div>
          <span class="dock-state legend">
            {recording
              ? `${t.studio.recording} · ${t.studio.take(takes)} · ${t.studio.rate(mic.sampleRate)}`
              : state === 'saving'
                ? t.studio.saving
                : guestsSaving
                  ? t.session.guestsSaving
                : micState === 'blocked'
                  ? t.studio.blocked
                  : micState === 'error'
                    ? `${t.studio.micError} ${mic.error.value}`
                    : micState !== 'open'
                      ? t.studio.openMicHint
                      : takes
                        ? t.studio.takesSoFar(takes, tc(done, done >= 3600))
                        : `${t.studio.standby} · ${t.studio.rate(mic.sampleRate)}`}
          </span>
          {coach ? (
            <span class={`dock-goal ${coachState(coach)}`}>
              <i aria-hidden="true">
                <b style={{ transform: `scaleX(${Math.min(1, spent / goal)})` }} />
              </i>
              <span class="data">{goal >= spent ? t.goal.left(tc(goal - spent, false)) : t.goal.over(tc(spent - goal, false))}</span>
              <span class="legend">{t.goal.of(tc(goal, false))}</span>
            </span>
          ) : null}
        </div>
        <div class="dock-rec">
          {micState === 'open' ? (
            <Tally state={recording ? 'on' : state === 'saving' || guestsSaving ? 'saving' : 'off'} disabled={!canRecord} onPress={press} />
          ) : (
            <button class="key solid big" onClick={() => openMicFor(ep)} disabled={micState === 'opening'}>
              {t.studio.openMic}
            </button>
          )}
        </div>
        {call && micState === 'open' ? (
          <div class="callctl" role="group" aria-label={t.session.title}>
            <button class="key" aria-pressed={mic.muted.value} onClick={toggleMute}>
              <MicIcon off={mic.muted.value} />
              {mic.muted.value ? t.session.unmute : t.session.mute}
            </button>
            <button class="key" onClick={toggleCam} disabled={recording} title={recording ? t.session.camLocked : undefined}>
              <CamIcon off={!mic.cam.value} />
              {mic.cam.value ? t.session.camOff : t.session.camOn}
            </button>
          </div>
        ) : null}
        <div class="marks" role="group" aria-label={t.markers.title} hidden={micState !== 'open' || !recording}>
          {(['clip', 'repeat', 'fact', 'cut'] as MarkerKind[]).map((k) => (
            <button key={k} class={`key${hit === k ? ' hit' : ''}`} disabled={!recording} onClick={() => mark(k)}>
              {k === 'clip' ? <StarIcon /> : k === 'repeat' ? <RetakeIcon /> : k === 'fact' ? <FactIcon /> : <ScissorsIcon />}
              {t.markers[k]}
            </button>
          ))}
        </div>
        <div class="tools">
          <button class="key quiet" aria-pressed={prompting} onClick={() => setPrompting(!prompting)}>
            <ScriptIcon />
            {t.studio.script}
          </button>
          {call && sess && !recording ? (
            <button class="key quiet" aria-pressed={popped.value} onClick={mini} title={canPop() ? t.call.miniHint : t.vid.miniNo}>
              <PipIcon />
              {t.call.mini}
            </button>
          ) : null}
          {call && sess && !recording && micState === 'open' && 'getDisplayMedia' in (navigator.mediaDevices ?? {}) ? (
            <button class="key quiet" aria-pressed={mic.screen.value} onClick={() => mic.shareScreen(!mic.screen.value)}>
              <ScreenIcon />
              {mic.screen.value ? t.call.stopShare : t.call.share}
            </button>
          ) : null}
          {call && sess ? (
            <button class="key quiet" aria-pressed={chatOpen} onClick={() => setChatOpen(!chatOpen)}>
              <ChatIcon />
              {t.session.chat}
              {unread.value && !chatOpen ? <span class="n">{unread.value}</span> : null}
            </button>
          ) : null}
          {!recording ? (
            <>
              <button class="key quiet" onClick={() => setSheet('check')} disabled={micState !== 'open'}>
                <CheckIcon />
                {t.studio.check}
              </button>
              {!call ? (
                <button class="key quiet" aria-pressed={ep.video} onClick={toggleVideo}>
                  <CamIcon off={!ep.video} />
                  {t.studio.video}
                </button>
              ) : null}
              {call ? (
                <button class="key quiet" onClick={() => setSheet('session')}>
                  <PeopleIcon />
                  {t.session.people}
                  {sess ? <span class="n">{sess.room.peers.value.filter((x) => x.open).length + 1}</span> : null}
                </button>
              ) : null}
              {takes ? (
                <button class="key quiet" onClick={() => setSheet('save')}>
                  <SaveIcon />
                  {t.save.button}
                </button>
              ) : null}
              <button class="key quiet" onClick={() => setSheet('settings')}>
                <GearIcon />
                {t.common.settings}
              </button>
              {call && sess ? (
                <button class="key quiet leavekey" onClick={async () => (await ask(t.session.endAsk, t.session.end)) && closeSession()}>
                  <LeaveIcon />
                  {t.session.leave}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </div>

      {sheet === 'mode' ? <ModeSheet ep={ep} onPick={setMode} onClose={ep.mode ? () => setSheet(null) : undefined} /> : null}
      {sheet === 'settings' ? <SettingsSheet ep={ep} onClose={() => setSheet(null)} onMode={() => setSheet('mode')} onVideo={setVideo} /> : null}
      {sheet === 'check' ? <CheckSheet ep={ep} voices={local} onClose={() => setSheet(null)} onJoint={() => (setSheet(null), useJoint())} /> : null}
      {sheet === 'session' ? <SessionSheet onClose={() => setSheet(null)} /> : null}
      {sheet === 'save' ? <SaveSheet ep={ep} onClose={() => setSheet(null)} /> : null}
      {justDone && !recording && ep.takes.some((k) => k.id === justDone) ? (
        <TakeDone take={hostTake(ep, justDone)!} folder={epFolder(ep)} editor onRemove={() => removeTakes(ep, [justDone], hostDropTake)} onClose={() => setJustDone(null)} />
      ) : null}
      {signVoice ? (
        <SignSheet
          voice={signVoice}
          index={ep.voices.indexOf(signVoice)}
          second={!!signVoice.joint}
          onClose={() => setSigning(null)}
          onSave={(r) => {
            update((e) => {
              const v = e.voices.find((x) => x.id === signVoice.id)!;
              v.name = r.name;
              v.name2 = r.name2;
              v.ink = r.ink.length ? r.ink : undefined;
            }, true);
            if (signVoice === local[0] && r.name) setPrefs({ name: r.name });
            setSigning(null);
          }}
        />
      ) : null}
    </div>
  );
}

const PICS: Record<string, preact.JSX.Element> = {
  solo: (
    <svg viewBox="0 0 64 44" aria-hidden="true">
      <path d="M4 22h12l3-9 4 18 4-13 3 7 3-3h27" />
    </svg>
  ),
  joint: (
    <svg viewBox="0 0 64 44" aria-hidden="true">
      <circle cx="7" cy="12" r="3" />
      <circle cx="7" cy="32" r="3" />
      <path d="M10 12c8 0 8 10 16 10M10 32c8 0 8-10 16-10h6l3-8 4 16 3-8h18" />
    </svg>
  ),
  session: (
    <svg viewBox="0 0 64 44" aria-hidden="true">
      <circle cx="7" cy="12" r="3" />
      <circle cx="7" cy="32" r="3" />
      <path d="M10 12h10l3-6 4 12 3-6h30M10 32h22l3-6 4 12 3-6h18" />
    </svg>
  ),
};
function ModeSheet({ ep, onPick, onClose }: { ep: Episode; onPick: (m: Mode, video: boolean, micOn: boolean) => void; onClose?: () => void }) {
  const t = T.value;
  const fresh = !ep.mode;
  // a new episode starts on the most common answer and on what was chosen last time
  const [mode, setMode] = useState<Mode | null>(ep.mode ?? 'solo');
  const [video, setVideo] = useState(fresh ? prefs.value.autoCam : ep.video);
  const [micOn, setMicOn] = useState(fresh ? prefs.value.autoMic : mic.state.value === 'open');
  // in a session the camera is also part of the call. it is recorded like in every other way of recording
  const [callCam, setCallCam] = useState(prefs.value.cam);
  const [camTouched, setCamTouched] = useState(false);
  const session = mode === 'session';
  const camOn = session ? callCam : video;
  const pick = () => {
    if (!mode) return;
    setPrefs({ autoMic: micOn, ...(session ? { cam: callCam } : { autoCam: video }) });
    // the switch means the same everywhere: the camera is on and each take keeps its video.
    // with the host's camera off, a session still records the cameras of the guests unless that was turned off in the settings
    // a session that is only looked at again keeps what its settings say
    const same = ep.mode === 'session' && !camTouched;
    onPick(mode, session ? (same ? ep.video : callCam || !ep.videoOff) : video, micOn);
  };
  const opts: [Mode, string, string][] = [
    ['solo', t.mode.solo, t.mode.soloHint],
    ['joint', t.mode.joint, t.mode.jointHint],
    ['session', t.mode.session, t.mode.sessionHint],
  ];
  const picked = mode === 'split' ? 'joint' : mode;
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="mode-h" onClick={(e) => e.target === e.currentTarget && onClose?.()}>
      <div class="sheet">
        <h2 id="mode-h" class="title">
          {t.mode.title}
        </h2>
        <div class="modes">
          {opts.map(([m, name, hint]) => (
            <button key={m} class="mode" aria-pressed={picked === m} onClick={() => setMode(m === 'joint' && ep.mode === 'split' ? 'split' : m)}>
              {PICS[m]}
              <b>{name}</b>
              <span class="muted">{hint}</span>
            </button>
          ))}
        </div>
        <div class="startwith" role="group" aria-labelledby="sw-h">
          <h3 id="sw-h" class="legend">
            {t.setup.startWith}
          </h3>
          <button class="toggle" role="switch" aria-checked={micOn} onClick={() => setMicOn(!micOn)}>
            <span class="sw" />
            <span class="txt">
              <span>{t.setup.mic}</span>
              <small>{t.setup.micHint}</small>
            </span>
          </button>
          <button class="toggle" role="switch" aria-checked={camOn} onClick={() => (setCamTouched(true), session ? setCallCam(!callCam) : setVideo(!video))}>
            <span class="sw" />
            <span class="txt">
              <span>{t.setup.cam}</span>
              <small>{session ? t.setup.camCallHint : t.setup.camHint}</small>
            </span>
          </button>
          <DriveSwitch />
        </div>
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          {onClose ? (
            <button class="key quiet" onClick={onClose}>
              {t.common.cancel}
            </button>
          ) : null}
          <button class="key solid big" disabled={!mode} onClick={pick}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

function SettingsSheet({ ep, onClose, onMode, onVideo }: { ep: Episode; onClose: () => void; onMode: () => void; onVideo: (on: boolean) => void }) {
  const t = T.value;
  const p = prefs.value;
  const devs = mic.devices.value;
  const inputs = devs.filter((d) => d.kind === 'audioinput' && d.deviceId);
  const cams = devs.filter((d) => d.kind === 'videoinput' && d.deviceId);
  const reopen = (patch: Partial<typeof p>) => {
    setPrefs(patch);
    if (mic.state.value === 'open') openMicFor(current.value!);
  };
  const last = ep.takes[ep.takes.length - 1];
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="set-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet wide settings">
        <h2 id="set-h" class="title">
          {t.common.settings}
        </h2>
        <div class="set-cols">
          <div class="set-col">
        <h3 class="legend set-h">{t.studio.audioSet}</h3>
        <label class="field">
          <span class="legend">{t.studio.input}</span>
          <select value={p.deviceId ?? ''} onChange={(e) => reopen({ deviceId: (e.target as HTMLSelectElement).value || undefined })}>
            <option value="">{t.studio.defaultInput}</option>
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || d.deviceId.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        {ep.mode !== 'session' ? (
          <button class="toggle" role="switch" aria-checked={p.clean} onClick={() => reopen({ clean: !p.clean })}>
            <span class="sw" />
            <span class="txt">
              <span>{t.studio.clean}</span>
              <small>{t.studio.cleanHint}</small>
            </span>
          </button>
        ) : null}
        <h3 class="legend set-h">{t.studio.videoSet}</h3>
        <button class="toggle" role="switch" aria-checked={ep.video} onClick={() => onVideo(!ep.video)}>
          <span class="sw" />
          <span class="txt">
            <span>{t.mode.video}</span>
            <small>{t.mode.videoHint}</small>
          </span>
        </button>
        <button class="toggle" role="switch" aria-checked={p.mirror} onClick={() => setPrefs({ mirror: !p.mirror })}>
          <span class="sw" />
          <span class="txt">
            <span>{t.studio.mirror}</span>
            <small>{t.studio.mirrorHint}</small>
          </span>
        </button>
        <FxPicker />
        <DriveSwitch />
        {ep.video || ep.mode === 'session' ? (
          <div class="row" style={{ alignItems: 'end' }}>
            <label class="field" style={{ flex: '2 1 200px' }}>
              <span class="legend">{t.studio.camera}</span>
              <select value={p.cameraId ?? ''} onChange={(e) => reopen({ cameraId: (e.target as HTMLSelectElement).value || undefined })}>
                <option value="">{t.studio.defaultInput}</option>
                {cams.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            <label class="field" style={{ flex: '1 1 120px' }}>
              <span class="legend">{t.studio.quality}</span>
              <select value={String(p.quality)} onChange={(e) => reopen({ quality: Number((e.target as HTMLSelectElement).value) as VideoQuality })}>
                <option value="720">720p</option>
                <option value="1080">1080p</option>
                <option value="2160">4K</option>
              </select>
            </label>
          </div>
        ) : null}
        {ep.mode === 'session' ? (
          <button
            class="toggle"
            role="switch"
            aria-checked={ep.headphones}
            onClick={() => {
              update((e) => (e.headphones = !e.headphones), true);
              if (mic.state.value === 'open') openMicFor(current.value!);
            }}
          >
            <span class="sw" />
            <span class="txt">
              <span>{t.studio.headphones}</span>
              <small>{t.studio.headphonesHint}</small>
            </span>
          </button>
        ) : null}
          </div>
          <div class="set-col">
        <h3 class="legend set-h">{t.studio.recSet}</h3>
        <button class="toggle" role="switch" aria-checked={p.countdown} onClick={() => setPrefs({ countdown: !p.countdown })}>
          <span class="sw" />
          <span class="txt">
            <span>{t.studio.countdown}</span>
            <small>{t.studio.countdownHint}</small>
          </span>
        </button>
        <button class="toggle" role="switch" aria-checked={p.promptAuto} onClick={() => setPrefs({ promptAuto: !p.promptAuto })}>
          <span class="sw" />
          <span class="txt">
            <span>{t.studio.promptAuto}</span>
          </span>
        </button>
        <h3 class="legend set-h">{t.studio.appSet}</h3>
        <label class="field">
          <span class="legend">{t.studio.language}</span>
          <select value={lang.value} onChange={(e) => setLang((e.target as HTMLSelectElement).value as Lang)}>
            {LANGS.map(([k, n]) => (
              <option key={k} value={k}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label class="field">
          <span class="legend">{t.studio.theme}</span>
          <select value={theme.value} onChange={(e) => setTheme((e.target as HTMLSelectElement).value as Theme)}>
            <option value="auto">{t.studio.themeAuto}</option>
            <option value="light">{t.studio.themeLight}</option>
            <option value="dark">{t.studio.themeDark}</option>
          </select>
        </label>
          </div>
        </div>
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <div class="row">
            <button class="key" onClick={onMode}>
              {t.mode.change}
            </button>
            {last ? (
              <button
                class="key quiet"
                onClick={async () => {
                  if (!(await ask(t.studio.discardAsk, t.common.remove))) return;
                  update((e) => {
                    e.takes.pop();
                    // cuts that lay in the take that went, or reached into it, go or end with what is left
                    const len = total(e);
                    e.cuts = e.cuts.filter((c) => c.from < len - 0.005).map((c) => (c.to > len ? { ...c, to: len } : c));
                  }, true);
                  hostDropTake(last.id);
                  await store.remove(`ep/${ep.id}/${last.id}`);
                }}
              >
                {t.studio.discard}
              </button>
            ) : null}
          </div>
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

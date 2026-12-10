import { useEffect, useRef, useState } from 'preact/hooks';
import { Rail, railOpen } from '../ui/Rail';
import { tour } from '../ui/Tour';
import { MicIcon, PublishIcon, ScissorsIcon, ScriptIcon } from '../ui/icons';
import { T, lang } from '../i18n';
import { dropBlank, episodes, newEpisode, ready, removeEpisode } from '../lib/state';
import { go, onLink } from '../lib/router';
import { closeSession, host } from '../session/hostui';
import { store } from '../lib/storage';
import { bytes, day, tc } from '../lib/format';
import { total } from '../lib/timeline';
import { ask } from '../ui/Ask';
import { PlusIcon } from '../ui/icons';
import { voiceColor } from '../lib/colors';
import { loadPeaks, rows } from '../lib/tracks';
import type { Episode } from '../lib/types';

export function Home() {
  const t = T.value;
  const list = episodes.value;
  const [usage, setUsage] = useState<{ used: number; free: number } | null>(null);
  const [ok, setOk] = useState(true);
  useEffect(() => {
    store.ok().then(setOk);
    Promise.all([store.usage('ep'), navigator.storage?.estimate?.() ?? Promise.resolve({} as StorageEstimate)]).then(([used, est]) => setUsage({ used, free: Math.max(0, (est.quota ?? 0) - (est.usage ?? 0)) }));
  }, [list.length]);
  // an episode that was opened and left without anything in it does not stay on the list
  useEffect(() => void dropBlank(), []);
  const creating = useRef(false);
  const standalone = matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone;
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // a call belongs to its episode. going to another one ends it, so ask first
  const leaveCall = async (next: string | null) => {
    const h = host.value;
    if (!h || h.epId === next) return true;
    if (!(await ask(t.call.endSwitch, t.session.end))) return false;
    closeSession();
    return true;
  };
  const open = (ev: MouseEvent, id: string) => {
    if (!host.value || host.value.epId === id) return onLink(ev);
    const href = (ev.currentTarget as HTMLAnchorElement).getAttribute('href')!;
    ev.preventDefault();
    leaveCall(id).then((ok) => ok && go(href));
  };
  const create = async () => {
    // one tap, one episode. the library goes away once it is made, so the guard is only lifted when nothing was
    if (creating.current) return;
    creating.current = true;
    try {
      if (!(await leaveCall(null))) return void (creating.current = false);
      const e = await newEpisode('');
      go(`/e/${e.id}/record`);
    } catch {
      creating.current = false;
    }
  };
  const all = list.reduce((acc, e) => acc + total(e), 0);
  const STEPS = [
    ['guion', <ScriptIcon />],
    ['grabar', <MicIcon />],
    ['montar', <ScissorsIcon />],
    ['publicar', <PublishIcon />],
  ] as const;
  return (
    <div class={`shell railed home${railOpen() ? ' rail-open' : ''}`}>
      <a class="skip" href="#main">
        {t.skip}
      </a>
      <Rail />
      <header class="top">
        <div class="brand">
          <span class="wordmark">Parola</span>
        </div>
        <div class="right narrow-only">
          <button class="key quiet" onClick={() => (tour.value = true)}>
            {t.nav.tutorial}
          </button>
          {/* the check takes the microphone and the camera. a call that is running keeps them */}
          {host.value ? null : (
            <a class="key quiet" href="/check" onClick={onLink}>
              {t.home.test}
            </a>
          )}
        </div>
      </header>
      <main id="main" class="library scroll pad-x" tabIndex={-1}>
        <div class="lib-head">
          <div class="lib-ttl">
            <h1 class="title">{t.home.library}</h1>
            <p class="legend data lib-sum">
              {[list.length ? t.lib.episodes(list.length) : '', all ? t.lib.recorded(tc(all, all >= 3600)) : '', usage ? t.lib.space(bytes(usage.used, lang.value), bytes(usage.free, lang.value)) : ''].filter(Boolean).join(' · ')}
            </p>
          </div>
          <button class="key solid big" onClick={create} disabled={!ok}>
            <PlusIcon />
            {t.home.new}
          </button>
        </div>
        {!ok ? <p class="notice measure">{t.home.noStore}</p> : null}
        {ready.value && !list.length ? (
          <div class="lib-empty">
            <div class="lib-empty-head">
              <p class="title">{t.home.empty}</p>
              <button class="key" onClick={() => (tour.value = true)}>
                {t.lib.openTour}
              </button>
            </div>
            <ol class="steps" aria-label={t.home.howTitle}>
              {STEPS.map(([st, icon], i) => (
                <li key={st} style={{ '--vc': voiceColor(i) }}>
                  <span class="step-ico" aria-hidden="true">
                    {icon}
                  </span>
                  <b>
                    <span class="data">{i + 1}</span> {t.stages[st]}
                  </b>
                  <span class="muted">{t.home.steps[st]}</span>
                </li>
              ))}
            </ol>
          </div>
        ) : null}
        <section aria-label={t.home.episodes} hidden={ready.value && !list.length}>
          <ul class="eps">
            {list.map((e) => {
              const d = total(e);
              const name = e.title || t.common.untitled;
              const video = e.takes.some((tk) => tk.videos.length);
              const facts = [
                e.mode ? t.lib.modes[e.mode] : '',
                e.voices.length > 1 ? t.lib.voices(e.voices.length) : '',
                video ? t.lib.video : '',
                e.cards.length ? t.lib.cards(e.cards.length) : '',
                e.docs?.length ? t.lib.docs(e.docs.length) : '',
                e.cuts.length ? t.lib.cuts(e.cuts.length) : '',
                e.goal ? t.lib.goal(e.goal) : '',
              ].filter(Boolean);
              return (
                <li key={e.id}>
                  <a href={`/e/${e.id}/${d ? 'edit' : 'record'}`} onClick={(ev) => open(ev, e.id)}>
                    <span class="ep-title">{name}</span>
                    <span class="legend data">
                      {day(e.createdAt, lang.value)} · {d ? `${tc(d, d >= 3600)} · ${t.home.takes(e.takes.length)}` : t.lib.notYet}
                      <EpisodeSize id={e.id} takes={e.takes.length} />
                    </span>
                  </a>
                  {facts.length ? (
                    <ul class="ep-facts" aria-label={name}>
                      {facts.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  ) : null}
                  <EpisodeWave ep={e} />
                  {host.value?.epId === e.id ? (
                    // the call is recording into this one. it is not deleted from under the call
                    <span class="live-chip" title={t.lib.inCallHint}>
                      <span class="dot" aria-hidden="true" />
                      {t.lib.inCall}
                    </span>
                  ) : (
                    <button class="key quiet" onClick={async () => (await ask(t.home.removeAsk(name), t.common.remove)) && removeEpisode(e.id)} aria-label={`${t.common.remove} ${name}`}>
                      {t.common.remove}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
        {ios && !standalone ? <p class="legend data foot-note">{t.home.install}</p> : null}
        <p class="legal">
          <a href="/privacy">Privacy</a>
          <a href="/terms">Terms</a>
        </p>
      </main>
    </div>
  );
}

/** what the episode weighs on this device */
function EpisodeSize({ id, takes }: { id: string; takes: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    store.usage(`ep/${id}`).then((b) => live && setN(b));
    return () => {
      live = false;
    };
  }, [id, takes]);
  return n ? <> · {bytes(n, lang.value)}</> : null;
}

/** the episode as it sounds: one line per voice, drawn from what was recorded */
function EpisodeWave({ ep }: { ep: Episode }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const len = total(ep);
  useEffect(() => {
    let live = true;
    const c = cv.current;
    if (!c) return;
    const draw = async () => {
      const rs = rows(ep);
      const peaks = len ? await Promise.all(rs.map((r) => loadPeaks(r, len))) : [];
      if (!live) return;
      const d = Math.min(2, devicePixelRatio || 1);
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (!w || !h) return;
      c.width = Math.round(w * d);
      c.height = Math.round(h * d);
      const g = c.getContext('2d')!;
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, h);
      const css = getComputedStyle(c);
      const lanes = Math.max(1, peaks.length);
      const lh = h / lanes;
      const STEP = 3;
      const cols = Math.floor(w / STEP);
      for (let k = 0; k < lanes; k++) {
        const mid = Math.round(k * lh + lh / 2) + 0.5;
        g.fillStyle = css.getPropertyValue('--raya').trim() || css.color;
        g.fillRect(0, mid - 0.5, w, 1);
        const p = peaks[k]?.peak;
        if (!p) continue;
        g.fillStyle = voiceColor(rs[k].index);
        const per = p.length / cols;
        for (let i = 0; i < cols; i++) {
          let m = 0;
          for (let j = Math.floor(i * per); j < Math.floor((i + 1) * per); j++) if (p[j] > m) m = p[j];
          const v = Math.pow(m / 255, 2.4);
          const y = Math.max(0.5, v * (lh / 2 - 1.5));
          g.fillRect(i * STEP, mid - y, 2, y * 2);
        }
      }
    };
    draw();
    const ro = new ResizeObserver(() => draw());
    ro.observe(c);
    return () => {
      live = false;
      ro.disconnect();
    };
  }, [ep.id, len, ep.takes.length]);
  return <canvas ref={cv} class="ep-wave" aria-hidden="true" />;
}

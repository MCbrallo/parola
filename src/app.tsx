import { useEffect, useState } from 'preact/hooks';
import { Rail, railOpen } from './ui/Rail';
import { T } from './i18n';
import { go, guard, onLink, path } from './lib/router';
import { current, openEpisode, ready } from './lib/state';
import { recState, currentJob } from './lib/recorder';
import { savedBytes } from './lib/storage';
import { bytes } from './lib/format';
import { lang } from './i18n';
import { Home } from './stages/Home';
import { Guion } from './stages/Guion';
import { Grabar } from './stages/Grabar';
import { Montar } from './stages/Montar';
import { Publicar } from './stages/Publicar';
import { Join } from './session/Join';
import { Prueba } from './stages/Prueba';
import { closeSession, host, hostSaved } from './session/hostui';
import { ask } from './ui/Ask';
import { StoreBanner } from './ui/SaveSheet';

import { LibraryIcon, MicIcon, PublishIcon, ScissorsIcon, ScriptIcon } from './ui/icons';

// the back gesture must not walk out of a take
guard.stay = () => recState.value !== 'idle';
// a call belongs to its episode. back or forward into another one would end it for everyone, so it is asked first
guard.ask = (to) => {
  const h = host.value;
  const m = to.match(/^\/e\/([^/]+)/);
  if (!h || !m || m[1] === h.epId) return null;
  return ask(T.value.call.endSwitch, T.value.session.end).then((ok) => {
    if (ok) closeSession();
    return ok;
  });
};

const STAGES = ['guion', 'grabar', 'montar', 'publicar'] as const;
const RAIL = [<ScriptIcon />, <MicIcon />, <ScissorsIcon />, <PublishIcon />];
const SLUGS = ['script', 'record', 'edit', 'publish'];
type Stage = (typeof STAGES)[number];

export function App() {
  const p = path.value;
  let m: RegExpMatchArray | null;
  if ((m = p.match(/^\/e\/([^/]+)\/(script|record|edit|publish)\/?$/))) return <EpisodeShell id={m[1]} stage={STAGES[SLUGS.indexOf(m[2])]} />;
  if ((m = p.match(/^\/join\/([A-Za-z0-9-]+)\/?$/))) return <Join code={m[1]} />;
  if (p.startsWith('/check')) return <Prueba />;
  // an episode address without a stage, or with one that does not exist, goes to a real one. anything else is the library
  if ((m = p.match(/^\/e\/([^/]+)/))) return <Go to={`/e/${m[1]}/record`} />;
  if (p !== '/' && p !== '/index.html') return <Go to="/" />;
  return <Home />;
}
function Go({ to }: { to: string }) {
  useEffect(() => go(to, true), [to]);
  return <div class="shell" />;
}

function Saved() {
  const t = T.value;
  const ep = current.value;
  const [open, setOpen] = useState(false);
  if (!ep) return null;
  const live = savedBytes.value;
  const job = currentJob();
  const recording = recState.value !== 'idle';
  let n = 0;
  for (const tk of ep.takes) {
    const running = recording && job?.takeId === tk.id;
    for (const tr of tk.tracks) n += tr.complete && !running ? tr.samples * 2 : live[tr.file] ?? 0;
    for (const v of tk.videos) n += v.complete && !running ? v.bytes : live[v.file] ?? 0;
  }
  const remote = hostSaved();
  const what = recording ? t.saved.writing : n ? t.saved.here : t.saved.nothing;
  return (
    <>
      <button class={`saved data${recording ? ' writing' : n ? ' has' : ''}${n ? ' sized' : ''}`} onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={n ? `${what} · ${bytes(n, lang.value)}` : what}>
        <span class="dot" aria-hidden="true" />
        <span class="saved-what">{what}</span>
        {n ? <span class="saved-n">{bytes(n, lang.value)}</span> : null}
      </button>
      {open ? (
        <div class="veil" role="dialog" aria-modal="true" aria-labelledby="sv-h" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div class="sheet">
            <h2 id="sv-h" class="title">
              {t.saved.here}
            </h2>
            <p class="data title">
              {bytes(n, lang.value)}
            </p>
            <p class="measure">{t.saved.explain}</p>
            {remote.map((r) => (
              <p key={r.name} class="measure">
                <b>{r.name}.</b> {r.text}
              </p>
            ))}
            <p class="muted measure">{t.studio.background}</p>
            <div class="row" style={{ justifyContent: 'flex-end' }}>
              <button class="key solid big" onClick={() => setOpen(false)}>
                {t.common.done}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function EpisodeShell({ id, stage }: { id: string; stage: Stage }) {
  const t = T.value;
  const ep = current.value;
  useEffect(() => {
    if (!ready.value) return;
    openEpisode(id).then((e) => !e && go('/', true));
  }, [id, ready.value]);
  if (!ep || ep.id !== id) return <div class="shell" />;
  const busy = recState.value !== 'idle';
  return (
    <div class={`shell railed${railOpen() ? ' rail-open' : ''}`}>
      <a class="skip" href="#main">
        {t.skip}
      </a>
      <Rail id={id} stage={stage} busy={busy} />
      <header class="top">
        <div class="brand">
          <span class="ep">{ep.title || t.common.untitled}</span>
        </div>
        <div class="right">
          <Saved />
        </div>
      </header>
      <main id="main" tabIndex={-1}>
        {stage === 'guion' ? <Guion /> : stage === 'grabar' ? <Grabar /> : stage === 'montar' ? <Montar /> : <Publicar />}
      </main>
      {/* the studio shows it among its own notices. everywhere else it floats on top */}
      {stage !== 'grabar' ? (
        <div class="floatnote">
          <StoreBanner />
        </div>
      ) : null}
    </div>
  );
}

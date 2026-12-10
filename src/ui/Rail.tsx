import { T } from '../i18n';
import { onLink } from '../lib/router';
import { prefs, setPrefs } from '../lib/prefs';
import { host } from '../session/hostui';
import { tour } from './Tour';
import { CheckIcon, HelpIcon, LibraryIcon, MenuIcon, MicIcon, PublishIcon, ScissorsIcon, ScriptIcon } from './icons';

const STAGES = ['guion', 'grabar', 'montar', 'publicar'] as const;
const SLUGS = ['script', 'record', 'edit', 'publish'];
const ICONS = [<ScriptIcon />, <MicIcon />, <ScissorsIcon />, <PublishIcon />];
/** unset, the menu shows its names only where the screen has room to spare */
export const railOpen = () => prefs.value.rail ?? (typeof innerWidth === 'number' && innerWidth >= 1280);

/** the side menu. folded it is a column of icons, unfolded each one has its name beside it */
export function Rail({ id, stage, busy }: { id?: string; stage?: string; busy?: boolean }) {
  const t = T.value;
  const open = railOpen();
  const stop = (e: MouseEvent, off?: boolean) => (off ? e.preventDefault() : onLink(e));
  return (
    <nav class={`rail${open ? ' open' : ''}`} aria-label="Parola">
      <div class="rail-head">
        <button class="rail-toggle" aria-expanded={open} aria-label={open ? t.nav.collapse : t.nav.expand} onClick={() => setPrefs({ rail: !open })}>
          <MenuIcon />
        </button>
        <a class="wordmark" href="/" onClick={(e) => stop(e, busy)} aria-disabled={busy ? 'true' : undefined}>
          Parola
        </a>
      </div>
      <a class="rail-item" href="/" title={t.home.library} aria-current={!id ? 'page' : undefined} aria-disabled={busy ? 'true' : undefined} onClick={(e) => stop(e, busy)}>
        <LibraryIcon />
        <span class="lbl">{t.home.library}</span>
      </a>
      {id
        ? STAGES.map((s, i) => (
            <a key={s} class="rail-item stage" href={`/e/${id}/${SLUGS[i]}`} title={t.stages[s]} aria-current={s === stage ? 'page' : undefined} aria-disabled={busy && s !== stage ? 'true' : undefined} onClick={(e) => stop(e, busy && s !== stage)}>
              {ICONS[i]}
              <span class="lbl">{t.stages[s]}</span>
            </a>
          ))
        : null}
      <span class="rail-gap" />
      <button class="rail-item util" title={t.nav.tutorial} disabled={busy} onClick={() => (tour.value = true)}>
        <HelpIcon />
        <span class="lbl">{t.nav.tutorial}</span>
      </button>
      {/* the check takes the microphone and the camera. a call that is running keeps them */}
      {host.value || id ? null : (
        <a class="rail-item util" href="/check" title={t.home.test} onClick={onLink}>
          <CheckIcon />
          <span class="lbl">{t.home.test}</span>
        </a>
      )}
    </nav>
  );
}

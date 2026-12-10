import { useEffect, useRef, useState } from 'preact/hooks';
import { T } from '../i18n';
import { prefs, setPrefs } from '../lib/prefs';
import { tc } from '../lib/format';
import type { Card, Doc } from '../lib/types';
import { DocPager, ZOOM_MAX } from './Docs';
import { PlusIcon } from './icons';

/** the time already used against the time wanted, in seconds */
export interface Coach {
  goal: number;
  spent: number;
  running: boolean;
}
export const coachState = (c: Coach) => {
  const left = c.goal - c.spent;
  return left < 0 ? 'over' : left <= Math.max(60, c.goal * 0.15) ? 'warn' : 'ok';
};
/** how far the reading is from where the clock says it should be. null when it is close enough */
function pace(c: Coach, read: number): number | null {
  if (!c.running || read < 0.04 || read > 0.98) return null;
  const diff = c.spent - read * c.goal;
  return Math.abs(diff) > Math.max(30, c.goal * 0.08) ? diff : 0;
}

interface Props {
  cards: Card[];
  docs?: Doc[];
  running: boolean;
  focus: boolean;
  coach?: Coach;
  /** the host can bring a PDF or a PowerPoint in from here */
  onAddDoc?: () => void;
  onFocus: (f: boolean) => void;
  onClose: () => void;
}
export function Prompter({ cards, docs = [], running, focus, coach, onAddDoc, onFocus, onClose }: Props) {
  const t = T.value;
  const p = prefs.value;
  const box = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [tab, setTab] = useState<string>(cards.length || !docs.length ? 'script' : docs[0].id);
  const [pages, setPages] = useState<Record<string, number>>({});
  // how far each PDF is enlarged. the size slider is its zoom while a PDF is open
  const [zooms, setZooms] = useState<Record<string, number>>({});
  const read = useRef(0);
  /** how far the script was scrolled. a look at a document and back finds it where it was */
  const top = useRef(0);
  const speed = useRef(p.promptSpeed);
  speed.current = p.promptSpeed;
  const doc = docs.find((d) => d.id === tab);
  const onScript = !doc;

  // a document that was just added comes to the front
  const count = useRef(docs.length);
  useEffect(() => {
    if (docs.length > count.current) setTab(docs[docs.length - 1].id);
    count.current = docs.length;
  }, [docs.length]);
  useEffect(() => {
    if (running && p.promptAuto) setMoving(true);
    if (!running) setMoving(false);
  }, [running]);
  // the card under the reading line is the one being said. the rest steps back
  const mark = () => {
    const el = box.current;
    if (!el) return;
    const line = el.scrollTop + el.clientHeight * 0.3 + prefs.value.promptSize * 0.9;
    let now: Element | null = null;
    for (const c of Array.from(el.children)) {
      if ((c as HTMLElement).offsetTop <= line + 4) now = c;
      c.classList.remove('now');
    }
    (now ?? el.firstElementChild)?.classList.add('now');
    const room = el.scrollHeight - el.clientHeight;
    read.current = room > 0 ? Math.min(1, el.scrollTop / room) : 0;
    top.current = el.scrollTop;
  };
  useEffect(() => {
    // the text is made again when its tab comes back, at the top. put it where the reader left it
    if (box.current && top.current && box.current.scrollTop !== top.current) box.current.scrollTop = top.current;
    mark();
  }, [cards, tab, p.promptSize]);
  useEffect(() => {
    if (!moving || !onScript) return;
    let raf = 0;
    let last = performance.now();
    let pos = box.current?.scrollTop ?? 0;
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const el = box.current;
      if (!el) return;
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // follow the hand if the reader scrolled
      if (Math.abs(el.scrollTop - pos) > 4) pos = el.scrollTop;
      pos += speed.current * dt;
      el.scrollTop = pos;
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [moving, onScript]);

  const state = coach ? coachState(coach) : 'ok';
  const left = coach ? coach.goal - coach.spent : 0;
  const drift = coach && onScript && cards.length ? pace(coach, read.current) : null;
  return (
    <section class={`prompter${focus ? ' focused' : ''}`} aria-label={t.studio.script}>
      {docs.length || coach || onAddDoc ? (
        <div class="phead">
          {docs.length || onAddDoc ? (
            <div class="ptabs" role="tablist">
              <button role="tab" aria-selected={onScript} class="ptab" onClick={() => setTab('script')}>
                {t.docs.cards}
              </button>
              {docs.map((d) => (
                <button key={d.id} role="tab" aria-selected={tab === d.id} class="ptab" onClick={() => setTab(d.id)}>
                  {d.name}
                </button>
              ))}
              {onAddDoc && !running ? (
                <button class="ptab add" onClick={onAddDoc}>
                  <PlusIcon />
                  {t.docs.add.replace(/^\S+\s/, '')}
                </button>
              ) : null}
            </div>
          ) : null}
          {coach ? (
            <div class={`pcoach ${state}`} role="status">
              <b class="data">{left >= 0 ? t.goal.left(tc(left, false)) : t.goal.over(tc(-left, false))}</b>
              {drift !== null ? <span>{drift === 0 ? t.goal.onPace : drift > 0 ? t.goal.behind(tc(drift, false)) : t.goal.ahead(tc(-drift, false))}</span> : null}
              <i style={{ transform: `scaleX(${Math.min(1, coach.spent / coach.goal)})` }} />
            </div>
          ) : null}
        </div>
      ) : null}
      {doc ? (
        <DocPager doc={doc} page={pages[doc.id] ?? 0} onPage={(n) => setPages({ ...pages, [doc.id]: n })} size={p.promptSize} zoom={zooms[doc.id] ?? 1} onZoom={(z) => setZooms((all) => ({ ...all, [doc.id]: z }))} />
      ) : (
        <div class="ptext">
          <div class="text" ref={box} style={{ '--ps': p.promptSize }} tabIndex={0} onScroll={mark}>
            {cards.length ? (
              cards.map((c) => (
                <p key={c.id}>
                  {c.kind !== 'say' ? <span class="k">{t.guion.kind[c.kind]}</span> : null}
                  {c.text}
                </p>
              ))
            ) : (
              <p class="muted">{t.prompter.empty}</p>
            )}
          </div>
          {cards.length ? <i class="readline" aria-hidden="true" /> : null}
        </div>
      )}
      {/* two groups, so the bar breaks between them and never in the middle of one */}
      <div class="ctl">
        {onScript || !focus ? (
          <div class="ctl-move">
            {onScript ? (
              <button class="key" aria-pressed={moving} onClick={() => setMoving(!moving)} disabled={!cards.length}>
                {moving ? t.prompter.pause : t.prompter.play}
              </button>
            ) : null}
            {!focus && onScript ? (
              <label>
                <span class="legend">{t.prompter.speed}</span>
                <input type="range" min="8" max="110" value={p.promptSpeed} onInput={(e) => setPrefs({ promptSpeed: Number((e.target as HTMLInputElement).value) })} />
              </label>
            ) : null}
            {!focus && doc?.kind === 'pdf' ? (
              <label>
                <span class="legend">{t.docs.zoom}</span>
                <input
                  type="range"
                  min="100"
                  max={ZOOM_MAX * 100}
                  step="5"
                  value={Math.round((zooms[doc.id] ?? 1) * 100)}
                  onInput={(e) => setZooms((all) => ({ ...all, [doc.id]: Number((e.target as HTMLInputElement).value) / 100 }))}
                />
              </label>
            ) : !focus ? (
              <label>
                <span class="legend">{t.prompter.size}</span>
                <input type="range" min="22" max="72" value={p.promptSize} onInput={(e) => setPrefs({ promptSize: Number((e.target as HTMLInputElement).value) })} />
              </label>
            ) : null}
          </div>
        ) : null}
        <div class="ctl-view">
          {!focus && onScript ? (
            <button class="key" aria-pressed={p.promptAuto} onClick={() => setPrefs({ promptAuto: !p.promptAuto })}>
              {t.prompter.auto}
            </button>
          ) : null}
          <button class="key" aria-pressed={focus} onClick={() => onFocus(!focus)}>
            {t.prompter.focus}
          </button>
          {!focus ? (
            <button class="key quiet" onClick={onClose}>
              {t.prompter.close}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}

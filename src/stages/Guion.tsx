import { useRef, useState } from 'preact/hooks';
import { T } from '../i18n';
import { current, update } from '../lib/state';
import { uid, type Card, type Doc } from '../lib/types';
import { docCards, dropDoc, readMinutes } from '../lib/docs';
import { ask } from '../ui/Ask';
import { DocPager, turnPage, useDocAdder } from '../ui/Docs';
import { PlusIcon } from '../ui/icons';
import { Auto } from '../ui/Auto';

const GOALS = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60, 90];

export function Guion() {
  const t = T.value;
  const ep = current.value!;
  const add = (kind: Card['kind']) => update((e) => e.cards.push({ id: uid(), kind, text: '' }), true);
  // by its id, never by its place. and the card that moves up under the finger is safe from the second tap of a double tap
  const removedAt = useRef(0);
  const removeCard = async (c: Card) => {
    if (Date.now() - removedAt.current < 500) return;
    if (c.text.trim() && !(await ask(t.guion.removeAsk, t.common.remove))) return;
    removedAt.current = Date.now();
    update((e) => (e.cards = e.cards.filter((x) => x.id !== c.id)), true);
  };
  const docs = ep.docs ?? [];
  const adder = useDocAdder();
  const { busy, msg, setMsg, setBusy } = adder;
  const [open, setOpen] = useState<Doc | null>(null);
  const [page, setPage] = useState(0);
  const [over, setOver] = useState(false);
  const drop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    adder.add(Array.from(e.dataTransfer?.files ?? []));
  };
  const toCards = async (d: Doc) => {
    setBusy(true);
    setMsg('');
    try {
      const cards = await docCards(d);
      if (cards.length) update((e) => e.cards.push(...cards), true);
      setMsg(cards.length ? t.docs.added(cards.length) : t.docs.noText);
    } catch {
      setMsg(t.docs.failed);
    }
    setBusy(false);
  };
  const removeDoc = async (d: Doc) => {
    if (!(await ask(`${t.common.remove} ${d.name}?`, t.common.remove))) return;
    update((e) => (e.docs = (e.docs ?? []).filter((x) => x.id !== d.id)), true);
    await dropDoc(d);
  };
  const reads = readMinutes(ep.cards);
  const move = (id: string, d: number) =>
    update((e) => {
      const i = e.cards.findIndex((x) => x.id === id);
      const j = i + d;
      if (i < 0 || j < 0 || j >= e.cards.length) return;
      [e.cards[i], e.cards[j]] = [e.cards[j], e.cards[i]];
    }, true);
  return (
    <>
    <div class="guion" onDragOver={(e) => (e.preventDefault(), setOver(true))} onDrop={drop}>
      <div class="scroll">
        <div class="col pad-x">
          <label class="field">
            <span class="legend">{t.guion.title}</span>
            <Auto oneLine class={`ep-name${ep.title.length > 56 ? ' longer' : ep.title.length > 30 ? ' long' : ''}`} value={ep.title} placeholder={t.common.untitled} maxLength={90} onInput={(v) => update((x) => (x.title = v))} />
          </label>
          <div class="goalrow">
            <label class="field">
              <span class="legend">{t.goal.label}</span>
              <select value={String(ep.goal ?? 0)} onChange={(e) => update((x) => (x.goal = Number((e.target as HTMLSelectElement).value) || undefined), true)}>
                <option value="0">{t.goal.none}</option>
                {GOALS.map((g) => (
                  <option key={g} value={g}>
                    {t.goal.minutes(g)}
                  </option>
                ))}
              </select>
            </label>
            <p class="muted">
              {t.goal.hint}
              {reads ? ` ${t.goal.reads(reads)}` : ''}
            </p>
          </div>
          <div>
            <h2 class="legend">{t.guion.cards}</h2>
            <p class="muted measure" style={{ marginTop: '4px' }}>
              {t.guion.cardsHint}
            </p>
          </div>
          {ep.cards.length ? (
            <ol class="cards">
              {ep.cards.map((c, i) => (
                <li key={c.id} class="card">
                  <span class="legend">{t.guion.kind[c.kind]}</span>
                  <Auto value={c.text} label={`${t.guion.kind[c.kind]} ${i + 1}`} placeholder={t.guion.placeholder[c.kind]} onInput={(v) =>
                      update((e) => {
                        const x = e.cards.find((k) => k.id === c.id);
                        if (x) x.text = v;
                      })
                    }
                  />
                  <div class="acts">
                    <button class="key quiet" onClick={() => move(c.id, -1)} disabled={i === 0} aria-label={`${t.guion.up} ${i + 1}`}>
                      ↑
                    </button>
                    <button class="key quiet" onClick={() => move(c.id, 1)} disabled={i === ep.cards.length - 1} aria-label={`${t.guion.down} ${i + 1}`}>
                      ↓
                    </button>
                    <button class="key quiet" onClick={() => removeCard(c)} aria-label={`${t.common.remove} ${i + 1}`}>
                      ×
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p class="muted">{t.guion.empty}</p>
          )}
          <div class="row">
            <button class="key" onClick={() => add('say')}>
              + {t.guion.add.say}
            </button>
            <button class="key" onClick={() => add('ask')}>
              + {t.guion.add.ask}
            </button>
            <button class="key" onClick={() => add('fact')}>
              + {t.guion.add.fact}
            </button>
            <button class="key" disabled={busy} onClick={() => adder.open()}>
              + {t.docs.add.replace(/^\S+\s/, '')}
            </button>
          </div>
        </div>
      </div>
      <div class="scroll">
        <div class="col pad-x">
          <div class="docs">
            <h2 class="legend">{t.docs.title}</h2>
            {docs.length ? (
              <ul class="doclist">
                {docs.map((d) => (
                  <li key={d.id}>
                    <button class="docname" onClick={() => (setPage(0), setOpen(d))} title={t.docs.open}>
                      <span class="dockind">{d.kind === 'pdf' ? 'PDF' : 'PPT'}</span>
                      <span class="docttl">
                        <b>{d.name}</b>
                        <small class="muted">{t.docs.pages(d.pages)}</small>
                      </span>
                    </button>
                    <button class="key quiet" disabled={busy} onClick={() => toCards(d)}>
                      {t.docs.toCards}
                    </button>
                    <button class="key quiet" onClick={() => removeDoc(d)} aria-label={`${t.common.remove} ${d.name}`}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            {adder.input}
            <button
              class={`dropzone${over ? ' over' : ''}`}
              disabled={busy}
              onClick={() => adder.open()}
              onDragOver={(e) => (e.preventDefault(), setOver(true))}
              onDragLeave={() => setOver(false)}
              onDrop={drop}
            >
              <span class="dropico" aria-hidden="true">
                <PlusIcon />
              </span>
              <b>{busy ? t.docs.loading : over ? t.call.dropNow : t.call.dropTitle}</b>
              <span class="muted">{t.call.dropLead}</span>
              <span class="key solid">{t.call.choose}</span>
            </button>
            <p class="muted docmsg" role="status" aria-live="polite">
              {msg || (docs.some((d) => d.kind === 'pptx') ? t.docs.pptNote : '')}
            </p>
          </div>
          <label class="field">
            <span class="legend">{t.guion.notes}</span>
            <textarea rows={7} value={ep.notes} placeholder={t.guion.notesHint} onInput={(e) => update((x) => (x.notes = (e.target as HTMLTextAreaElement).value))} />
          </label>
          <div>
            <h2 class="legend">{t.guion.todos}</h2>
            {ep.todos.map((td, i) => (
              <div key={td.id} class={'todo' + (td.done ? ' done' : '')}>
                <input type="checkbox" checked={td.done} aria-label={`${t.common.done}. ${td.text}`} onChange={() => update((e) => (e.todos[i].done = !e.todos[i].done), true)} />
                <input type="text" value={td.text} aria-label={t.guion.todoAdd} placeholder={t.guion.todoAdd} onInput={(e) => update((x) => (x.todos[i].text = (e.target as HTMLInputElement).value))} />
                <button class="key quiet" onClick={() => update((e) => (e.todos = e.todos.filter((x) => x.id !== td.id)), true)} aria-label={`${t.common.remove} ${td.text}`}>
                  ×
                </button>
              </div>
            ))}
            <button class="key" style={{ marginTop: '8px' }} onClick={() => update((e) => e.todos.push({ id: uid(), text: '', done: false }), true)}>
              + {t.guion.todoAdd}
            </button>
          </div>
          {ep.mode === 'session' ? <p class="muted">{t.guion.shared}</p> : null}
        </div>
      </div>
    </div>
      {open ? (
        <div class="veil" role="dialog" aria-modal="true" aria-labelledby="doc-h" onClick={(e) => e.target === e.currentTarget && setOpen(null)}>
          <div class="sheet docsheet" onKeyDown={(e) => turnPage(e, page, open.pages - 1, setPage)}>
            <div class="row" style={{ justifyContent: 'space-between' }}>
              <h2 id="doc-h" class="title">
                {open.name}
              </h2>
              <button class="key solid" onClick={() => setOpen(null)}>
                {t.common.done}
              </button>
            </div>
            <DocPager doc={open} page={page} onPage={setPage} size={26} />
          </div>
        </div>
      ) : null}
    </>
  );
}

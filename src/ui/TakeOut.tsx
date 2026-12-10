import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { T, lang } from '../i18n';
import { bytes, tc } from '../lib/format';
import { prefs, setPrefs } from '../lib/prefs';
import { clearDone, connectDrive, driveBlocked, inDrive, driveOn, driveProgress, driveQueue, driveReady, driveWho, forgetDrive, pumpDrive, warmDrive, type DriveItem } from '../lib/drive';
import { saveToDevice, saveToDrive, savedHere, type OutFile, type OutTake } from '../lib/outfiles';
import { ask } from './Ask';
import { CloudIcon, DeviceIcon, TrashIcon } from './icons';
import { mic } from '../lib/capture';
import { warmFx, type FxMode } from '../lib/effects';

const item = (f: OutFile): DriveItem | undefined => driveQueue.value.find((i) => i.src.path === f.path);
const pctOf = (list: (DriveItem | undefined)[]) => {
  const total = list.reduce((a, i) => a + (i?.total || 0), 0);
  const sent = list.reduce((a, i) => a + (i ? (i.state === 'done' ? i.total : i.sent) : 0), 0);
  return total ? Math.floor((sent / total) * 100) : 0;
};
/** where a group of files stands, for the words under a button */
function where(files: OutFile[]) {
  const ready = files.filter((f) => f.ready);
  const q = ready.map(item);
  return {
    ready,
    size: ready.reduce((a, f) => a + f.bytes, 0),
    here: ready.length > 0 && ready.every((f) => savedHere.value.has(f.path)),
    drive: ready.length > 0 && ready.every((f, k) => q[k]?.state === 'done' || inDrive.value.has(f.path)),
    going: q.some((i) => i && (i.state === 'wait' || i.state === 'up')),
    failed: q.some((i) => i?.state === 'fail'),
    pct: pctOf(q),
  };
}
/** asks Google first when it has to. called straight from the press, so its window may open */
async function toDrive(files: OutFile[], folder: string, say: (s: string) => void) {
  const t = T.value;
  if (!driveReady) return say(t.out.driveOff);
  if (!driveOn.value && !(await connectDrive())) return say(t.out.driveNo);
  say('');
  saveToDrive(files, folder);
}

/** after every take: where it goes. it stays in the browser until it is saved or deleted */
export function TakeDone({ take, folder, editor, onRemove, onClose }: { take: OutTake; folder: string; editor?: boolean; onRemove: () => Promise<void>; onClose: () => void }) {
  const t = T.value;
  useEffect(warmDrive, []);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const w = where(take.files);
  const kept = (w.here || w.drive) && !w.going;
  const device = async () => {
    setBusy(true);
    setMsg('');
    if (!(await saveToDevice(w.ready, folder || 'Parola'))) setMsg(t.out.failed);
    setBusy(false);
  };
  const gone = async () => {
    forgetDrive(take.files.map((f) => f.path));
    await onRemove();
    onClose();
  };
  const remove = async () => {
    if (await ask(t.out.removeAsk(1), t.out.removeYes)) await gone();
  };
  const free = async () => {
    if (await ask(t.out.freeAsk + (editor ? t.out.freeEditor : ''), t.out.freeYes)) await gone();
  };
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="td-h">
      <div class="sheet takedone">
        <div>
          <h2 id="td-h" class="title">
            {t.out.doneTitle(take.title)}
          </h2>
          <p class="data td-meta">
            {tc(take.seconds, take.seconds >= 3600)} · {t.out.inBrowser(bytes(w.size, lang.value))}
          </p>
          <p class="muted measure">{t.out.doneLead}</p>
          {take.note ? <p class="muted td-note">{take.note}</p> : null}
        </div>
        <div class="outopts">
          <button class={`outopt${w.here ? ' did' : ''}`} disabled={busy || !w.ready.length} onClick={device}>
            <DeviceIcon />
            <b>{t.out.device}</b>
            <small>{w.here ? t.out.saved : t.out.deviceHint}</small>
          </button>
          <button class={`outopt${w.drive ? ' did' : ''}`} disabled={busy || !w.ready.length || w.going} onClick={() => toDrive(w.ready, folder, setMsg)}>
            <CloudIcon />
            <b>{t.out.drive}</b>
            <small>{w.drive ? t.out.inDrive : w.going ? (driveBlocked.value ? t.out.waitDrive : t.out.going(w.pct)) : w.failed ? t.out.failDrive : driveWho.value && driveOn.value ? driveWho.value : t.out.driveHint}</small>
            {w.going ? <i class="outbar" style={{ transform: `scaleX(${w.pct / 100})` }} /> : null}
          </button>
          <button class="outopt danger" disabled={busy} onClick={remove}>
            <TrashIcon />
            <b>{t.out.remove}</b>
            <small>{t.out.removeHint}</small>
          </button>
        </div>
        {msg ? (
          <p class="notice" role="alert">
            {msg}
          </p>
        ) : null}
        <div class="row" style={{ justifyContent: kept ? 'space-between' : 'flex-end' }}>
          {kept ? (
            <button class="key quiet" onClick={free}>
              {t.out.free(bytes(w.size, lang.value))}
            </button>
          ) : null}
          <button class="key solid big" onClick={onClose}>
            {w.here || w.drive || w.going ? t.common.done : t.out.later}
          </button>
        </div>
      </div>
    </div>
  );
}

/** every take on this device. pick several and save them together, or delete them to free the space */
export function TakesSheet({
  title,
  lead,
  takes,
  folder,
  editor,
  onRemove,
  extra,
  onClose,
}: {
  title: string;
  lead?: string;
  takes: OutTake[];
  folder: string;
  editor?: boolean;
  onRemove: (ids: string[]) => Promise<void>;
  extra?: (picked: OutTake[]) => ComponentChildren;
  onClose: () => void;
}) {
  const t = T.value;
  useEffect(warmDrive, []);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const picked = takes.filter((k) => sel.has(k.id));
  const files = picked.flatMap((k) => k.files);
  const w = where(files);
  const flip = (id: string) => {
    const n = new Set(sel);
    n.has(id) ? n.delete(id) : n.add(id);
    setSel(n);
  };
  const device = async (list: OutFile[], key: string) => {
    setBusy(key);
    setMsg('');
    if (!(await saveToDevice(list, folder || 'Parola'))) setMsg(t.out.failed);
    setBusy('');
  };
  const remove = async () => {
    if (!(await ask(t.out.removeAsk(picked.length), t.out.removeYes))) return;
    forgetDrive(files.map((f) => f.path));
    await onRemove(picked.map((k) => k.id));
    setSel(new Set());
  };
  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="ts-h" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="sheet wide takesheet">
        <div>
          <h2 id="ts-h" class="title">
            {title}
          </h2>
          <p class="muted measure" style={{ marginTop: '8px' }}>
            {lead ?? t.out.sheetLead}
          </p>
        </div>
        {takes.length ? (
          <div class="takehead">
            <button class="key quiet" onClick={() => setSel(sel.size === takes.length ? new Set() : new Set(takes.map((k) => k.id)))}>
              {sel.size === takes.length ? t.out.none : t.out.all}
            </button>
          </div>
        ) : (
          <p class="muted">{t.out.nothing}</p>
        )}
        <ul class="takelist">
          {takes.map((k) => {
            const kw = where(k.files);
            return (
              <li key={k.id} class={sel.has(k.id) ? 'on' : ''}>
                <label class="takepick">
                  <input type="checkbox" checked={sel.has(k.id)} onChange={() => flip(k.id)} />
                  <span>
                    <b>{k.title}</b>
                    <small class="data">
                      {tc(k.seconds, k.seconds >= 3600)} · {bytes(kw.size, lang.value)}
                      {kw.drive ? ` · ${t.out.inDrive}` : kw.going ? ` · ${t.out.going(kw.pct)}` : kw.failed ? ` · ${t.out.failDrive}` : ''}
                      {kw.here ? ` · ${t.out.saved}` : ''}
                    </small>
                  </span>
                </label>
                <span class="takefiles">
                  {k.files.map((f) => (
                    <button key={f.path} class="key" disabled={!f.ready || !!busy} onClick={() => device([f], f.path)} aria-label={`${f.label}. ${t.out.device}`}>
                      {f.kind === 'video' ? t.out.video : t.out.voice}
                      <small class="data">
                        {f.who} · {busy === f.path ? t.save.preparing : f.ready ? bytes(f.bytes, lang.value) : t.out.writing}
                      </small>
                    </button>
                  ))}
                </span>
                {k.note ? <p class="muted novideo">{k.note}</p> : null}
              </li>
            );
          })}
        </ul>
        {msg ? (
          <p class="notice" role="alert">
            {msg}
          </p>
        ) : null}
        <div class="takebar">
          {picked.length ? (
            <>
              <span class="data takecount">{t.out.selected(picked.length, bytes(w.size, lang.value))}</span>
              <span class="takeacts">
                <button class="key" disabled={!!busy || !w.ready.length} onClick={() => device(w.ready, 'all')}>
                  <DeviceIcon />
                  {busy === 'all' ? t.save.preparing : t.out.device}
                </button>
                <button class="key" disabled={!!busy || !w.ready.length || w.going} onClick={() => toDrive(w.ready, folder, setMsg)}>
                  <CloudIcon />
                  {w.going ? t.out.going(w.pct) : t.out.drive}
                </button>
                {extra?.(picked)}
                <button class="key danger" disabled={!!busy} onClick={remove}>
                  <TrashIcon />
                  {t.out.remove}
                </button>
              </span>
            </>
          ) : (
            <span />
          )}
          <button class="key solid big" onClick={onClose}>
            {t.common.done}
          </button>
        </div>
      </div>
    </div>
  );
}

/** connects Drive ahead of the first take, from the setup screens */
export function DriveSwitch() {
  const t = T.value;
  useEffect(warmDrive, []);
  const on = !!prefs.value.drive && driveOn.value;
  const [msg, setMsg] = useState('');
  const flip = async () => {
    if (on) return setPrefs({ drive: false });
    if (!driveReady) return setMsg(t.out.driveOff);
    if (await connectDrive()) {
      setPrefs({ drive: true });
      setMsg('');
    } else setMsg(t.out.driveNo);
  };
  return (
    <button class="toggle" role="switch" aria-checked={on} onClick={flip}>
      <span class="sw" />
      <span class="txt">
        <span>{t.drive.switch}</span>
        <small>{msg || (on && driveWho.value ? t.drive.as(driveWho.value) : t.drive.hint)}</small>
      </span>
    </button>
  );
}

/** a small line at the top while files go to Drive. it needs a tap only when the Google sign in ran out */
export function DriveStatus() {
  const t = T.value;
  const q = driveQueue.value;
  const p = driveProgress.value;
  const fails = q.filter((i) => i.state === 'fail').length;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (p.left) return setShown(true);
    if (!q.some((i) => i.state === 'done')) return setShown(false);
    // done. it says so for a moment, then the list is cleared
    setShown(true);
    const id = setTimeout(() => {
      clearDone();
      setShown(false);
    }, 4000);
    return () => clearTimeout(id);
  }, [p.left, q.length]);
  if (!shown && !fails) return null;
  const pct = p.total ? Math.floor((p.sent / p.total) * 100) : 0;
  const retry = async () => {
    driveQueue.value = driveQueue.value.map((i) => (i.state === 'fail' ? { ...i, state: 'wait' as const, uri: undefined, sent: 0 } : i));
    if (driveOn.value || (await connectDrive())) pumpDrive();
  };
  return (
    <div class="drivestatus" role="status">
      <CloudIcon />
      {driveBlocked.value && p.left ? (
        <>
          <span>{t.drive.blocked}</span>
          <button class="key solid" onClick={() => connectDrive()}>
            {t.drive.cont}
          </button>
        </>
      ) : fails && !p.left ? (
        <>
          <span>{t.drive.fails(fails)}</span>
          <button class="key" onClick={retry}>
            {t.drive.retry}
          </button>
        </>
      ) : p.left ? (
        <span class="data">{t.drive.status(p.left, pct)}</span>
      ) : (
        <span>{t.drive.done}</span>
      )}
      {p.left ? <i style={{ transform: `scaleX(${pct / 100})` }} /> : null}
    </div>
  );
}

/** the background behind the person. three plain choices, and what this device makes of them */
export function FxPicker({ locked }: { locked?: boolean }) {
  const t = T.value;
  const mode = mic.fx.value;
  const state = mic.fxState.value;
  const pick = (m: FxMode) => {
    setPrefs({ fx: m });
    mic.setFx(m);
  };
  useEffect(() => {
    if (mode !== 'off') warmFx();
  }, []);
  return (
    <div class="field fxpick" data-state={state}>
      <span class="legend">{t.fx.label}</span>
      <div class="seg" role="radiogroup" aria-label={t.fx.label}>
        {(['off', 'blur', 'strong'] as FxMode[]).map((m) => (
          <button key={m} role="radio" aria-checked={mode === m} disabled={locked} onClick={() => pick(m)} onPointerEnter={m !== 'off' ? warmFx : undefined}>
            {t.fx[m]}
          </button>
        ))}
      </div>
      <small class="muted" role="status">
        {locked ? t.fx.locked : state === 'loading' ? t.fx.loading : state === 'failed' ? t.fx.failed : ''}
      </small>
    </div>
  );
}

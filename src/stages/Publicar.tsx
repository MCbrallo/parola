import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { T, lang } from '../i18n';
import { current, settleArriving, update, updateEpisode } from '../lib/state';
import { go } from '../lib/router';
import { allMarkers, kept, keptLength, toOutput, total } from '../lib/timeline';
import { loadPeaks, rows as buildRows } from '../lib/tracks';
import { speechDb } from '../lib/analysis';
import { bytes, clamp, tc } from '../lib/format';
import { fileBlob, store } from '../lib/storage';
import { give, named, pcmAsWav } from '../lib/deliver';
import { ask } from '../ui/Ask';
import { Auto } from '../ui/Auto';
import { slug } from '../lib/wav';
import type { RenderPlan } from '../lib/render.worker';
import type { Episode } from '../lib/types';

type Key = 'mp3' | 'wav' | 'stems';
type Failure = Error & { full?: boolean };
let worker: Worker | null = null;
let seq = 0;
const jobs = new Map<number, { res: (v: Record<string, number>) => void; rej: (e: Failure) => void; onProgress: (p: number) => void }>();
function boot() {
  const w = new Worker(new URL('../lib/render.worker.ts', import.meta.url), { type: 'module' });
  w.onmessage = (e) => {
    const j = jobs.get(e.data.id);
    if (!j) return;
    if (e.data.progress !== undefined) return j.onProgress(e.data.progress);
    jobs.delete(e.data.id);
    if (e.data.err) j.rej(Object.assign(new Error(e.data.err), { full: !!e.data.full }));
    else j.res(e.data.sizes);
  };
  // a worker that dies takes its answers with it. say so and start a fresh one next time
  const dead = (why: string) => {
    for (const j of jobs.values()) j.rej(new Error(why));
    jobs.clear();
    w.terminate();
    if (worker === w) worker = null;
  };
  w.onerror = (e) => dead(e.message || 'export stopped');
  w.onmessageerror = () => dead('export message lost');
  return w;
}
function render(plan: RenderPlan, onProgress: (p: number) => void): Promise<Record<string, number>> {
  worker ??= boot();
  const id = ++seq;
  const w = worker;
  return new Promise((res, rej) => {
    jobs.set(id, { res, rej, onProgress });
    w.postMessage({ id, plan });
  });
}
// kept outside the screen: leaving Publish and coming back must find the same export still running, not start another
const making = signal<{ key: Key; ep: string } | null>(null);
const progress = signal(0);
const failure = signal<{ ep: string; full: boolean; detail: string } | null>(null);
const hash = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
};
const editHash = (e: Episode) =>
  hash(
    JSON.stringify([
      e.cuts.filter((c) => c.on).map((c) => [c.from, c.to]),
      e.mix,
      e.level,
      e.takes.map((t) => [t.id, t.duration, t.tracks.map((x) => x.samples)]),
    ]),
  );

export function Publicar() {
  const t = T.value;
  const ep = current.value!;
  const len = total(ep);
  const rows = useMemo(() => buildRows(ep), [ep.takes, ep.mix, ep.voices]);
  const segs = useMemo(() => kept(len, ep.cuts), [len, ep.cuts]);
  const out = keptLength(segs);
  const busy = making.value?.ep === ep.id ? making.value.key : null;
  const anyBusy = !!making.value;
  const fail = failure.value?.ep === ep.id ? failure.value : null;
  const [giving, setGiving] = useState('');
  const [giveFailed, setGiveFailed] = useState(false);
  const [cover, setCover] = useState<string | null>(null);
  const [coverBad, setCoverBad] = useState(false);
  const pick = useRef<HTMLInputElement>(null);
  const h = editHash(ep);
  const built = ep.publish.built ?? {};
  const base = `ep/${ep.id}/out`;
  const name = slug(ep.title || t.common.untitled);
  const voiceName = (id: string) => {
    const v = ep.voices.find((x) => x.id === id);
    return v?.name || t.common.voice(ep.voices.indexOf(v!) + 1);
  };

  useEffect(() => {
    let url: string | null = null;
    if (ep.publish.cover)
      fileBlob(`ep/${ep.id}/cover`)
        .then((f) => {
          url = URL.createObjectURL(f);
          setCover(url);
        })
        .catch(() => {});
    else setCover(null);
    return () => {
      if (url) URL.revokeObjectURL(url);
    };
  }, [ep.publish.cover]);

  if (!rows.length)
    return (
      <div class="gate pad-x">
        <p class="title measure">{t.pub.empty}</p>
        <button class="key solid big" onClick={() => go(`/e/${ep.id}/record`)}>
          {t.edit.toRecord}
        </button>
      </div>
    );

  const rates = rows.flatMap((r) => r.pieces.map((p) => p.sr));
  const top = Math.max(...rates);
  const sr = top === 44100 || top === 48000 ? top : 48000;

  // a voice recorded on another device may not be here in full yet
  const arriving = ep.takes.some((tk) => tk.tracks.some((tr) => !tr.complete));
  const make = async (key: Key) => {
    if (making.value) return;
    if (arriving && !(await ask(t.pub.arrivingAsk, t.pub.make))) return;
    if (making.value) return;
    const id = ep.id;
    // the edit as it is now. a change made while the file is being written must leave it marked as old
    const stamp = editHash(ep);
    making.value = { key, ep: id };
    progress.value = 0;
    failure.value = null;
    try {
      const extra: Record<string, number> = {};
      if (ep.level && key !== 'stems')
        for (const r of rows) {
          const db = speechDb((await loadPeaks(r, len)).rms);
          extra[r.voice.id] = db > -90 ? clamp(-20 - db, -12, 12) : 0;
        }
      const plan: RenderPlan = {
        sr,
        segs,
        total: len,
        rows: rows.map((r) => ({ id: r.voice.id, pieces: r.pieces, gainDb: r.mix.gain + (extra[r.voice.id] ?? 0), mute: r.mix.mute })),
        wav: key === 'wav' ? `${base}/mix.wav` : undefined,
        mp3: key === 'mp3' ? `${base}/mix.mp3` : undefined,
        stems: key === 'stems' ? rows.filter((r) => !r.mix.mute).map((r) => ({ id: r.voice.id, path: `${base}/stem-${r.voice.id}.wav` })) : undefined,
      };
      const sizes = await render(plan, (p) => (progress.value = p));
      const n = Object.values(sizes).reduce((a, b) => a + b, 0);
      // the episode this file belongs to, even if another one was opened while it was being made
      await updateEpisode(id, (e) => (e.publish.built = { ...(e.publish.built ?? {}), [key]: { hash: stamp, bytes: n } }));
    } catch (e) {
      const err = e as Failure;
      failure.value = { ep: id, full: !!err.full, detail: String(err.message || err) };
      // the file that was there before is gone too
      await updateEpisode(id, (x) => {
        if (x.publish.built?.[key]) delete x.publish.built[key];
      }).catch(() => {});
    }
    making.value = null;
  };
  const done = progress.value;
  const state = (key: Key) => (built[key] ? (built[key].hash === h ? 'ready' : 'stale') : 'none');

  const chapters = allMarkers(ep)
    .filter((m) => m.kind === 'clip')
    .map((m) => ({ m, at: toOutput(m.at, segs, 4) }))
    .filter((c) => c.at !== null) as { m: ReturnType<typeof allMarkers>[number]; at: number }[];
  const pending = allMarkers(ep).filter((m) => m.kind === 'fact' && toOutput(m.at, segs, 4) !== null);

  const sheet = () => {
    const L: string[] = [ep.title || t.common.untitled];
    const meta = [ep.publish.season && `${t.pub.season} ${ep.publish.season}`, ep.publish.number && `${t.pub.number} ${ep.publish.number}`].filter(Boolean).join(' · ');
    if (meta) L.push(meta);
    L.push(`${t.pub.duration} ${tc(out, out >= 3600)}`, '');
    if (ep.publish.description) L.push(ep.publish.description, '');
    const named2 = chapters.filter((c) => c.m.chapter);
    if (named2.length) {
      L.push(t.pub.chapters);
      L.push(`${tc(0, out >= 3600)} ${ep.title || t.common.untitled}`);
      for (const c of named2) L.push(`${tc(c.at, out >= 3600)} ${c.m.chapter}`);
      L.push('');
    }
    if (pending.length) {
      L.push(t.markers.factLong);
      for (const p of pending) L.push(`${tc(toOutput(p.at, segs, 4)!, out >= 3600)}`);
      L.push('');
    }
    L.push(ep.voices.filter((v) => rows.some((r) => r.voice.id === v.id)).map((v) => [v.name, v.name2].filter(Boolean).join(' + ') || voiceName(v.id)).join(', '));
    return new File([L.join('\n')], `${name}.txt`, { type: 'text/plain' });
  };
  const setChapter = (takeId: string, markerId: string, value: string) =>
    update((e) => {
      const m = e.takes.find((k) => k.id === takeId)?.markers.find((x) => x.id === markerId);
      if (m) m.chapter = value;
    });
  const onCover = async (e: Event) => {
    const el = e.target as HTMLInputElement;
    const f = el.files?.[0];
    el.value = '';
    if (!f) return;
    // only a picture can be a cover, whatever the file chooser let through
    setCoverBad(!f.type.startsWith('image/'));
    if (!f.type.startsWith('image/')) return;
    await store.write(`ep/${ep.id}/cover`, await f.arrayBuffer());
    update((x) => (x.publish.cover = `${f.type}|${Date.now()}`), true);
  };

  const hand = async (id: string, get: () => Promise<File> | File, how: 'share' | 'download') => {
    if (giving) return;
    setGiving(id);
    setGiveFailed(false);
    setGiveFailed(!(await give(get, ep.title, how)));
    setGiving('');
  };
  const Give = ({ id, get, label }: { id: string; get: () => Promise<File> | File; label?: string }) => (
    <>
      <button class="key" disabled={!!giving} aria-busy={giving === id} onClick={() => hand(id, get, 'share')}>
        {giving === id ? t.save.preparing : label ?? t.common.share}
      </button>
      {!label ? (
        <button class="key quiet" disabled={!!giving} onClick={() => hand(id + ':dl', get, 'download')}>
          {t.common.download}
        </button>
      ) : null}
    </>
  );
  const Built = ({ k, title, hint, est, get }: { k: Key; title: string; hint: string; est: number; get: () => Promise<File> }) => {
    const st = state(k);
    return (
      <li class="piece">
        <h3>{title}</h3>
        <p class="muted">{hint}</p>
        {busy === k ? (
          <div class="bar" role="progressbar" aria-valuenow={Math.round(done * 100)} aria-valuemin={0} aria-valuemax={100}>
            <i style={{ transform: `scaleX(${done})` }} />
          </div>
        ) : (
          <p class="legend data">{st === 'ready' ? bytes(built[k].bytes, lang.value) : st === 'stale' ? t.pub.stale : t.pub.estimate(bytes(est, lang.value))}</p>
        )}
        <div class="acts">
          {st === 'ready' && busy !== k ? <Give id={k} get={get} /> : null}
          {st !== 'ready' || busy === k ? (
            <button class="key solid" disabled={anyBusy || !!nothing} onClick={() => make(k)}>
              {busy === k ? `${t.pub.making} ${Math.round(done * 100)} %` : st === 'stale' ? t.pub.again : t.pub.make}
            </button>
          ) : null}
        </div>
      </li>
    );
  };
  const videos = ep.takes.flatMap((tk, i) => tk.videos.filter((v) => v.bytes > 0).map((v) => ({ v, i })));
  const active = rows.filter((r) => !r.mix.mute);
  // a file with nothing in it is not worth making. say why instead
  const nothing = !active.length ? t.pub.allMuted : out < 0.05 ? t.pub.allCut : '';
  /** season and episode are numbers. anything else typed or pasted is dropped on the spot */
  const digits = (e: Event, k: 'season' | 'number') => {
    const el = e.target as HTMLInputElement;
    const v = el.value.replace(/\D/g, '').slice(0, 4);
    if (el.value !== v) el.value = v;
    if (v !== ep.publish[k]) update((x) => (x.publish[k] = v));
  };

  return (
    <div class="pub">
      <div class="scroll">
        <div class="col pad-x">
          <div class="row" style={{ alignItems: 'flex-start', flexWrap: 'nowrap' }}>
            {cover ? <img class="cover" src={cover} alt={t.pub.cover} /> : <div class="cover legend">{t.pub.cover}</div>}
            <div class="stack" style={{ gap: '10px', flex: 1 }}>
              <div class="row">
                <label class="field" style={{ flex: '1 1 90px' }}>
                  <span class="legend">{t.pub.season}</span>
                  <input inputMode="numeric" pattern="[0-9]*" maxLength={4} value={ep.publish.season} onInput={(e) => digits(e, 'season')} />
                </label>
                <label class="field" style={{ flex: '1 1 90px' }}>
                  <span class="legend">{t.pub.number}</span>
                  <input inputMode="numeric" pattern="[0-9]*" maxLength={4} value={ep.publish.number} onInput={(e) => digits(e, 'number')} />
                </label>
              </div>
              <button class="key" onClick={() => pick.current?.click()}>
                {t.pub.coverPick}
              </button>
              <input ref={pick} type="file" accept="image/*" hidden onChange={onCover} />
              {coverBad ? (
                <p class="notice" role="alert">
                  {t.pub.coverBad}
                </p>
              ) : null}
            </div>
          </div>
          <label class="field">
            <span class="legend">{t.guion.title}</span>
            <Auto oneLine value={ep.title} placeholder={t.common.untitled} maxLength={90} onInput={(v) => update((x) => (x.title = v))} />
          </label>
          <label class="field">
            <span class="legend">{t.pub.description}</span>
            <textarea rows={4} value={ep.publish.description} placeholder={t.pub.descriptionHint} onInput={(e) => update((x) => (x.publish.description = (e.target as HTMLTextAreaElement).value))} />
          </label>
          <div>
            <h2 class="legend">{t.pub.chapters}</h2>
            <p class="muted" style={{ margin: '4px 0 10px' }}>
              {chapters.length ? t.pub.chaptersHint : t.pub.noChapters}
            </p>
            <div class="chapters">
              {chapters.map((c) => (
                <label key={c.m.id} class="chapter">
                  <span class="data">{tc(c.at, out >= 3600)}</span>
                  <Auto oneLine class="input" value={c.m.chapter ?? ''} placeholder={t.pub.chapterName} label={`${t.pub.chapterName} ${tc(c.at, out >= 3600)}`} onInput={(v) => setChapter(c.m.take.id, c.m.id, v)} />
                </label>
              ))}
            </div>
          </div>
          {pending.length ? <p class="notice">{t.pub.pending(pending.length)}</p> : null}
        </div>
      </div>
      <div class="scroll">
        <div class="col pad-x">
          <div>
            <h2 class="legend">{t.pub.pieces}</h2>
            <p class="muted" style={{ marginTop: '4px' }}>
              {t.pub.piecesLead} {t.pub.cost}
            </p>
          </div>
          <div>
            <p class="pub-length data">{tc(out, true)}</p>
            <span class="legend">{t.pub.duration}</span>
          </div>
          <button class="toggle" role="switch" aria-checked={ep.level} onClick={() => update((e) => (e.level = !e.level), true)}>
            <span class="sw" />
            <span class="txt">
              <span>{t.pub.level}</span>
              <small>{t.pub.levelHint}</small>
            </span>
          </button>
          {arriving && !ep.session ? (
            <div class="notice earlier" role="status">
              <span>{t.edit.arrivingOver}</span>
              <span class="row">
                <button class="key quiet" disabled={anyBusy} onClick={async () => (await ask(t.edit.discardAsk, t.edit.discardArriving)) && settleArriving(false)}>
                  {t.edit.discardArriving}
                </button>
                <button class="key solid" disabled={anyBusy} onClick={() => settleArriving(true)}>
                  {t.edit.keepArrived}
                </button>
              </span>
            </div>
          ) : arriving ? (
            <p class="notice" role="status">
              {t.pub.arriving}
            </p>
          ) : null}
          {nothing ? (
            <p class="notice" role="status">
              {nothing}
            </p>
          ) : null}
          {fail ? (
            <p class="notice" role="alert">
              {fail.full ? t.pub.noRoom : t.pub.failed} {fail.full ? null : <span class="data">{fail.detail}</span>}
            </p>
          ) : null}
          {giveFailed ? (
            <p class="notice" role="alert">
              {t.save.failed}
            </p>
          ) : null}
          <ul class="pieces">
            <Built k="mp3" title={t.pub.mixMp3} hint={t.pub.mixMp3Hint} est={out * 16000} get={() => named(`${base}/mix.mp3`, `${name}.mp3`, 'audio/mpeg')} />
            <Built k="wav" title={t.pub.mixWav} hint={t.pub.mixWavHint} est={out * sr * 2} get={() => named(`${base}/mix.wav`, `${name}.wav`, 'audio/wav')} />
            <li class="piece">
              <h3>{t.pub.stems}</h3>
              <p class="muted">{t.pub.stemsHint}</p>
              {busy === 'stems' ? (
                <div class="bar">
                  <i style={{ transform: `scaleX(${done})` }} />
                </div>
              ) : (
                <p class="legend data">{state('stems') === 'ready' ? bytes(built.stems.bytes, lang.value) : state('stems') === 'stale' ? t.pub.stale : t.pub.estimate(bytes(out * sr * 2 * active.length, lang.value))}</p>
              )}
              <div class="acts">
                {state('stems') === 'ready' && busy !== 'stems' ? (
                  active.map((r) => <Give key={r.voice.id} id={`stem-${r.voice.id}`} label={voiceName(r.voice.id)} get={() => named(`${base}/stem-${r.voice.id}.wav`, `${name}-${slug(voiceName(r.voice.id))}.wav`, 'audio/wav')} />)
                ) : (
                  <button class="key solid" disabled={anyBusy || !!nothing} onClick={() => make('stems')}>
                    {busy === 'stems' ? `${t.pub.making} ${Math.round(done * 100)} %` : state('stems') === 'stale' ? t.pub.again : t.pub.make}
                  </button>
                )}
              </div>
            </li>
            <li class="piece">
              <h3>{t.pub.raw}</h3>
              <p class="muted">{t.pub.rawHint}</p>
              <div class="acts">
                {ep.takes.flatMap((tk, i) =>
                  tk.tracks
                    .filter((tr) => tr.samples > 0)
                    .map((tr) => (
                      <Give
                        key={tr.file}
                        id={tr.file}
                        label={`${voiceName(tr.voiceId)}${ep.takes.length > 1 ? ` · ${i + 1}` : ''}`}
                        get={() => pcmAsWav(tr.file, `${name}-${slug(voiceName(tr.voiceId))}${ep.takes.length > 1 ? `-take${i + 1}` : ''}-original.wav`, tr.sampleRate)}
                      />
                    )),
                )}
              </div>
            </li>
            {videos.length ? (
              <li class="piece">
                <h3>{t.pub.video}</h3>
                <p class="muted">{t.pub.videoHint}</p>
                <p class="legend data">{bytes(videos.reduce((a, x) => a + x.v.bytes, 0), lang.value)}</p>
                <div class="acts">
                  {videos.map(({ v, i }) => (
                    <Give key={v.file} id={v.file} label={`${voiceName(v.voiceId)}${ep.takes.length > 1 ? ` · ${i + 1}` : ''}`} get={() => named(v.file, `${name}-${slug(voiceName(v.voiceId))}${ep.takes.length > 1 ? `-take${i + 1}` : ''}.${v.mime.includes('mp4') ? 'mp4' : 'webm'}`, v.mime)} />
                  ))}
                </div>
              </li>
            ) : null}
            <li class="piece">
              <h3>{t.pub.sheet}</h3>
              <p class="muted">{t.pub.sheetHint}</p>
              <div class="acts">
                <Give id="sheet" get={sheet} />
              </div>
            </li>
          </ul>
          <p class="legend">
            {t.about.lgpl} {t.about.fonts}
          </p>
        </div>
      </div>
    </div>
  );
}

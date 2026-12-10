import { useRef, useState } from 'preact/hooks';
import { T } from '../i18n';
import { mic } from '../lib/capture';
import { check, relation, separation, type Channels, type Check } from '../lib/analysis';
import type { Episode, Voice } from '../lib/types';

interface Result {
  c: Check;
  sep?: number;
}
const fmt = (n: number) => (n <= -99 ? '−∞' : (n < 0 ? '−' : '') + Math.abs(n).toFixed(0));

/** six seconds of each voice, measured. the advice is said in plain words */
export function CheckSheet({ ep, voices, onClose, onJoint }: { ep: Episode; voices: Voice[]; onClose: () => void; onJoint: () => void }) {
  const t = T.value;
  const [step, setStep] = useState(0);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<(Result | null)[]>(voices.map(() => null));
  const [rel, setRel] = useState<Channels | null>(null);
  const bar = useRef<HTMLElement>(null);
  const split = ep.mode === 'split' && voices.length > 1;
  const name = (i: number) => voices[i].name || t.common.voice(i + 1);

  const run = async (i: number) => {
    setBusy(true);
    try {
      // the studio may be listening to the channels for a moment. wait for it instead of failing without a word
      if (mic.sampling) await mic.sampleEnd();
      const [a, b] = await mic.sample(6, (p) => bar.current && (bar.current.style.transform = `scaleX(${p})`));
      const sr = mic.sampleRate;
      const own = split && i === 1 ? b : a;
      const other = split && i === 1 ? a : b;
      const r: Result = { c: check(own, sr, mic.label.value) };
      if (split) {
        const kind = relation(a, b);
        setRel(kind);
        if (kind === 'distinct') r.sep = separation(own, other, sr);
      }
      setResults((old) => old.map((x, k) => (k === i ? r : x)));
    } catch {}
    setBusy(false);
  };
  const r = results[step];
  const last = step === voices.length - 1;
  const broken = split && rel !== null && rel !== 'distinct';

  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="chk-h" onClick={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div class="sheet">
        <div>
          <h2 id="chk-h" class="title">
            {t.check.title}
          </h2>
          <p class="muted measure" style={{ marginTop: '8px' }}>
            {voices.length > 1 ? t.check.turn(name(step)) : t.check.lead}
          </p>
        </div>
        <p class="phrase">{t.check.phrase}</p>
        <div class="count" aria-hidden="true">
          <i ref={bar} style={{ transform: `scaleX(${busy ? 0 : r ? 1 : 0})` }} />
        </div>
        <div aria-live="polite" class="stack" style={{ gap: '16px' }}>
          {busy ? <p class="legend">{t.check.listening}</p> : null}
          {r && !busy ? (
            <>
              <div class="readout">
                <div>
                  <span class="legend">{t.check.level}</span>
                  <span class="data">{fmt(r.c.speechDb)} dB</span>
                </div>
                <div>
                  <span class="legend">{t.check.peak}</span>
                  <span class="data">{fmt(r.c.peakDb)} dB</span>
                </div>
                <div>
                  <span class="legend">{t.check.noise}</span>
                  <span class="data">{fmt(r.c.noiseDb)} dB</span>
                </div>
                <div>
                  <span class="legend">
                    {t.check.room} · {t.check.estimate}
                  </span>
                  <span class="data">{r.c.decay === null ? '·' : r.c.decay > 0.28 ? t.check.roomLive : t.check.roomDry}</span>
                </div>
              </div>
              <ul class="advice">
                {r.c.advice.map((a) => (
                  <li key={a}>{t.check.advice[a]}</li>
                ))}
                {split && rel ? <li>{t.check.channels[rel]}</li> : null}
                {r.sep !== undefined ? (
                  <li>
                    {t.check.bleed(name(step), name(1 - step), Math.max(0, Math.round(r.sep)))} {r.sep < 10 ? t.check.bleedBad : t.check.bleedOk}
                  </li>
                ) : null}
              </ul>
            </>
          ) : null}
        </div>
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <button class="key" onClick={() => run(step)} disabled={busy}>
            {r ? t.check.again : t.check.start}
          </button>
          <div class="row">
            {broken ? (
              <button class="key" onClick={onJoint} disabled={busy}>
                {t.check.useJoint}
              </button>
            ) : null}
            {!last && r && !broken ? (
              <button class="key solid big" onClick={() => setStep(step + 1)} disabled={busy}>
                {name(step + 1)}
              </button>
            ) : (
              <button class="key solid big" onClick={onClose} disabled={busy}>
                {t.common.done}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

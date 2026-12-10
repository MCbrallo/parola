import { signal } from '@preact/signals';
import { useEffect, useState } from 'preact/hooks';
import { T } from '../i18n';
import { prefs, setPrefs } from '../lib/prefs';
import { voiceColor } from '../lib/colors';

export const tour = signal(false);
const BARS = [5, 9, 14, 20, 26, 18, 30, 34, 22, 12, 7, 4, 3, 6, 15, 24, 32, 28, 16, 10, 20, 27, 19, 9, 5];
/** each step drawn with the app's own pieces: the line of a voice, the red of recording, the hatch of a cut */
function Art({ i }: { i: number }) {
  const c = (k: number) => voiceColor(k);
  const wave = (x: number, y: number, col: string, from = 0, to = BARS.length) =>
    BARS.slice(from, to).map((h, k) => <rect key={`${x}-${y}-${k}`} x={x + k * 7} y={y - h / 2} width="4" height={h} rx="2" fill={col} />);
  return (
    <svg class="tour-svg" viewBox="0 0 320 130" aria-hidden="true">
      {i === 0
        ? [0, 1, 2, 3].map((k) => (
            <g key={k}>
              <rect x={14 + k * 76} y="47" width="64" height="36" rx="18" fill={c(k)} opacity="0.16" />
              <circle cx={46 + k * 76} cy="65" r="7" fill={c(k)} />
              {k < 3 ? <rect x={80 + k * 76} y="64" width="8" height="2" rx="1" fill="currentColor" opacity="0.3" /> : null}
            </g>
          ))
        : null}
      {i === 1 ? (
        <>
          {[0, 1, 2].map((k) => (
            <g key={k} opacity={k === 0 ? 1 : 0.45}>
              <rect x="30" y={22 + k * 32} width={k === 1 ? 150 : 180} height="8" rx="4" fill="currentColor" />
              <rect x="30" y={36 + k * 32} width={k === 2 ? 90 : 120} height="8" rx="4" fill="currentColor" opacity="0.5" />
            </g>
          ))}
          <rect x="22" y="20" width="3" height="24" rx="1.5" fill="currentColor" />
          <rect x="232" y="30" width="58" height="70" rx="10" fill={c(0)} opacity="0.16" />
          <rect x="244" y="46" width="34" height="5" rx="2.5" fill={c(0)} />
          <rect x="244" y="58" width="26" height="5" rx="2.5" fill={c(0)} opacity="0.6" />
          <rect x="244" y="70" width="30" height="5" rx="2.5" fill={c(0)} opacity="0.6" />
        </>
      ) : null}
      {i === 2 ? (
        <>
          <circle cx="52" cy="65" r="26" fill="var(--rojo)" />
          <circle cx="52" cy="65" r="9" fill="#fff" />
          {wave(104, 65, c(0))}
          <rect x="282" y="30" width="2" height="70" fill="currentColor" />
        </>
      ) : null}
      {i === 3 ? (
        <>
          {[0, 1].map((k) => (
            <g key={k}>
              <rect x={24 + k * 142} y="16" width="130" height="98" rx="16" fill={c(k)} opacity="0.14" />
              <circle cx={50 + k * 142} cy="92" r="9" fill="none" stroke={c(k)} stroke-width="3" />
              {wave(68 + k * 142, 92, c(k), 4, 15)}
              <circle cx={89 + k * 142} cy="50" r="15" fill={c(k)} opacity="0.5" />
            </g>
          ))}
        </>
      ) : null}
      {i === 4 ? (
        <>
          <defs>
            <pattern id="tour-cut" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="2" height="6" fill="currentColor" opacity="0.28" />
            </pattern>
          </defs>
          {wave(24, 65, c(0), 0, 9)}
          <rect x="92" y="20" width="62" height="90" rx="6" fill="url(#tour-cut)" />
          <rect x="92" y="64" width="62" height="2" fill="currentColor" opacity="0.25" />
          {wave(160, 65, c(0), 13, 25)}
          <rect x="250" y="64" width="46" height="2" fill="currentColor" opacity="0.25" />
        </>
      ) : null}
      {i === 5
        ? ['MP3', 'WAV', 'MP4'].map((n, k) => (
            <g key={n}>
              <rect x={32 + k * 90} y="38" width="76" height="54" rx="14" fill={c(k)} opacity="0.16" />
              <text x={70 + k * 90} y="71" text-anchor="middle" font-size="17" font-weight="700" fill={c(k)}>
                {n}
              </text>
            </g>
          ))
        : null}
    </svg>
  );
}

/** a short walk through the app. shown once by itself, and whenever it is asked for */
export function Tour() {
  const t = T.value;
  const [i, setI] = useState(0);
  // the first visit starts with it. a test driving the page does not get it in the way
  useEffect(() => {
    if (!prefs.value.seenTour && !navigator.webdriver && location.pathname === '/') tour.value = true;
  }, []);
  const on = tour.value;
  useEffect(() => {
    if (on) setI(0);
  }, [on]);
  if (!on) return null;
  const steps = t.tour.steps;
  const last = i === steps.length - 1;
  const close = () => {
    tour.value = false;
    setPrefs({ seenTour: true });
  };
  return (
    <div class="veil front" role="dialog" aria-modal="true" aria-labelledby="tour-h" onClick={(e) => e.target === e.currentTarget && close()}>
      <div
        class="sheet tour"
        onKeyDown={(e) => {
          if (e.key === 'ArrowRight' && !last) setI(i + 1);
          if (e.key === 'ArrowLeft' && i) setI(i - 1);
        }}
      >
        <div class="tour-art">
          <Art i={i} />
        </div>
        <div class="tour-text" aria-live="polite">
          <span class="legend data">{t.tour.step(i + 1, steps.length)}</span>
          <h2 id="tour-h" class="title">
            {steps[i].t}
          </h2>
          <p class="muted">{steps[i].d}</p>
        </div>
        <div class="tour-dots" aria-hidden="true">
          {steps.map((_, k) => (
            <i key={k} class={k === i ? 'on' : ''} />
          ))}
        </div>
        <div class="row tour-nav">
          <button class="key quiet" onClick={i ? () => setI(i - 1) : close}>
            {i ? t.tour.back : t.tour.skip}
          </button>
          <button class="key solid big" onClick={last ? close : () => setI(i + 1)}>
            {last ? t.tour.start : t.tour.next}
          </button>
        </div>
      </div>
    </div>
  );
}

import { useEffect, useMemo, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { Stroke, Voice } from '../lib/types';
import { T } from '../i18n';
import { voiceColor } from '../lib/colors';

export function inkPaths(ink: Stroke[], w: number, h: number): { d: string; sw: number }[] {
  return ink.map((s) => {
    let d = '';
    let p = 0;
    for (let i = 0; i < s.length; i += 3) {
      d += `${i ? 'L' : 'M'}${(s[i] * w).toFixed(1)} ${(s[i + 1] * h).toFixed(1)}`;
      p += s[i + 2];
    }
    if (s.length === 3) d += `l0.1 0`;
    return { d, sw: 1.6 + (p / (s.length / 3)) * 2.4 };
  });
}
/** the signature, cropped to what was actually written */
export function Ink({ ink }: { ink: Stroke[] }) {
  const { paths, box } = useMemo(() => {
    let x0 = 1;
    let x1 = 0;
    for (const s of ink)
      for (let i = 0; i < s.length; i += 3) {
        x0 = Math.min(x0, s[i]);
        x1 = Math.max(x1, s[i]);
      }
    const pad = 6;
    const left = Math.max(0, x0 * 400 - pad);
    const width = Math.max(40, Math.min(400, x1 * 400 + pad) - left);
    return { paths: inkPaths(ink, 400, 100), box: `${left.toFixed(0)} 0 ${width.toFixed(0)} 100` };
  }, [ink]);
  return (
    <svg class="ink" viewBox={box} preserveAspectRatio="xMinYMid meet" aria-hidden="true">
      {paths.map((p, i) => (
        <path key={i} d={p.d} stroke-width={p.sw} />
      ))}
    </svg>
  );
}

export interface Meter {
  /** 0..1 on a 60 dB scale */
  level: number;
  hold: number;
  clip: boolean;
}
export const meterScale = (peak: number) => (peak <= 0.001 ? 0 : Math.min(1, 1 + (20 * Math.log10(peak)) / 60));

interface Props {
  voice: Pick<Voice, 'id' | 'name' | 'ink' | 'seed'>;
  index: number;
  size?: 'lg' | 'md' | 'sm';
  legend?: ComponentChildren;
  meter?: () => Meter | null;
  /** while a take is running the line keeps what it has written */
  writing?: boolean;
  onSign?: () => void;
  second?: string;
  /** only the line, no name above it */
  bare?: boolean;
  children?: ComponentChildren;
}
/** one voice. a name in ink and a line that writes itself when that person speaks */
export function VoiceLine({ voice, index, size = 'lg', legend, meter, writing, onSign, second, bare, children }: Props) {
  const t = T.value;
  const cv = useRef<HTMLCanvasElement>(null);
  const clip = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLElement>(null);
  const db = useRef<HTMLSpanElement>(null);
  // the line outlives every render. a camera coming on or a setting changing must not make it start again
  const hist = useRef<number[]>([]);
  const getMeter = useRef(meter);
  getMeter.current = meter;
  const hasMeter = !!meter;
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    let raf = 0;
    let last = 0;
    let lastSample = 0;
    let peak = 0;
    let frame = 0;
    let ink = '';
    let rule = '';
    const IDLE = 44;
    // a take starts on an empty line. at rest the mark stays put and only the sound passes under it
    if (writing) hist.current = [];
    else if (hist.current.length < IDLE) hist.current = [...new Array(IDLE - hist.current.length).fill(0), ...hist.current];
    const bars = hist.current;
    const STEP = 5;
    const draw = (now: number) => {
      raf = requestAnimationFrame(draw);
      if (now - last < 33) return;
      last = now;
      if (frame++ % 45 === 0) {
        const css = getComputedStyle(c);
        ink = css.color;
        rule = css.getPropertyValue('--raya').trim() || ink;
      }
      // the level beside the name and the history are kept even when the line itself is hidden behind a camera
      const read = getMeter.current;
      const m = read ? read() : null;
      if (clip.current) clip.current.hidden = !m?.clip;
      if (bar.current && frame % 3 === 0) {
        const lv = m?.level ?? 0;
        bar.current.style.transform = `scaleX(${lv.toFixed(3)})`;
        if (db.current) db.current.textContent = lv > 0.02 ? `${Math.round((lv - 1) * 60)} dB` : '';
      }
      if (read) {
        peak = Math.max(peak, m?.level ?? 0);
        if (now - lastSample >= 66) {
          lastSample = now;
          bars.push(peak);
          peak = 0;
          const keep = writing ? 6000 : IDLE;
          if (bars.length > keep) bars.splice(0, bars.length - keep);
        }
      }
      const d = Math.min(2.5, devicePixelRatio || 1);
      const w = c.clientWidth;
      const h = c.clientHeight;
      if (!w) return;
      if (c.width !== Math.round(w * d) || c.height !== Math.round(h * d)) {
        c.width = Math.round(w * d);
        c.height = Math.round(h * d);
      }
      g.setTransform(d, 0, 0, d, 0, 0);
      g.clearRect(0, 0, w, h);
      const mid = Math.round(h / 2) + 0.5;
      g.fillStyle = rule;
      g.fillRect(0, mid - 0.5, w, 1);
      if (!read) return;
      const room = Math.floor((w * 0.94) / STEP);
      const from = Math.max(0, bars.length - room);
      const n = bars.length - from;
      // the voice as a filled envelope, the way an editor draws it
      g.fillStyle = ink;
      g.globalAlpha = writing ? 1 : 0.5;
      if (n > 1) {
        const amp = (v: number) => Math.max(0.75, Math.pow(v, 1.5) * (h / 2 - 4));
        g.beginPath();
        g.moveTo(0, mid - amp(bars[from]));
        for (let i = 1; i < n; i++) g.lineTo(i * STEP, mid - amp(bars[from + i]));
        for (let i = n - 1; i >= 0; i--) g.lineTo(i * STEP, mid + amp(bars[from + i]));
        g.closePath();
        g.fill();
      }
      g.globalAlpha = 1;
      // the playhead
      g.fillRect(Math.max(0, n - 1) * STEP, 4, 2, h - 8);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [hasMeter, writing]);

  const name = voice.name || t.common.voice(index + 1);
  const label = second ? `${name} ${t.common.and} ${second}` : name;
  const Name = onSign ? 'button' : 'div';
  return (
    <div class={`voice ${size}${bare ? ' bare' : ''}`} style={{ '--vc': voiceColor(index) }}>
      <div class="voice-head" hidden={bare}>
        <Name class="voice-name" {...(onSign ? { onClick: onSign, 'aria-label': `${label}. ${t.studio.sign}`, type: 'button' } : {})}>
          {voice.ink?.length ? (
            <>
              <Ink ink={voice.ink} />
              <span class="sr">{label}</span>
              {second ? <span class="voice-typed and">{t.common.and} {second}</span> : null}
            </>
          ) : (
            <span class={'voice-typed' + (voice.name ? '' : ' blank')}>{label}</span>
          )}
          {onSign && !voice.ink?.length ? <span class="voice-hint legend">{t.studio.sign}</span> : null}
        </Name>
        {meter && size !== 'sm' ? (
          <span class="vmeter" aria-hidden="true">
            <i ref={bar} />
          </span>
        ) : null}
        {meter && size !== 'sm' ? <span class="vdb data" ref={db} aria-hidden="true" /> : null}
        <span class="voice-legend legend">
          <span ref={clip} class="voice-clip" hidden>
            {t.studio.clip}
          </span>
          {legend}
        </span>
      </div>
      {size !== 'sm' ? <canvas ref={cv} class="voice-trace" aria-hidden="true" /> : null}
      {children}
    </div>
  );
}

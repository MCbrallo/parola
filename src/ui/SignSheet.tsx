import { useEffect, useRef, useState } from 'preact/hooks';
import type { Stroke, Voice } from '../lib/types';
import { T } from '../i18n';
import { ask } from './Ask';

interface Props {
  voice: Voice;
  index: number;
  second?: boolean;
  onSave: (v: { name: string; name2?: string; ink: Stroke[] }) => void;
  onRemove?: () => void;
  onClose: () => void;
}
export function SignSheet({ voice, index, second, onSave, onRemove, onClose }: Props) {
  const t = T.value;
  const [name, setName] = useState(voice.name);
  const [name2, setName2] = useState((voice as any).name2 ?? '');
  const strokes = useRef<Stroke[]>(structuredClone(voice.ink ?? []));
  const [count, setCount] = useState(strokes.current.length);
  const cv = useRef<HTMLCanvasElement>(null);
  const live = useRef<Stroke | null>(null);
  const drawn = useRef(false);

  const paint = () => {
    const c = cv.current;
    if (!c) return;
    const g = c.getContext('2d')!;
    const w = c.width;
    const h = c.height;
    g.clearRect(0, 0, w, h);
    g.strokeStyle = getComputedStyle(c).color;
    g.lineCap = 'round';
    g.lineJoin = 'round';
    for (const s of [...strokes.current, ...(live.current ? [live.current] : [])]) {
      for (let i = 3; i < s.length; i += 3) {
        g.lineWidth = (1.3 + ((s[i + 2] + s[i - 1]) / 2) * 2.2) * (w / 400);
        g.beginPath();
        g.moveTo(s[i - 3] * w, s[i - 2] * h);
        g.lineTo(s[i] * w, s[i + 1] * h);
        g.stroke();
      }
      if (s.length === 3) {
        g.beginPath();
        g.arc(s[0] * w, s[1] * h, 2 * (w / 400), 0, 7);
        g.fillStyle = g.strokeStyle;
        g.fill();
      }
    }
  };
  useEffect(() => {
    const c = cv.current!;
    const fit = () => {
      const r = c.getBoundingClientRect();
      const d = Math.min(3, devicePixelRatio || 1);
      c.width = Math.round(r.width * d);
      c.height = Math.round(r.height * d);
      paint();
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    return () => ro.disconnect();
  }, []);

  const point = (e: PointerEvent): [number, number, number] => {
    const r = cv.current!.getBoundingClientRect();
    const p = e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5;
    return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)), Math.round(p * 100) / 100];
  };
  const down = (e: PointerEvent) => {
    e.preventDefault();
    cv.current!.setPointerCapture(e.pointerId);
    live.current = [...point(e)];
    paint();
  };
  const move = (e: PointerEvent) => {
    const s = live.current;
    if (!s) return;
    const evs = (e as any).getCoalescedEvents?.() as PointerEvent[] | undefined;
    for (const ev of evs?.length ? evs : [e]) {
      const [x, y, p] = point(ev);
      const lx = s[s.length - 3];
      const ly = s[s.length - 2];
      if (Math.hypot((x - lx) * 4, y - ly) < 0.012) continue;
      s.push(Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, p);
    }
    paint();
  };
  const up = () => {
    if (!live.current) return;
    strokes.current.push(live.current);
    drawn.current = true;
    live.current = null;
    setCount(strokes.current.length);
    paint();
  };
  const clear = () => {
    drawn.current = true;
    strokes.current = [];
    setCount(0);
    paint();
  };
  const save = () => onSave({ name: name.trim(), name2: second ? name2.trim() : undefined, ink: strokes.current });
  // a tap that misses the sheet must not throw a signature away. only an untouched sheet closes without a word
  const outside = async () => {
    const changed = drawn.current || name !== voice.name || (second && name2 !== ((voice as any).name2 ?? ''));
    if (!changed || (await ask(t.studio.signDrop, t.studio.signDropYes, t.studio.signKeep))) onClose();
  };

  return (
    <div class="veil" role="dialog" aria-modal="true" aria-labelledby="sign-h" onClick={(e) => e.target === e.currentTarget && outside()}>
      <div class="sheet">
        <div>
          <h2 id="sign-h" class="title">
            {t.studio.signTitle}
          </h2>
          <p class="muted measure" style={{ marginTop: '8px' }}>
            {t.studio.signLead}
          </p>
        </div>
        <div class="pad">
          <canvas ref={cv} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} aria-label={t.studio.signTitle} />
          {count === 0 && !live.current ? <span class="pad-hint legend">{t.studio.sign}</span> : null}
        </div>
        <label class="field">
          <span class="legend">{t.studio.typed}</span>
          <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder={t.common.voice(index + 1)} maxLength={28} autocomplete="off" enterkeyhint="done" />
        </label>
        {second ? (
          <label class="field">
            <span class="legend">{t.common.voice(2)}</span>
            <input value={name2} onInput={(e) => setName2((e.target as HTMLInputElement).value)} placeholder={t.common.voice(2)} maxLength={28} autocomplete="off" />
          </label>
        ) : null}
        <div class="row" style={{ justifyContent: 'space-between' }}>
          <div class="row">
            <button class="key quiet" onClick={clear} disabled={count === 0} style={{ marginLeft: '-12px' }}>
              {t.studio.clear}
            </button>
            {onRemove ? (
              <button class="key quiet" onClick={onRemove}>
                {t.studio.removeVoice}
              </button>
            ) : null}
          </div>
          <div class="row">
            <button class="key quiet" onClick={onClose}>
              {t.common.cancel}
            </button>
            <button class="key solid big" onClick={save}>
              {t.common.done}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

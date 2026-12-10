import { useEffect, useRef } from 'preact/hooks';

interface Props {
  value: string;
  onInput: (v: string) => void;
  label?: string;
  placeholder?: string;
  class?: string;
  maxLength?: number;
  /** a title or a name: Enter does not start a new line, but a long one still wraps and stays in sight */
  oneLine?: boolean;
}
/** a text box that grows with what is written in it, so nothing typed is ever cut off */
export function Auto({ value, onInput, label, placeholder, class: cls, maxLength, oneLine }: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  };
  useEffect(fit, [value, cls]);
  // the same words need more or fewer lines when the page changes width
  useEffect(() => {
    addEventListener('resize', fit);
    // the web font can arrive after the first measure
    document.fonts?.ready.then(fit).catch(() => {});
    return () => removeEventListener('resize', fit);
  }, []);
  return (
    <textarea
      ref={ref}
      rows={1}
      class={cls ? `auto ${cls}` : 'auto'}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      maxLength={maxLength}
      enterkeyhint={oneLine ? 'done' : undefined}
      onKeyDown={oneLine ? (e) => e.key === 'Enter' && e.preventDefault() : undefined}
      onInput={(e) => {
        const el = e.target as HTMLTextAreaElement;
        if (oneLine && /[\r\n]/.test(el.value)) el.value = el.value.replace(/\s*[\r\n]+\s*/g, ' ');
        onInput(el.value);
      }}
    />
  );
}

import { signal } from '@preact/signals';
import { T } from '../i18n';

interface Question {
  text: string;
  yes: string;
  no?: string;
  done: (ok: boolean) => void;
}
const open = signal<Question | null>(null);
/** a question that must be answered, in the app's own voice */
export function ask(text: string, yes: string, no?: string): Promise<boolean> {
  return new Promise((res) => {
    open.value?.done(false);
    open.value = { text, yes, no, done: res };
  });
}
export function Asker() {
  const q = open.value;
  if (!q) return null;
  const t = T.value;
  const end = (ok: boolean) => {
    open.value = null;
    q.done(ok);
  };
  return (
    <div class="veil front" role="alertdialog" aria-modal="true" aria-labelledby="ask-h" onClick={(e) => e.target === e.currentTarget && end(false)}>
      <div class="sheet narrow">
        <p id="ask-h" class="ask">
          {q.text}
        </p>
        <div class="row" style={{ justifyContent: 'flex-end' }}>
          <button class="key big" onClick={() => end(false)}>
            {q.no ?? t.common.cancel}
          </button>
          <button class="key solid big" onClick={() => end(true)}>
            {q.yes}
          </button>
        </div>
      </div>
    </div>
  );
}

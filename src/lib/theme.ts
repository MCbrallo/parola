import { signal } from '@preact/signals';

export type Theme = 'auto' | 'light' | 'dark';
const mq = matchMedia('(prefers-color-scheme: dark)');
export const theme = signal<Theme>((localStorage.getItem('parola.theme') as Theme) || 'light');
function apply() {
  const dark = theme.value === 'dark' || (theme.value === 'auto' && mq.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1c1c1e' : '#f2f2f5');
}
export function setTheme(t: Theme) {
  theme.value = t;
  try {
    localStorage.setItem('parola.theme', t);
  } catch {}
  apply();
}
mq.addEventListener('change', apply);
apply();

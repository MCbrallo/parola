import { computed, signal } from '@preact/signals';
import { es, type Dict } from './es';
import { gl } from './gl';
import { en } from './en';

export type Lang = 'en' | 'es' | 'gl';
const dicts: Record<Lang, Dict> = { en, es, gl };
function initial(): Lang {
  const saved = localStorage.getItem('parola.lang') as Lang | null;
  return saved && dicts[saved] ? saved : 'en';
}
export const lang = signal<Lang>(initial());
export const T = computed(() => dicts[lang.value]);
export function setLang(l: Lang) {
  lang.value = l;
  try {
    localStorage.setItem('parola.lang', l);
  } catch {}
  document.documentElement.lang = l;
}
document.documentElement.lang = lang.value;
export const LANGS: [Lang, string][] = [
  ['en', 'English'],
  ['es', 'Castellano'],
  ['gl', 'Galego'],
];

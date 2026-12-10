import { signal } from '@preact/signals';

export const path = signal(location.pathname);

export function go(to: string, replace = false) {
  if (to === path.value) return;
  const apply = () => {
    if (replace) history.replaceState(null, '', to);
    else history.pushState(null, '', to);
    path.value = to;
  };
  const d = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (d.startViewTransition && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    // a second move before the first one finished skips its animation. that is not an error worth reporting
    const tr = d.startViewTransition(apply) as { ready?: Promise<unknown>; finished?: Promise<unknown>; updateCallbackDone?: Promise<unknown> } | undefined;
    for (const p of [tr?.ready, tr?.finished, tr?.updateCallbackDone]) p?.catch(() => {});
  } else apply();
}
/** set by the app. true while leaving the page would break something, such as a take that is running */
export const guard: { stay: () => boolean; ask: (to: string) => Promise<boolean> | null } = { stay: () => false, ask: () => null };
addEventListener('popstate', () => {
  const to = location.pathname;
  if (to !== path.value && guard.stay()) {
    // the browser already went back. put the page it left on top again
    history.pushState(null, '', path.value);
    return;
  }
  // a move that would break something else, such as a call, is put back and asked about first
  const q = to !== path.value ? guard.ask(to) : null;
  if (q) {
    history.pushState(null, '', path.value);
    q.then((ok) => ok && go(to));
    return;
  }
  path.value = to;
});

export function onLink(e: MouseEvent) {
  const a = (e.currentTarget as HTMLAnchorElement).getAttribute('href');
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  go(a);
}

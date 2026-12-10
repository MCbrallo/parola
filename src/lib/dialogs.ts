/** every sheet behaves like a dialog: focus goes in, Tab stays in, Escape closes, focus comes back */
const FOCUSABLE = 'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';
const openers = new WeakMap<Element, Element | null>();
const top = () => {
  const all = document.querySelectorAll<HTMLElement>('.veil');
  return all.length ? all[all.length - 1] : null;
};
const items = (v: HTMLElement) => [...v.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);

export function watchDialogs() {
  let last: Element | null = null;
  document.addEventListener('focusin', (e) => {
    if (!(e.target as Element).closest?.('.veil')) last = e.target as Element;
  });
  new MutationObserver((list) => {
    for (const m of list) {
      for (const n of m.addedNodes) {
        if (!(n instanceof HTMLElement) || !n.classList.contains('veil')) continue;
        openers.set(n, last ?? document.activeElement);
        const sheet = n.querySelector<HTMLElement>('.sheet');
        if (sheet && !n.contains(document.activeElement)) {
          sheet.tabIndex = -1;
          sheet.focus({ preventScroll: true });
        }
      }
      for (const n of m.removedNodes) {
        if (!(n instanceof HTMLElement) || !n.classList.contains('veil')) continue;
        const back = openers.get(n);
        if (!top() && back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true });
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

  document.addEventListener('keydown', (e) => {
    const v = top();
    if (!v) return;
    if (e.key === 'Escape') {
      // the same as tapping outside: sheets that must be answered ignore it
      e.preventDefault();
      v.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      return;
    }
    if (e.key !== 'Tab') return;
    const f = items(v);
    if (!f.length) return;
    const first = f[0];
    const end = f[f.length - 1];
    const at = document.activeElement;
    if (!v.contains(at) || (e.shiftKey && (at === first || at === v.querySelector('.sheet')))) {
      e.preventDefault();
      (e.shiftKey ? end : first).focus();
    } else if (!e.shiftKey && at === end) {
      e.preventDefault();
      first.focus();
    }
  });
}

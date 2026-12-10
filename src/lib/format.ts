export function tc(sec: number, withHours = true): string {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return withHours || h > 0 ? `${p(h)}:${p(m)}:${p(r)}` : `${p(m)}:${p(r)}`;
}
export function tcMs(sec: number): string {
  const ms = Math.floor((Math.max(0, sec) % 1) * 10);
  return `${tc(sec, sec >= 3600)}.${ms}`;
}
export function bytes(n: number, lang = 'es'): string {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let v = n;
  while (v >= 1000 && i < u.length - 1) {
    v /= 1000;
    i++;
  }
  const d = i === 0 || v >= 100 ? 0 : 1;
  return `${v.toLocaleString(lang, { minimumFractionDigits: d, maximumFractionDigits: d })} ${u[i]}`;
}
export function day(ts: number, lang = 'es'): string {
  return new Date(ts).toLocaleDateString(lang, { day: 'numeric', month: 'short', year: 'numeric' });
}
export const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

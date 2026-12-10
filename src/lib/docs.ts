import { fileBlob, store } from './storage';
import { uid, type Card, type Doc } from './types';

export interface Slide {
  title: string;
  lines: string[];
  notes: string;
  images: string[];
}
export type Loaded = { kind: 'pdf'; pdf: any; pages: number } | { kind: 'pptx'; slides: Slide[]; pages: number };

let pdfLib: Promise<any> | null = null;
function pdfjs() {
  pdfLib ??= (async () => {
    const [lib, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })();
  return pdfLib;
}
async function openPdf(data: ArrayBuffer): Promise<Loaded> {
  const lib = await pdfjs();
  const pdf = await lib.getDocument({ data, standardFontDataUrl: '/pdf/fonts/', wasmUrl: '/pdf/wasm/' }).promise;
  return { kind: 'pdf', pdf, pages: pdf.numPages };
}

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp' };
const dirOf = (p: string) => p.slice(0, p.lastIndexOf('/'));
function resolve(base: string, target: string) {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/');
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}
/** a PowerPoint is a zip of XML. the words, the pictures and the speaker notes are read. the layout is not */
async function openPptx(data: ArrayBuffer): Promise<Loaded> {
  const { unzipSync, strFromU8 } = await import('fflate');
  const zip = unzipSync(new Uint8Array(data));
  const xml = (path: string) => (zip[path] ? new DOMParser().parseFromString(strFromU8(zip[path]), 'application/xml') : null);
  const rels = (path: string) => {
    const out: Record<string, { target: string; type: string }> = {};
    const doc = xml(`${dirOf(path)}/_rels/${path.slice(path.lastIndexOf('/') + 1)}.rels`);
    if (doc) for (const r of Array.from(doc.getElementsByTagName('Relationship'))) out[r.getAttribute('Id') ?? ''] = { target: resolve(dirOf(path), r.getAttribute('Target') ?? ''), type: r.getAttribute('Type') ?? '' };
    return out;
  };
  const paras = (el: Element) =>
    Array.from(el.getElementsByTagName('a:p'))
      .map((p) =>
        Array.from(p.querySelectorAll('*'))
          .map((n) => (n.tagName === 'a:t' ? n.textContent ?? '' : n.tagName === 'a:br' ? '\n' : ''))
          .join('')
          .trim(),
      )
      .filter(Boolean);
  const pres = xml('ppt/presentation.xml');
  if (!pres) throw new Error('not a presentation');
  const presRels = rels('ppt/presentation.xml');
  const order = Array.from(pres.getElementsByTagName('p:sldId'))
    .map((s) => presRels[s.getAttribute('r:id') ?? '']?.target)
    .filter((p): p is string => !!p && !!zip[p]);
  const slides: Slide[] = [];
  for (const path of order) {
    const doc = xml(path)!;
    const rl = rels(path);
    let title = '';
    const lines: string[] = [];
    for (const sp of Array.from(doc.getElementsByTagName('p:sp'))) {
      const type = sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') ?? '';
      if (['sldNum', 'dt', 'ftr', 'hdr'].includes(type)) continue;
      const text = paras(sp);
      if (!text.length) continue;
      if ((type === 'title' || type === 'ctrTitle') && !title) title = text.join(' ');
      else lines.push(...text);
    }
    // text inside tables
    for (const cell of Array.from(doc.getElementsByTagName('a:tc'))) {
      const text = paras(cell).join(' ');
      if (text) lines.push(text);
    }
    const images: string[] = [];
    for (const blip of Array.from(doc.getElementsByTagName('a:blip'))) {
      const target = rl[blip.getAttribute('r:embed') ?? '']?.target;
      const ext = target?.split('.').pop()?.toLowerCase() ?? '';
      if (target && zip[target] && MIME[ext]) images.push(URL.createObjectURL(new Blob([zip[target] as BlobPart], { type: MIME[ext] })));
    }
    let notes = '';
    const notePath = Object.values(rl).find((r) => r.type.endsWith('/notesSlide'))?.target;
    const noteDoc = notePath ? xml(notePath) : null;
    if (noteDoc)
      notes = Array.from(noteDoc.getElementsByTagName('p:sp'))
        .filter((sp) => sp.getElementsByTagName('p:ph')[0]?.getAttribute('type') === 'body')
        .flatMap(paras)
        .join('\n');
    slides.push({ title, lines, notes, images });
  }
  return { kind: 'pptx', slides, pages: slides.length };
}

const cache = new Map<string, Promise<Loaded>>();
export function loadDoc(doc: Doc): Promise<Loaded> {
  let hit = cache.get(doc.id);
  if (!hit) {
    hit = fileBlob(doc.file)
      .then((f) => f.arrayBuffer())
      .then((buf) => (doc.kind === 'pdf' ? openPdf(buf) : openPptx(buf)));
    hit.catch(() => cache.delete(doc.id));
    cache.set(doc.id, hit);
  }
  return hit;
}
export function kindOf(file: File): Doc['kind'] | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (name.endsWith('.pptx') || file.type.includes('presentationml')) return 'pptx';
  return null;
}
/** read it once to be sure it opens, then keep it beside the episode */
export async function importDoc(epId: string, file: File): Promise<Doc> {
  const kind = kindOf(file);
  if (!kind) throw new Error('type');
  const buf = await file.arrayBuffer();
  const id = uid();
  const loaded = await (kind === 'pdf' ? openPdf(buf.slice(0)) : openPptx(buf));
  if (!loaded.pages) throw new Error('empty');
  cache.set(id, Promise.resolve(loaded));
  const path = `ep/${epId}/docs/${id}.${kind}`;
  await store.write(path, kind === 'pdf' ? buf : buf.slice(0));
  return { id, name: file.name.replace(/\.(pdf|pptx)$/i, ''), kind, file: path, pages: loaded.pages };
}
export async function dropDoc(doc: Doc) {
  cache.delete(doc.id);
  await store.remove(doc.file).catch(() => {});
}
export async function pageText(l: Loaded, page: number): Promise<string> {
  if (l.kind === 'pptx') {
    const s = l.slides[page];
    return s.notes || [s.title, ...s.lines].filter(Boolean).join('\n');
  }
  const pg = await l.pdf.getPage(page + 1);
  const tc = await pg.getTextContent();
  let out = '';
  for (const it of tc.items as { str?: string; hasEOL?: boolean }[]) out += (it.str ?? '') + (it.hasEOL ? '\n' : '');
  return out
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
/** every page becomes a card to read from */
export async function docCards(doc: Doc): Promise<Card[]> {
  const l = await loadDoc(doc);
  const out: Card[] = [];
  for (let i = 0; i < l.pages; i++) {
    const text = await pageText(l, i);
    if (text) out.push({ id: uid(), kind: 'say', text });
  }
  return out;
}
/** minutes to read a text out loud at a calm pace */
export const readMinutes = (cards: Card[]) => {
  const words = cards.reduce((a, c) => a + c.text.split(/\s+/).filter(Boolean).length, 0);
  return words ? Math.max(1, Math.round(words / 150)) : 0;
};

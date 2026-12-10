import { fileBlob } from './storage';
import { wavHeader } from './wav';

export function download(file: File) {
  const u = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = u;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 120_000);
}
export const canShare = (file: File) => {
  try {
    return !!navigator.canShare?.({ files: [file] });
  } catch {
    return false;
  }
};
/** sharing reads the whole file into memory. past this size it goes out as a download instead */
const SHARE_MAX = 100 * 1024 * 1024;
export async function share(file: File, title: string) {
  if (file.size <= SHARE_MAX && canShare(file)) {
    try {
      await navigator.share({ files: [file], title });
      return;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return;
    }
  }
  download(file);
}
/** prepares one file and hands it over. false when it could not be done, so the screen can say so */
export async function give(get: () => Promise<File> | File, title: string, how: 'share' | 'download' = 'share'): Promise<boolean> {
  try {
    const file = await get();
    if (how === 'download') download(file);
    else await share(file, title);
    return true;
  } catch {
    return false;
  }
}
export async function named(path: string, name: string, type: string): Promise<File> {
  const f = await fileBlob(path);
  return new File([f], name, { type });
}
/** a raw track with a WAV header in front. nothing is copied */
export async function pcmAsWav(path: string, name: string, sr: number): Promise<File> {
  const f = await fileBlob(path);
  const bytes = f.size - (f.size % 2);
  return new File([wavHeader(bytes, sr), f.slice(0, bytes)], name, { type: 'audio/wav' });
}

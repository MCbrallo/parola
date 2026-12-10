import { signal } from '@preact/signals';
import type { VideoQuality } from './capture';

export interface Prefs {
  deviceId?: string;
  cameraId?: string;
  quality: VideoQuality;
  promptSize: number;
  promptSpeed: number;
  promptAuto: boolean;
  name: string;
  relay: string;
  /** camera on in a session */
  cam: boolean;
  /** noise suppression and echo cancelling on a local recording */
  clean: boolean;
  countdown: boolean;
  mirror: boolean;
  /** where the call and the listening tests play */
  speakerId?: string;
  /** a new episode turns these on by itself */
  autoMic: boolean;
  autoCam: boolean;
  /** the marks were explained once */
  seenMarks: boolean;
  /** the side menu shows its names. unset follows the width of the screen */
  rail?: boolean;
  /** the tutorial was shown once */
  seenTour?: boolean;
  /** Google Drive was connected from the setup, so a take can go there at once */
  drive?: boolean;
  /** background behind the person on camera */
  fx?: 'off' | 'blur' | 'strong';
}
const base: Prefs = { quality: 1080, promptSize: 36, promptSpeed: 34, promptAuto: true, name: '', relay: '', cam: true, clean: false, countdown: false, mirror: true, autoMic: true, autoCam: false, seenMarks: false };
function load(): Prefs {
  try {
    return { ...base, ...JSON.parse(localStorage.getItem('parola.prefs') || '{}') };
  } catch {
    return base;
  }
}
export const prefs = signal<Prefs>(load());
export function setPrefs(p: Partial<Prefs>) {
  prefs.value = { ...prefs.value, ...p };
  try {
    localStorage.setItem('parola.prefs', JSON.stringify(prefs.value));
  } catch {}
}

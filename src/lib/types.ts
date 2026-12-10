export type Stroke = number[]; // x, y, pressure triples, x and y in 0..1 of the pad

export type Mode = 'solo' | 'joint' | 'split' | 'session';

export interface Voice {
  id: string;
  name: string;
  name2?: string; // second person on a joint track
  ink?: Stroke[];
  seed: number;
  source: 'local' | 'remote';
  channel?: number; // input channel on this device
  joint?: boolean; // one track that carries two people
  peerId?: string;
  device?: string;
}

export type MarkerKind = 'clip' | 'repeat' | 'fact' | 'cut' | 'gap';
export interface Marker {
  id: string;
  t: number; // seconds from the start of the take
  kind: MarkerKind;
  note?: string;
  chapter?: string;
}

export interface TrackFile {
  voiceId: string;
  file: string;
  peaks: string;
  sampleRate: number;
  samples: number;
  offset: number; // seconds after the take start
  complete: boolean;
}
export interface VideoFile {
  voiceId: string;
  file: string;
  mime: string;
  bytes: number;
  offset: number;
  complete: boolean;
  width?: number;
  height?: number;
}
export interface Take {
  id: string;
  startedAt: number;
  duration: number;
  tracks: TrackFile[];
  videos: VideoFile[];
  markers: Marker[];
  /** whether the episode was recording video when this take was made. unset on takes from before this was kept */
  wantVideo?: boolean;
  /** voices whose recording of this take stays on their own device. they can still send it */
  kept?: string[];
}
export interface Cut {
  id: string;
  from: number; // episode time, seconds
  to: number;
  auto?: boolean;
  on: boolean;
}
export interface TrackMix {
  gain: number; // dB
  mute: boolean;
  nudge: number; // ms
}
export interface Card {
  id: string;
  kind: 'say' | 'ask' | 'fact';
  text: string;
}
/** a file kept beside the script. slides or notes to read from while recording */
export interface Doc {
  id: string;
  name: string;
  kind: 'pdf' | 'pptx';
  file: string;
  pages: number;
}
export interface Todo {
  id: string;
  text: string;
  done: boolean;
}
export interface Episode {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  mode: Mode | null;
  video: boolean;
  /** in a session every camera that is on is recorded. this says the host turned that off on purpose */
  videoOff?: boolean;
  headphones: boolean;
  sameRoom?: boolean;
  session?: { code: string; key: string; me: string; cohosts?: string[] };
  voices: Voice[];
  takes: Take[];
  cards: Card[];
  docs?: Doc[];
  /** how long the episode should run, in minutes */
  goal?: number;
  notes: string;
  todos: Todo[];
  cuts: Cut[];
  mix: Record<string, TrackMix>;
  level: boolean; // match the loudness of the voices on export
  publish: { number: string; season: string; description: string; cover?: string; built?: Record<string, { hash: string; bytes: number }> };
}

export const uid = () =>
  (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36)).replace(/-/g, '').slice(0, 12);

import { T } from '../i18n';
import { slug } from '../lib/wav';
import { storeError } from '../lib/storage';
import { episodeTakes, removeTakes, type OutTake } from '../lib/outfiles';
import { hostDropTake } from '../session/hostui';
import { TakesSheet } from './TakeOut';
import type { Episode } from '../lib/types';

/** something could not be written to this device. stays until it is closed */
export function StoreBanner() {
  const t = T.value;
  const err = storeError.value;
  if (!err) return null;
  return (
    <button class="banner" onClick={() => (storeError.value = null)}>
      <span>{err.full ? t.saved.full : t.saved.failed}</span>
      <span class="legend">{t.common.close}</span>
    </button>
  );
}

/** the episode's own folder in Drive. one with no title gets its date, so two of them never share a folder */
export function epFolder(ep: Episode) {
  return ep.title.trim() || `${T.value.common.untitled} ${new Date(ep.createdAt).toISOString().slice(0, 10)}`;
}

/** one take of the episode as files, with why something is missing */
export function hostTake(ep: Episode, takeId: string): OutTake | undefined {
  return hostTakes(ep).find((k) => k.id === takeId);
}
function hostTakes(ep: Episode): OutTake[] {
  const t = T.value;
  const nameOf = (id: string) => {
    const i = ep.voices.findIndex((v) => v.id === id);
    return ep.voices[i]?.name || t.common.voice(i + 1);
  };
  return episodeTakes(ep, { take: t.studio.take, voice: t.save.voice, video: t.save.video, nameOf, slug }).map((k) => {
    const tk = ep.takes.find((x) => x.id === k.id)!;
    // a take with no video says why, so nobody looks for a file that was never made
    const lacking = tk.videos.length ? tk.tracks.filter((tr) => tr.complete && !tk.videos.some((v) => v.voiceId === tr.voiceId)) : [];
    const why = !tk.videos.length ? (tk.wantVideo === undefined ? t.vid.noneOld : tk.wantVideo ? t.vid.noneCam : t.vid.noneOff) : lacking.length ? lacking.map((tr) => t.vid.noneOf(nameOf(tr.voiceId))).join(' ') : '';
    // guests keep their own recordings unless they send them
    const kept = (tk.kept ?? []).filter((id) => !tk.tracks.some((tr) => tr.voiceId === id)).map((id) => t.out.keptBy(nameOf(id)));
    const note = [why, ...kept].filter(Boolean).join(' ');
    return { ...k, note: note || undefined };
  });
}

/** every take of the episode on this device. one or several at a time, to this device, to Drive, or gone */
export function SaveSheet({ ep, onClose }: { ep: Episode; onClose: () => void }) {
  const t = T.value;
  return <TakesSheet title={t.save.title} takes={hostTakes(ep)} folder={epFolder(ep)} editor onRemove={(ids) => removeTakes(ep, ids, hostDropTake)} onClose={onClose} />;
}

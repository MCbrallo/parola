import { T } from '../i18n';

interface Props {
  state: 'off' | 'on' | 'saving';
  disabled?: boolean;
  onPress: () => void;
  small?: boolean;
  readOnly?: boolean;
}
/** the record button. a red dot that becomes a square while it records. the only red in the app */
export function Tally({ state, disabled, onPress, small, readOnly }: Props) {
  const t = T.value;
  const label = state === 'on' ? t.studio.stop : state === 'saving' ? t.studio.saving : t.studio.rec;
  const inner = (
    <>
      <span class="rec-ring" aria-hidden="true" />
      <span class="rec-dot" aria-hidden="true" />
    </>
  );
  if (readOnly)
    return (
      <div class={`recbtn ro ${state}${small ? ' small' : ''}`} role="img" aria-label={state === 'on' ? t.studio.recording : t.studio.standby}>
        {inner}
      </div>
    );
  return (
    <button class={`recbtn ${state}${small ? ' small' : ''}`} aria-pressed={state === 'on'} aria-label={label} title={label} disabled={disabled || state === 'saving'} onClick={onPress}>
      {inner}
    </button>
  );
}

import { render } from 'preact';
import './styles/base.css';
import './styles/studio.css';
import './styles/pages.css';
import './styles/editor.css';
import '@fontsource-variable/figtree';
import './styles/c.css';
import './lib/theme';
import { App } from './app';
import { loadAll } from './lib/state';
import { watchDialogs } from './lib/dialogs';
import { Asker } from './ui/Ask';
import { CallLayer } from './session/CallLayer';
import { DriveStatus } from './ui/TakeOut';
import { Tour } from './ui/Tour';

loadAll();
navigator.storage?.persist?.().catch(() => {});
watchDialogs();
render(
  <>
    <App />
    <CallLayer />
    <DriveStatus />
    <Tour />
    <Asker />
  </>,
  document.getElementById('app')!,
);

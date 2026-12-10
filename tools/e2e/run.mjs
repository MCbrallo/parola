// usage: node tools/e2e/run.mjs tools/e2e/<scenario>.mjs [wav for the fake microphone]. Needs the preview server on port 4173.
import { launch } from './browser.mjs';
const mod = await import(new URL(process.argv[2], 'file://' + process.cwd() + '/').href);
const b = await launch(process.argv[3] ? ['--use-file-for-fake-audio-capture=' + process.argv[3]] : []);
try {
  await mod.default(b);
} finally {
  await b.close();
}

// two devices in one session: an iPad that hosts and a second iPad that joins
import { page } from './browser.mjs';
const URL = process.env.URL || 'http://localhost:4173';
const TAG = process.env.TAG || 'c';
const shot = (p, n) => p.screenshot({ path: `shots/${TAG}-${n}.png` });
export default async function (b) {
  const h = await page(b, process.env.SIZE || 'ipad-11-land');
  const g = await page(b, process.env.GSIZE || 'ipad-11-land');
  await h.goto(URL);
  await h.getByRole('button', { name: 'New episode' }).click();
  await h.getByRole('button', { name: /Everyone on their own device/ }).click();
  await h.getByRole('button', { name: 'Done' }).click();
  await h.waitForTimeout(400);
  await shot(h, '01-host-before');
  await h.getByRole('button', { name: 'Open session' }).click();
  await h.waitForTimeout(800);
  const link = await h.locator('.linkbox').first().textContent();
  console.log('link', link);
  if (await h.getByRole('button', { name: 'Turn on microphone' }).count()) await h.getByRole('button', { name: 'Turn on microphone' }).click();
  await h.waitForTimeout(1200);
  await shot(h, '02-host-alone');

  await g.goto(link);
  await g.waitForTimeout(500);
  await shot(g, '03-guest-green-off');
  await g.getByLabel('Your name').fill('Brais');
  await g.getByRole('button', { name: 'Turn on camera and microphone' }).click();
  await g.waitForTimeout(1500);
  await shot(g, '04-guest-green-on');
  await g.getByRole('button', { name: 'Ask to join' }).click();
  await g.waitForTimeout(900);
  await shot(g, '05-guest-waiting');
  await shot(h, '06-host-knock');
  await h.getByRole('button', { name: 'Let in' }).click();
  await h.waitForTimeout(3000);
  await shot(h, '07-host-call');
  await shot(g, '08-guest-call');

  // what each side really receives
  const media = (p) =>
    p.evaluate(() => ({
      audio: [...document.querySelectorAll('audio')].map((a) => ({ tracks: a.srcObject?.getAudioTracks().length ?? 0, paused: a.paused, muted: a.muted })),
      video: [...document.querySelectorAll('.tile video')].map((v) => ({ w: v.videoWidth, h: v.videoHeight, paused: v.paused })),
    }));
  console.log('host media', JSON.stringify(await media(h)));
  console.log('guest media', JSON.stringify(await media(g)));

  // mute on the guest shows on the host
  await g.getByRole('button', { name: 'Mute', exact: true }).click();
  await h.waitForTimeout(600);
  console.log('host sees chips:', await h.locator('.tile-chips').allTextContents());
  await g.getByRole('button', { name: 'Unmute' }).click();
  // camera off on the guest
  await g.getByRole('button', { name: 'Stop video' }).click();
  await h.waitForTimeout(1200);
  await shot(h, '09-host-guest-cam-off');
  await g.getByRole('button', { name: 'Start video' }).click();
  await h.waitForTimeout(2000);
  console.log('host media after camera back', JSON.stringify(await media(h)));

  // chat
  await h.getByRole('button', { name: /^Chat/ }).click();
  await h.getByLabel('Write a message').fill('Ready when you are');
  await h.getByRole('button', { name: 'Send' }).click();
  await g.waitForTimeout(500);
  await g.getByRole('button', { name: /^Chat/ }).click();
  await g.getByLabel('Write a message').fill('Go');
  await g.getByRole('button', { name: 'Send' }).click();
  await h.waitForTimeout(500);
  await shot(h, '10-host-chat');
  await shot(g, '11-guest-chat');
  await h.getByRole('button', { name: /^Chat/ }).click();
  await g.getByRole('button', { name: /^Chat/ }).click();

  await h.getByRole('button', { name: 'Record', exact: true }).click();
  await h.waitForTimeout(6000);
  await shot(g, '12-guest-recording');
  await shot(h, '13-host-recording');
  console.log('host chips while recording:', await h.locator('.tile-chips').allTextContents());
  await h.getByRole('button', { name: 'Stop', exact: true }).click();
  await h.waitForTimeout(4000);
  await shot(g, '14-guest-done');
  await shot(h, '15-host-done');
  console.log('host chips after:', await h.locator('.tile-chips').allTextContents());
  const ep = await h.evaluate(async () => {
    const r = indexedDB.open('parola');
    const db = await new Promise((res) => (r.onsuccess = () => res(r.result)));
    const all = await new Promise((res) => (db.transaction('episodes').objectStore('episodes').getAll().onsuccess = (e) => res(e.target.result)));
    const e = all[0];
    return { voices: e.voices.map((v) => [v.name, v.source]), takes: e.takes.map((t) => ({ d: t.duration, tracks: t.tracks.map((x) => [x.samples, x.sampleRate, x.offset.toFixed(3), x.complete]), videos: t.videos.map((x) => [x.bytes, x.mime, x.complete]) })) };
  });
  console.log(JSON.stringify(ep));
  console.log('guest status:', await g.locator('.sendline').textContent());
  await h.getByRole('button', { name: /^People/ }).click();
  await h.waitForTimeout(400);
  await shot(h, '16-host-people');
  await h.keyboard.press('Escape');
  await h.waitForTimeout(300);
  console.log('sheet closed by Escape:', (await h.locator('.veil').count()) === 0);
  await g.getByRole('button', { name: 'Leave' }).click();
  await g.waitForTimeout(600);
  await shot(g, '17-guest-left');
  await h.waitForTimeout(1500);
  await shot(h, '18-host-after-leave');
  await h.getByRole('link', { name: 'Edit', exact: true }).click();
  await h.waitForTimeout(1200);
  await shot(h, '19-edit-two');
  console.log('host errors', h.errors, 'guest errors', g.errors);
}

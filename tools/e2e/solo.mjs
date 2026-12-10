// One person on one iPad. Records a take with a good clip mark and signs the release form. sign() is reused by full.mjs.
import { page } from './browser.mjs';
const URL = process.env.URL || 'http://localhost:4173';
export async function sign(p, name) {
  await p.getByRole('button', { name: /Sign/ }).first().click();
  await p.waitForTimeout(400);
  const box = await p.locator('.pad canvas').boundingBox();
  const pt = (u, v) => [box.x + u * box.width, box.y + v * box.height];
  // a quick cursive scribble
  const strokes = [[], []];
  for (let i = 0; i <= 90; i++) {
    const t = i / 90;
    strokes[0].push(pt(0.1 + t * 0.34 + 0.018 * Math.sin(t * 34), 0.56 - 0.2 * Math.sin(t * 21) * (1 - t * 0.5) - (t < 0.12 ? 0.25 * (1 - t / 0.12) : 0)));
  }
  for (let i = 0; i <= 30; i++) {
    const t = i / 30;
    strokes[1].push(pt(0.08 + t * 0.44, 0.82 - 0.05 * Math.sin(t * 3.1) - t * 0.04));
  }
  for (const s of strokes) {
    await p.mouse.move(...s[0]);
    await p.mouse.down();
    for (const q of s) await p.mouse.move(...q);
    await p.mouse.up();
  }
  await p.getByLabel('Printed name').fill(name);
  await p.screenshot({ path: 'shots/a2-sign.png' });
  await p.getByRole('button', { name: 'Done' }).click();
  await p.waitForTimeout(300);
}
export default async function (b) {
  const p = await page(b);
  await p.goto(URL);
  await p.waitForTimeout(500);
  await p.screenshot({ path: 'shots/a0-start.png' });
  await p.getByRole('button', { name: 'New episode' }).click();
  await p.waitForTimeout(600);
  await p.screenshot({ path: 'shots/a1-who.png' });
  await p.getByRole('button', { name: /Just me/ }).click();
  await p.getByRole('button', { name: 'Done' }).click();
  await p.waitForTimeout(400);
  if (await p.getByRole('button', { name: 'Turn on microphone' }).count()) await p.getByRole('button', { name: 'Turn on microphone' }).click();
  await p.waitForTimeout(900);
  await sign(p, 'Michael');
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'shots/a3-ready.png' });
  await p.getByRole('button', { name: 'Record', exact: true }).click();
  await p.waitForTimeout(9000);
  await p.getByRole('button', { name: 'Good clip' }).click();
  await p.waitForTimeout(200);
  await p.screenshot({ path: 'shots/a4-recording.png' });
  await p.getByRole('button', { name: 'Stop' }).click();
  await p.waitForTimeout(900);
  await p.screenshot({ path: 'shots/a5-stopped.png' });
  console.log('errors', p.errors);
}

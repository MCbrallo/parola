// One pass through the whole app with a fake microphone. Takes the screenshots used for review.
import { page } from './browser.mjs';
import { sign } from './solo.mjs';
import { AxeBuilder } from '@axe-core/playwright';
const URL = process.env.URL || 'http://localhost:4173';
const size = process.env.SIZE || 'ipad-11-land';
const tag = process.env.TAG || 'b';
export default async function (b) {
  const p = await page(b, size);
  const report = [];
  const shot = async (n) => {
    await p.screenshot({ path: `shots/${tag}-${n}.png` });
    if (process.env.SCROLL) {
      // every box that really scrolls, with the corner radius of the box the bar is drawn in
      const sc = await p.evaluate(() => [...document.querySelectorAll('*')].filter((e) => {
        const c = getComputedStyle(e);
        return e.scrollHeight > e.clientHeight + 1 && /auto|scroll/.test(c.overflowY) && e.clientHeight > 0;
      }).map((e) => {
        const c = getComputedStyle(e), r = e.getBoundingClientRect();
        return `${e.tagName.toLowerCase()}.${String(e.className).replace(/ /g, '.')} ${Math.round(r.width)}x${Math.round(r.height)} over ${e.scrollHeight - e.clientHeight} radius ${c.borderTopRightRadius}/${c.borderBottomRightRadius} bar ${c.scrollbarWidth}`;
      }));
      if (sc.length) console.log('SCROLL', n, JSON.stringify(sc));
    }
    if (!process.env.AUDIT) return;
    const axe = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    const bad = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id} (${v.nodes.length}) ${v.nodes[0].target.join(' ')}`);
    const layout = await p.evaluate(() => {
      const over = document.documentElement.scrollWidth > innerWidth + 1;
      const small = [...document.querySelectorAll('button, a[href], input, select, textarea')].filter((e) => {
        const r = e.getBoundingClientRect();
        const vis = r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden' && !e.closest('[hidden]');
        return vis && (r.height < 43.5 || r.width < 40) && e.type !== 'checkbox' && e.type !== 'file';
      }).map((e) => `${e.tagName.toLowerCase()}.${e.className} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 20)}" ${Math.round(e.getBoundingClientRect().width)}x${Math.round(e.getBoundingClientRect().height)}`);
      const clipped = [...document.querySelectorAll('.key, .voice-typed, .time, .title, .ep-title')].filter((e) => e.scrollWidth > e.clientWidth + 2 && !['voice-typed', 'ep-title'].some((c) => e.classList.contains(c))).map((e) => e.className + ' ' + e.textContent.trim().slice(0, 20));
      return { over, small: [...new Set(small)].slice(0, 6), clipped: clipped.slice(0, 5) };
    });
    if (bad.length || layout.over || layout.small.length || layout.clipped.length) report.push({ n, axe: bad, ...layout });
  };
  await p.goto(URL);
  await p.waitForTimeout(600);
  await shot('00-home-first');
  await p.getByRole('button', { name: 'New episode' }).click();
  await p.waitForTimeout(500);
  await shot('01-who');
  await p.getByRole('button', { name: /Two people on this device/ }).click();
  await p.getByRole('button', { name: 'Done' }).click();
  await p.waitForTimeout(300);
  await shot('02-mic-off');
  // a new episode turns the microphone on by itself
  await p.waitForTimeout(900);
  if (await p.getByRole('button', { name: 'Turn on microphone' }).count()) await p.getByRole('button', { name: 'Turn on microphone' }).click();
  await p.waitForTimeout(900);
  await sign(p, 'Michael');
  await p.waitForTimeout(1800);
  await shot('03-ready');
  // script
  await p.getByRole('link', { name: 'Script' }).click();
  await p.getByLabel('Episode title').fill('Why basic science matters');
  await p.getByRole('button', { name: '+ Text' }).click();
  await p.getByLabel('Text 1').fill('Welcome to the show. Today we talk about why basic research pays for itself, even when nobody can say how.');
  await p.getByRole('button', { name: '+ Question' }).click();
  await p.getByLabel('Question 2').fill('What was the last discovery that surprised you?');
  await p.getByRole('button', { name: '+ Fact' }).click();
  await p.getByLabel('Fact 3').fill('The first CRISPR paper is from 2012.');
  await p.getByRole('button', { name: '+ New task' }).click();
  await p.locator('.todo input[type=text]').first().fill('Find the link to the paper');
  await p.waitForTimeout(300);
  await shot('04-script');
  await p.getByRole('link', { name: 'Record' }).click();
  // the microphone that was on when the studio was left comes back by itself
  await p.waitForTimeout(900);
  if (await p.getByRole('button', { name: 'Turn on microphone' }).count()) await p.getByRole('button', { name: 'Turn on microphone' }).click();
  await p.waitForTimeout(800);
  await p.getByRole('button', { name: 'Sound check' }).click();
  await p.getByRole('button', { name: 'Start' }).click();
  await p.waitForTimeout(7200);
  await shot('05-check');
  await p.getByRole('button', { name: 'Done' }).click();
  for (let i = 0; i < 2; i++) {
    await p.getByRole('button', { name: 'Record', exact: true }).click();
    await p.waitForTimeout(3500);
    await p.getByRole('button', { name: 'Good clip' }).click();
    await p.waitForTimeout(5500);
    await p.getByRole('button', { name: 'Check fact' }).click();
    await p.waitForTimeout(i ? 1500 : 2500);
    if (i === 0) await shot('06-recording-script');
    if (i === 1) {
      await p.getByRole('button', { name: 'Script', exact: true }).click();
      await p.waitForTimeout(400);
      await shot('07-recording');
    }
    await p.getByRole('button', { name: 'Stop' }).click();
    await p.waitForTimeout(900);
  }
  await shot('08-stopped');
  await p.getByRole('button', { name: /On this device/ }).click();
  await p.waitForTimeout(300);
  await shot('09-saved');
  await p.getByRole('button', { name: 'Done' }).click();
  await p.getByRole('link', { name: 'Edit', exact: true }).click();
  await p.waitForTimeout(1200);
  await shot('10-edit');
  await p.getByRole('button', { name: 'Shorten pauses' }).click();
  await p.waitForTimeout(400);
  await shot('11-pauses');
  await p.getByRole('button', { name: 'Apply' }).click();
  await p.waitForTimeout(400);
  await shot('12-changes');
  await p.getByRole('button', { name: 'Done' }).click();
  await p.waitForTimeout(500);
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('ArrowRight');
  await p.keyboard.press('i');
  await p.waitForTimeout(300);
  await shot('13-selection');
  await p.getByRole('button', { name: 'Cut', exact: true }).click();
  await p.waitForTimeout(300);
  await p.getByRole('button', { name: 'Play', exact: true }).click();
  await p.waitForTimeout(2200);
  await shot('14-playing');
  await p.getByRole('button', { name: 'Pause', exact: true }).click();
  await p.getByRole('button', { name: /Track/ }).first().click();
  await p.waitForTimeout(300);
  await shot('15-track');
  await p.getByRole('button', { name: 'Done' }).click();
  await p.getByRole('link', { name: 'Publish' }).click();
  await p.waitForTimeout(500);
  for (let i = 0; i < 2; i++) {
    await p.getByRole('button', { name: 'Prepare', exact: true }).first().click();
    await p.waitForFunction(() => !document.querySelector('.piece .bar'), null, { timeout: 60000 });
    await p.waitForTimeout(300);
  }
  // a good clip mark that falls inside a shortened pause leaves no chapter. timing decides, so this step is optional
  const chapter = p.getByPlaceholder('Chapter name');
  if (await chapter.count()) await chapter.first().fill('Why it matters');
  await shot('16-publish');
  await p.goto(URL);
  await p.waitForTimeout(600);
  await shot('17-home');
  await p.goto(URL + '/check');
  await p.waitForTimeout(1200);
  if (await p.getByRole('button', { name: 'Turn on camera and microphone' }).count()) await p.getByRole('button', { name: 'Turn on camera and microphone' }).click();
  await p.waitForTimeout(2500);
  await shot('18-check-device');
  console.log(size, 'errors', p.errors);
  if (process.env.AUDIT) console.log(JSON.stringify(report, null, 1));
}

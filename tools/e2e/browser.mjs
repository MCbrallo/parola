// Browser setup for the end to end scenarios. Chrome with a fake microphone and camera, and the iPad screen sizes.
import { chromium } from 'playwright-core';
export async function launch(extra = []) {
  return chromium.launch({
    // the test browser hides every scroll bar unless told otherwise
    ...(process.env.BARS ? { ignoreDefaultArgs: ['--hide-scrollbars'] } : {}),
    executablePath: process.env.CHROME || '/usr/bin/google-chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--no-sandbox', ...extra],
  });
}
export const SIZES = {
  'ipad-11-land': [1180, 820],
  'ipad-11-port': [820, 1180],
  'ipad-13-land': [1366, 1024],
  'ipad-mini-port': [744, 1133],
  phone: [390, 844],
  'phone-land': [844, 390],
  'phone-small-land': [740, 360],
  'ipad-mini-land': [1133, 744],
  'desk-short': [1366, 620],
  desk: [1536, 730],
};
export async function page(browser, size = 'ipad-11-land', opts = {}) {
  const [width, height] = SIZES[size];
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, hasTouch: !process.env.MOUSE, isMobile: false, locale: 'es-ES', permissions: ['microphone', 'camera'], colorScheme: process.env.DARK ? 'dark' : 'light', ...opts });
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  // the Google sign in script cannot be reached from the test machine. that is not an error of the app
  p.on('console', (m) => m.type() === 'error' && !/TUNNEL_CONNECTION/.test(m.text()) && errors.push('console: ' + m.text()));
  p.errors = errors;
  // the older tests do not know about the question after each take. it is answered with Decide later
  if (!process.env.ASK_DONE)
    await p.addLocatorHandler(p.locator('.takedone'), async () => {
      const later = p.locator('.takedone').getByRole('button', { name: /Decide later|Decidir luego|Done|Hecho|Listo/ }).last();
      await later.click().catch(() => {});
    }, { noWaitAfter: true });
  return p;
}

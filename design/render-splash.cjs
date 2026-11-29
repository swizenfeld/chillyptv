// Renders the Android splash images from design/splash.html (needs Playwright's Chromium; the
// Geist font comes from public/fonts). Run: node design/render-splash.cjs
const { chromium } = require('playwright');
const { join } = require('path');
const { readFileSync } = require('fs');
const res = join(__dirname, '..', 'android', 'app', 'src', 'main', 'res');
// The lockup alone, cropped from the 960×540 dp stage (the splash drawable centres it on screen and
// draws the background and red glow itself, at full quality and no size).
const CROP = { x: 270, y: 110, width: 420, height: 320 };
const DENSITIES = { mdpi: 1, hdpi: 1.5, xhdpi: 2, xxhdpi: 3, xxxhdpi: 4 };
(async () => {
  const b = await chromium.launch();
  for (const [name, scale] of Object.entries(DENSITIES)) {
    const p = await b.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: scale });
    await p.goto('file://' + join(__dirname, 'splash.html') + '?logo-only');
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: join(res, `drawable-${name}`, 'splash_logo.png'), clip: CROP, omitBackground: true });
    // Android 12+ draws its own splash from an icon: the mark alone, 240 dp with room around it.
    const icon = await b.newPage({ viewport: { width: 240, height: 240 }, deviceScaleFactor: scale });
    const svg = readFileSync(join(__dirname, 'chillyptv-mark.svg'), 'utf8').replace('<svg ', '<svg width="132" height="132" ');
    await icon.setContent(`<body style="margin:0;background:transparent;display:grid;place-items:center;width:240px;height:240px">${svg}</body>`);
    await icon.screenshot({ path: join(res, `drawable-${name}`, 'splash_icon.png'), omitBackground: true });
    await p.close();
    await icon.close();
  }
  // A full preview, for looking at.
  const p = await b.newPage({ viewport: { width: 960, height: 540 }, deviceScaleFactor: 2 });
  await p.goto('file://' + join(__dirname, 'splash.html'));
  await p.evaluate(() => document.body.classList.add('dark'));
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: join(__dirname, 'splash-preview.png') });
  await b.close();
})();

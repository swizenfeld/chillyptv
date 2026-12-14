/**
 * End-to-end smoke test: starts the mock Xtream provider and the ChillyPTV server,
 * then drives the built app in Chromium (Playwright) through every major feature.
 *
 *   npm run build && npm run test:e2e
 *
 * Screenshots are written to test-results/.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require('playwright'));
} catch {
  ({ chromium } = await import('playwright'));
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const MOCK_PORT = 18788;
const APP_PORT = 18787;
const MOCK = `http://localhost:${MOCK_PORT}`;
const APP = `http://localhost:${APP_PORT}`;
const OUT = join(root, 'test-results');
mkdirSync(OUT, { recursive: true });
const dataDir = mkdtempSync(join(tmpdir(), 'chilly-e2e-'));

const procs = [];
function start(cmd, args, env) {
  const p = spawn(cmd, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  p.stdout.on('data', (d) => process.env.E2E_VERBOSE && process.stdout.write(`[${args[1] ?? cmd}] ${d}`));
  p.stderr.on('data', (d) => process.stderr.write(`[${args[1] ?? cmd}] ${d}`));
  procs.push(p);
  return p;
}
async function waitFor(url, ms = 120000) {
  const t0 = Date.now();
  for (;;) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {}
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${url}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}
function cleanup() {
  for (const p of procs) p.kill('SIGTERM');
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {}
}
process.on('exit', cleanup);

const results = [];
async function step(name, fn) {
  const t0 = Date.now();
  try {
    await fn();
    results.push({ name, ok: true, ms: Date.now() - t0 });
    console.log(`  ✓ ${name} (${Date.now() - t0} ms)`);
  } catch (e) {
    results.push({ name, ok: false, error: e.message });
    console.log(`  ✗ ${name}: ${e.message.split('\n').slice(0, 4).join(' | ')}`);
    try {
      await page.screenshot({ path: join(OUT, `FAIL-${name.replace(/\W+/g, '_')}.png`) });
    } catch {}
  }
}

const tsx = join(root, 'node_modules', '.bin', 'tsx');
start(tsx, ['mock/server.ts'], { MOCK_PORT: String(MOCK_PORT), MOCK_VOD_DELAY_MS: '4000' });
const serverEntry = process.env.E2E_USE_SOURCE ? [tsx, ['server/index.ts']] : ['node', ['dist-server/server/index.js']];
start(serverEntry[0], serverEntry[1], { PORT: String(APP_PORT), CHILLY_DATA_DIR: dataDir, CHILLY_STATIC_DIR: join(root, 'dist'), CHILLY_FIXTURES_BASE: `${MOCK}/espn` });
await waitFor(`${MOCK}/`);
await waitFor(`${APP}/api/health`);
// Give the mock live encoders a few seconds to produce the first segments.
await new Promise((r) => setTimeout(r, 6000));

const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => m.type() === 'error' && consoleErrors.push(m.text()));
page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));

const playing = (selector, min = 1.5, timeout = 30000) =>
  page.waitForFunction(
    ([sel, m]) => {
      const v = document.querySelector(sel);
      return !!v && v.currentTime > m && v.readyState >= 2 && !v.paused;
    },
    [selector, min],
    { timeout },
  );

console.log('ChillyPTV e2e');

await step('add Xtream playlist', async () => {
  await page.goto(`${APP}/`);
  await page.waitForURL(/\/profiles/);
  await page.getByPlaceholder('http://provider.example:8080').fill(MOCK);
  await page.getByLabel('Username').fill('demo');
  await page.getByLabel('Password').fill('demo');
  await page.getByLabel('Name', { exact: true }).fill('Mock provider');
  const t0 = Date.now();
  await page.getByRole('button', { name: 'Add & connect' }).click();
  await page.waitForURL(`${APP}/`);
  await page.getByText('232').first().waitFor();
  // The mock's movie list takes 4 s; channels must not wait for it.
  if (Date.now() - t0 > 3500) throw new Error(`channels took ${Date.now() - t0} ms: Live TV waited for the movie list`);
  await page.getByText(/days left/).waitFor();
});

await step('home dashboard', async () => {
  await page.locator('.hero').waitFor();
  // "New releases" comes from the provider's own "|EN| NEW RELEASED" category once movies arrive.
  const row = page.locator('section.row-section', { has: page.getByRole('heading', { name: 'New releases' }) });
  await row.locator('.poster-card').first().waitFor({ timeout: 30000 });
  const href = await row.locator('.row-link').getAttribute('href');
  const cats = await (await fetch(`${MOCK}/player_api.php?username=demo&password=demo&action=get_vod_categories`)).json();
  const id = cats.find((c) => c.category_name === '|EN| NEW RELEASED').category_id;
  if (!href.includes(`cat=${id}`)) throw new Error(`New releases links to ${href}`);
  const vod = await (await fetch(`${MOCK}/player_api.php?username=demo&password=demo&action=get_vod_streams&category_id=${id}`)).json();
  const first = vod.sort((a, b) => b.added - a.added)[0].name;
  await row.locator('.poster-title').first().getByText(first, { exact: true }).waitFor();
  await page.screenshot({ path: join(OUT, '01-home.png') });
});

await step('live TV preview plays (HLS)', async () => {
  await page.locator('.rail-item', { hasText: 'Live TV' }).click();
  await page.locator('.channel-row').first().waitFor();
  await page.locator('.channel-row').nth(2).click();
  await playing('.player-preview video');
  await page.locator('.channel-row .now-title').first().waitFor({ timeout: 20000 });
  await page.locator('.epg-item.now').first().waitFor();
  await page.screenshot({ path: join(OUT, '02-live.png') });
});

await step('fullscreen player, zapping and banner', async () => {
  await page.locator('.channel-row').nth(2).dblclick();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  const t1 = await page.locator('.player-title .t1').textContent();
  await page.keyboard.press('ArrowDown');
  await page.waitForFunction((t) => document.querySelector('.player-title .t1')?.textContent !== t, t1);
  await playing('.player-full video');
  await page.locator('.live-banner').waitFor();
  await page.screenshot({ path: join(OUT, '03-player-live.png') });
  // Stats overlay + settings menu
  await page.keyboard.press('s');
  await page.locator('.stats-overlay').waitFor();
  await page.mouse.move(700, 500);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.locator('.player-menu').getByText('Playback engine').waitFor();
  await page.screenshot({ path: join(OUT, '04-player-menu.png') });
  await page.keyboard.press('Escape');
  // Channel list overlay
  await page.keyboard.press('c');
  await page.locator('.channel-overlay').waitFor();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForURL(/\/live/);
});

await step('number zap + previous channel', async () => {
  await page.locator('.channel-row').first().dblclick();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  const first = (await page.locator('.player-title .t1').textContent()).trim();
  // Type at human speed: the player re-renders between keystrokes, and digits must survive it.
  await page.keyboard.press('1');
  await page.locator('.zap-digits').waitFor();
  await page.waitForTimeout(700);
  await page.keyboard.press('2');
  await page.waitForFunction(() => /\b12\b/.test(document.querySelector('.player-title .t1')?.textContent ?? ''), null, { timeout: 8000 });
  await playing('.player-full video');
  // Backspace returns to the channel we came from.
  await page.keyboard.press('Backspace');
  await page.waitForFunction((t) => document.querySelector('.player-title .t1')?.textContent?.trim() === t, first, { timeout: 8000 });
  await page.keyboard.press('Escape');
});

await step('sports today: fixtures matched to channels', async () => {
  await page.goto(`${APP}/live?cat=__sports`);
  await page.locator('.match-card').first().waitFor({ timeout: 30000 });
  // The live Premier League match is on the two channels whose guide names it, spelled differently.
  const live = page.locator('.match-card.state-in', { hasText: 'Chelsea' });
  await live.locator('.match-ch').nth(1).waitFor({ timeout: 30000 });
  const chans = await live.locator('.match-ch-name').allTextContents();
  if (chans.length < 2) throw new Error(`expected 2+ channels, got ${chans}`);
  // Event/PPV channels carry the match in their name (no guide entry at all).
  await page.locator('.match-card', { hasText: 'Boca Juniors' }).locator('.match-ch', { hasText: 'PPV 3' }).waitFor();
  // US-style event channels: short provider labels, the ended slot last, empty slots never listed.
  const villa = page.locator('.match-card', { hasText: 'Aston Villa' });
  await villa.locator('.match-ch').nth(1).waitFor();
  const first3 = await villa.locator('.match-ch-name').allTextContents();
  if (first3[0] === 'SOCCER PPV 128' || first3.some((n) => n.includes('|'))) throw new Error(`event feeds not cleaned up: ${first3}`);
  if (await villa.locator('.match-more').count()) await villa.locator('.match-more').first().click();
  await villa.locator('.match-ch', { hasText: 'SOCCER PPV 128' }).getByText('Ended').waitFor();
  if (await page.locator('.match-ch', { hasText: 'PPV 410' }).count()) throw new Error('empty event slot listed as a feed');
  // "Commentary first": Español lists a Spanish feed first, English puts it back.
  const firstBadges = () => live.locator('.match-ch').first().locator('.match-ch-badges').textContent();
  if (await live.locator('.match-more').count()) await live.locator('.match-more').first().click();
  const allBadges = await live.locator('.match-ch-badges').allTextContents();
  await page.locator('.sports-lang button', { hasText: 'Español' }).click();
  if (allBadges.some((b) => b.includes('ES')) && !(await firstBadges()).includes('ES')) throw new Error(`Español first, but the first feed is ${await firstBadges()} (feeds: ${allBadges})`);
  await page.locator('.sports-lang button', { hasText: 'English' }).click();
  if ((await firstBadges()).includes('ES') && allBadges.some((b) => b.includes('EN'))) throw new Error('English first, but a Spanish feed leads');
  // Fixtures none of your channels carry are folded away; opened, they say so and name the broadcaster.
  await page.locator('.sports-fold').click();
  await page.locator('.match-card', { hasText: 'Levante' }).getByText('Not found in your channels').waitFor();
  await page.screenshot({ path: join(OUT, '04b-sports-today.png') });
  await live.locator('.match-ch').first().click();
  await playing('.player-preview video');
});

await step('home quick action: Sports today', async () => {
  await page.goto(`${APP}/`);
  await page.locator('.shortcuts .shortcut-chip', { hasText: 'Sports today' }).click();
  await page.waitForURL(/\/live\?cat=__sports/);
  await page.locator('.match-card').first().waitFor({ timeout: 30000 });
});

await step('backup feed takes over when a match stream dies', async () => {
  await page.goto(`${APP}/live?cat=__sports`);
  const card = page.locator('.match-card.state-in', { hasText: 'Chelsea' });
  await card.locator('.match-more').waitFor({ timeout: 30000 }); // guide loaded: all feeds known
  await card.locator('.match-ch').first().dblclick();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  const first = (await page.locator('.player-title .t1').textContent()).trim();
  const streams = await (await fetch(`${MOCK}/player_api.php?username=demo&password=demo&action=get_live_streams`)).json();
  const id = streams.find((s) => s.name === first).stream_id;
  await fetch(`${MOCK}/__mock/kill?id=${id}`);
  try {
    await page.waitForFunction((t) => (document.querySelector('.player-title .t1')?.textContent ?? '').trim() !== t, first, { timeout: 60000 });
    await playing('.player-full video');
    await page.locator('.toast', { hasText: 'Switched to' }).waitFor();
  } finally {
    await fetch(`${MOCK}/__mock/kill?id=${id}&on=0`);
  }
  await page.keyboard.press('Escape');
});

await step('guide fixes: extra source and manual link', async () => {
  await page.goto(`${APP}/settings`);
  const card = page.locator('section.card', { has: page.getByRole('heading', { name: 'TV guide' }) });
  await card.locator('.guide-sources .value').first().waitFor();
  const before = await card.locator('.guide-sources .value').first().textContent();
  await card.locator('textarea').fill(`${MOCK}/extra-epg.xml.gz`);
  await card.getByRole('button', { name: 'Save and load' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.source-list li').length >= 2, null, { timeout: 60000 });
  await page.waitForFunction((b) => document.querySelector('.guide-sources .value')?.textContent !== b, before, { timeout: 30000 });
  // The extra source fills the 27 music channels; the 4 event slots have no guide anywhere.
  const covered = (t) => Number(t.replace(/,/g, '').match(/^(\d+)/)[1]);
  const after = await card.locator('.guide-sources .value').first().textContent();
  if (covered(after) - covered(before) !== 27) throw new Error(`coverage ${before} → ${after}`);
  // ...two of them get a listing from their own name (one has no time, one is an empty slot).
  await card.locator('.from-name', { hasText: '2 listed from their names' }).waitFor();
  // A news channel relinked by hand to another guide channel, then reset.
  await page.goto(`${APP}/live`);
  await page.locator('.cat-item', { hasText: 'News' }).click();
  await page.locator('.channel-row').nth(4).click();
  await page.getByRole('button', { name: 'Wrong guide? Fix it' }).click();
  await page.locator('.modal input[aria-label="Search"]').fill('Metro News 1');
  await page.locator('.modal .overlay-ch', { hasText: 'ch1.mock' }).click();
  await page.locator('.toast', { hasText: 'now uses the guide of Metro News 1' }).waitFor();
  await page.getByRole('button', { name: 'Wrong guide? Fix it' }).click();
  await page.getByText('You linked this channel to').waitFor();
  await page.getByRole('button', { name: 'Use automatic matching' }).click();
  await page.locator('.toast', { hasText: 'back to automatic' }).waitFor();
});

await step('guide trimmed to the playlist; event channels listed from their names', async () => {
  // The server keeps listings only for linked guide channels, but still names every guide channel.
  const epgUrl = `${APP}/api/epg?${new URLSearchParams({ url: `${MOCK}/xmltv.php?username=demo&password=demo` })}`;
  const full = await fetch(epgUrl);
  const fullData = await full.json();
  const trimmed = await fetch(epgUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ wants: [['ch1.mock', 'Metro News 1']], keep: ['unlisted.3'] }) });
  const data = await trimmed.json();
  const kept = Object.keys(data.programmes).sort().join(',');
  if (kept !== 'ch1.mock,unlisted.3') throw new Error(`trimmed guide kept ${kept}`);
  if (Object.keys(data.channels).length !== Object.keys(fullData.channels).length || !data.counts['unlisted.9']) throw new Error('trimmed guide lost guide channel names or counts');
  // The app's own guide has none of the 60 unlisted channels...
  await page.goto(`${APP}/live`);
  // ...yet "Fix guide" still offers them, and linking one fetches its listings.
  await page.locator('.cat-item', { hasText: 'News' }).click();
  await page.locator('.channel-row').nth(6).click();
  await page.getByRole('button', { name: 'Wrong guide? Fix it' }).click();
  await page.locator('.modal input[aria-label="Search"]').fill('Unlisted Regional 7');
  const option = page.locator('.modal .overlay-ch', { hasText: 'unlisted.7' });
  await option.getByText(/\d+ listings/).waitFor();
  await option.click();
  await page.locator('.epg-list, .channel-epg').getByText('Regional Hour 7').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Wrong guide? Fix it' }).click();
  await page.getByRole('button', { name: 'Use automatic matching' }).click();
  // An event slot with no guide gets its listing from the name.
  await page.locator('.cat-item', { hasText: /^\s*Sports\s*\d+\s*$/ }).click();
  await page.locator('.channel-row', { hasText: 'Peacock 013' }).click();
  await page.getByText('Aston Villa v. Fulham').first().waitFor();
  await page.screenshot({ path: join(OUT, '07c-event-listing.png') });
});

await step('movie tracks: other language version, audio switch, subtitles', async () => {
  // Babel Nights has English + Spanish audio and English + Spanish subtitles; a Spanish copy sits in |LAT| ESTRENOS.
  await page.goto(`${APP}/movies/5005`);
  // The page reads the file's tracks while it's open, so Play doesn't wait for them.
  await page.locator('.track-line span', { hasText: /^Subtitles English, Spanish$/ }).waitFor({ timeout: 30000 });
  await page.locator('.track-line span', { hasText: /^Audio English, Spanish$/ }).waitFor();
  await page.locator('.other-versions .version-chip', { hasText: 'Spanish' }).waitFor();
  await page.screenshot({ path: join(OUT, '08b-other-versions.png') });
  await page.locator('.other-versions .version-chip', { hasText: 'Spanish' }).click();
  await page.waitForURL(/\/movies\/5006$/);
  await page.goBack();
  await page.waitForURL(/\/movies\/5005$/);
  await page.getByRole('button', { name: /^Play$/ }).click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  const player = page.locator('.player-full');
  await player.hover();
  // Audio: both file tracks are offered; picking Spanish restarts through the server at the same spot.
  await player.getByRole('button', { name: 'Audio track' }).click();
  await page.getByRole('menuitemradio', { name: /Spanish/ }).click();
  await page.waitForFunction(() => document.querySelector('.player')?.getAttribute('data-engine') === 'remux', null, { timeout: 30000 });
  await playing('.player-full video');
  // Subtitles: cues come from the same server stream and match the position in the film.
  await player.hover();
  let sid = null;
  const onReq = (r) => {
    const m = r.url().match(/\/api\/remux\?.*\bsid=([\w-]+)/);
    if (m) sid = m[1];
  };
  page.on('request', onReq);
  await player.getByRole('button', { name: 'Subtitles' }).click();
  await page.getByRole('menuitemradio', { name: /English/ }).click();
  const cue = await page.waitForFunction(() => {
    const v = document.querySelector('.player-full video');
    const t = [...(v?.textTracks ?? [])].find((x) => x.mode === 'showing');
    const c = t?.activeCues?.[0];
    return c ? { text: c.text, now: v.currentTime } : null;
  }, null, { timeout: 30000 });
  page.off('request', onReq);
  const { text, now } = await cue.jsonValue();
  // The cue must be the one for this moment in the film: line n runs from (n-1)*5 s to (n-1)*5+4 s.
  const { base } = await (await fetch(`${APP}/api/remux/subs?sid=${sid}&from=0`)).json();
  const line = Number(text.match(/^English subtitle line (\d+)$/)?.[1]);
  const at = base + now;
  if (!line || at < (line - 1) * 5 - 0.3 || at > (line - 1) * 5 + 4.3) throw new Error(`cue "${text}" shown at film time ${at.toFixed(2)} s`);
  await page.screenshot({ path: join(OUT, '08c-subtitles.png') });
  await page.keyboard.press('Escape');
});

await step('one-connection plans: a slow track read is stopped before playback opens', async () => {
  // Movie 5004's next request hangs for 9 s, so the track read outlasts the player's 6 s wait.
  await fetch(`${MOCK}/__mock/slow?id=5004`);
  const t0 = Date.now();
  await page.goto(`${APP}/movies/5004`);
  // Leave the page at once (as if skipping it), then play straight from the list: no read is ready.
  await page.goto(`${APP}/movies`);
  await page.goto(`${APP}/movies/5004`);
  await page.getByRole('button', { name: /^Play$/ }).click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video', 2, 40000);
  const { requests } = await (await fetch(`${MOCK}/__mock/conns?id=5004`)).json();
  const reads = requests.filter((r) => r.by === 'ffmpeg' && r.start >= t0 - 1000);
  const plays = requests.filter((r) => r.by === 'player' && r.start >= t0 - 1000);
  if (!reads.length || !plays.length) throw new Error(`expected a track read and playback, got ${JSON.stringify(requests)}`);
  for (const p of plays) for (const r of reads) {
    if (p.start > r.start && (r.end === 0 || p.start < r.end - 50)) throw new Error(`playback opened while a track read was still open: ${JSON.stringify({ read: r, play: p })}`);
  }
  await page.keyboard.press('Escape');
});

await step('subtitles on request: playback starts at once, tracks are read when asked', async () => {
  // Movie 5012 is another two-language file. Keep its page from reading tracks, as when a movie is
  // started from Continue watching: nothing is known, so the player must not wait.
  await page.route('**/api/probe**', (r) => r.abort());
  await page.goto(`${APP}/movies/5012`);
  await page.waitForTimeout(500);
  await page.unroute('**/api/probe**');
  const t0 = Date.now();
  await page.getByRole('button', { name: /^Play$/ }).click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  if (Date.now() - t0 > 5000) throw new Error(`playback took ${Date.now() - t0} ms to start without known tracks`);
  const player = page.locator('.player-full');
  await player.hover();
  await player.getByRole('button', { name: 'Subtitles' }).click();
  await page.getByRole('menuitemradio', { name: 'Look for subtitles and audio…' }).click();
  await playing('.player-full video');
  await player.hover();
  await player.getByRole('button', { name: 'Subtitles' }).click();
  await page.getByRole('menuitemradio', { name: /^Spanish/ }).waitFor();
  await page.getByRole('menuitemradio', { name: /^English/ }).click();
  await page.waitForFunction(() => {
    const t = [...(document.querySelector('.player-full video')?.textTracks ?? [])].find((x) => x.mode === 'showing');
    return /^English subtitle line \d+$/.test(t?.activeCues?.[0]?.text ?? '');
  }, null, { timeout: 30000 });
  await page.keyboard.press('Escape');
});

await step('guide outage: saved copy kept, explained, and cleared when the guide returns', async () => {
  await fetch(`${MOCK}/__mock/guide?down=1`);
  try {
    await page.goto(`${APP}/settings`);
    const card = page.locator('section.card', { has: page.getByRole('heading', { name: 'TV guide' }) });
    await card.getByRole('button', { name: 'Save and load' }).click();
    await card.locator('.guide-outage', { hasText: 'returns “not found”' }).waitFor({ timeout: 30000 });
    await card.locator('.guide-outage', { hasText: 'Showing the copy saved' }).waitFor();
    // Listings from the saved copy still show in the guide.
    await page.goto(`${APP}/guide`);
    await page.locator('.guide-outage').waitFor();
    await page.locator('.guide-row, .guide-ch').first().waitFor();
  } finally {
    await fetch(`${MOCK}/__mock/guide?down=0`);
  }
  await page.goto(`${APP}/settings`);
  const card = page.locator('section.card', { has: page.getByRole('heading', { name: 'TV guide' }) });
  await card.getByRole('button', { name: 'Save and load' }).click();
  await page.waitForFunction(() => !document.querySelector('.guide-outage'), null, { timeout: 30000 });
});

await step('tidy Live TV: empty/finished slots hidden, regional versions grouped', async () => {
  await page.goto(`${APP}/live`);
  // 232 channels minus 2 hidden event slots (one empty, one ended) minus 4 grouped regional copies.
  await page.locator('.cat-item', { hasText: 'All channels' }).getByText('226').waitFor();
  await page.locator('.cat-item', { hasText: /^\s*Sports\s*\d+\s*$/ }).click();
  if (await page.locator('.channel-row', { hasText: 'NO EVENT STREAMING' }).count()) throw new Error('empty event slot listed');
  if (await page.locator('.channel-row', { hasText: 'SOCCER PPV 128' }).count()) throw new Error('finished event slot listed');
  await page.locator('.cat-item', { hasText: 'US | Local' }).click();
  const row = page.locator('.channel-row', { hasText: '5 versions' });
  await row.waitFor();
  if ((await row.locator('.ch-name').textContent()).trim().startsWith('MXC| AZTECA 7 HD') === false) throw new Error('expected the HD main version to represent the group');
  if (await page.locator('.channel-row', { hasText: 'ALTAMIRA' }).count()) throw new Error('regional copy listed separately');
  await row.click();
  const pick = page.locator('.version-pick select');
  await pick.selectOption({ label: 'Campeche' });
  await page.locator('.preview-title', { hasText: 'MXC| AZTECA 7 (CAMPECHE)' }).waitFor();
  await page.screenshot({ path: join(OUT, '03c-regional-versions.png') });
  // The settings bring everything back.
  const toggles = async () => {
    await page.goto(`${APP}/settings`);
    await page.getByLabel('Hide empty and finished event slots').click();
    await page.getByLabel('Group regional versions of a channel').click();
  };
  await toggles();
  await page.goto(`${APP}/live`);
  await page.locator('.cat-item', { hasText: 'All channels' }).getByText('232').waitFor();
  await toggles();
});

await step('events: every sport from event channels, feeds merged', async () => {
  await page.goto(`${APP}/live?cat=__events`);
  await page.locator('.sports-chips').waitFor();
  // Villa v Fulham is 5½ hours away: "Later today", or folded under "Coming days" late in the day.
  const card = page.locator('.event-card', { hasText: 'Aston Villa' });
  if (!(await card.count())) await page.locator('.sports-fold', { hasText: 'Coming days' }).click();
  await card.waitFor();
  // The Peacock slot and the "LIVE | ASTON VILLA VS. FULHAM" PPV slot are one event with two feeds.
  const feeds = await card.locator('.match-ch-name').allTextContents();
  if (!feeds.includes('Peacock 013') || !feeds.includes('SOCCER PPV 129')) throw new Error(`feeds ${feeds}`);
  await card.locator('.match-ch', { hasText: 'Peacock 013' }).click();
  await page.locator('.preview-title', { hasText: 'Peacock 013' }).waitFor();
  await page.screenshot({ path: join(OUT, '04c-events.png') });
});

await step('remote-control navigation (Fire TV style arrows/OK)', async () => {
  await page.goto(`${APP}/settings`);
  await page.getByLabel('Remote control navigation').check();
  await page.goto(`${APP}/live`);
  await page.locator('.channel-row').first().waitFor();
  // Live TV starts on the channel list (before any key: a key press leaves focus to the viewer).
  await page.waitForFunction(() => !!document.activeElement?.matches('.v-list'), null, { timeout: 5000 });
  const focused = () => page.evaluate(() => {
    const a = document.activeElement;
    return a ? `${a.tagName}|${a.getAttribute('role') ?? ''}|${(a.textContent ?? '').trim().slice(0, 30)}|${a.getAttribute('aria-label') ?? a.getAttribute('placeholder') ?? ''}` : '';
  });
  // Down the sidebar.
  await page.locator('.rail a', { hasText: 'Movies' }).first().focus();
  await page.keyboard.press('ArrowDown');
  if (!(await focused()).includes('Series')) throw new Error(`down from Movies → ${await focused()}`);
  // Live TV starts on the channel list; Right from the sidebar returns there, Left goes to categories.
  await page.locator('.rail a', { hasText: 'Live TV' }).first().focus();
  await page.keyboard.press('ArrowRight');
  if (!(await page.evaluate(() => !!document.activeElement?.matches('.v-list')))) throw new Error(`right from Live TV → ${await focused()}`);
  await page.keyboard.press('ArrowLeft');
  const inCats = await page.evaluate(() => !!document.activeElement?.closest('.cat-list'));
  if (!inCats) throw new Error(`left from the channel list → ${await focused()}`);
  // Sports today: Right from the category lands on the first match's first channel, never on a
  // team's follow star (always shown on a TV, which has no mouse), and Up/Down stay on the channels.
  await page.goto(`${APP}/live?cat=__sports`);
  await page.locator('.match-ch').first().waitFor({ timeout: 30000 });
  await page.addStyleTag({ content: '.follow-btn{opacity:1 !important}' });
  await page.locator('.cat-item', { hasText: 'Sports today' }).focus();
  await page.keyboard.press('ArrowRight');
  if (!(await page.evaluate(() => document.activeElement?.classList.contains('match-ch')))) throw new Error(`right from Sports today → ${await focused()}`);
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowDown');
    if (await page.evaluate(() => document.activeElement?.classList.contains('follow-btn'))) throw new Error('Down landed on a follow star');
  }
  await page.goto(`${APP}/live`);
  await page.locator('.channel-row').first().waitFor();
  // Up from the first channel reaches the controls above the list, not stuck in it.
  await page.locator('.v-list').focus();
  await page.keyboard.press('ArrowUp');
  if (!(await page.evaluate(() => !!document.activeElement?.closest('.col-head')))) throw new Error(`up from the first channel → ${await focused()}`);
  // The channel list moves its selection with Up/Down and opens the player with OK.
  await page.locator('.v-list[role="listbox"]').focus();
  const sel0 = await page.locator('.v-list [role="option"][aria-selected="true"] .ch-name').textContent();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  const sel2 = await page.locator('.v-list [role="option"][aria-selected="true"] .ch-name').textContent();
  if (sel0 === sel2) throw new Error('selection did not move');
  await page.keyboard.press('Enter');
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  await page.keyboard.press('Escape');
  await page.waitForURL(/\/live/);
  // Home rows: "See all" is the last tile of a row; rows remember where you were; Up/Down never
  // jump into the sidebar; Left lands on the current page in the sidebar.
  await page.goto(`${APP}/`);
  const row = page.locator('section.row-section', { has: page.getByRole('heading', { name: 'New releases' }) });
  await row.locator('.poster-btn').first().focus();
  for (let i = 0; i < 25 && !(await page.evaluate(() => document.activeElement?.classList.contains('see-all-tile'))); i++) await page.keyboard.press('ArrowRight');
  if (!(await page.evaluate(() => document.activeElement?.classList.contains('see-all-tile')))) throw new Error(`See all tile not reached: ${await focused()}`);
  await row.locator('.poster-btn').nth(2).focus();
  const third = await focused();
  await page.keyboard.press('ArrowDown');
  if (!(await page.evaluate(() => !!document.activeElement?.closest('section.row-section')))) throw new Error(`down from a row → ${await focused()}`);
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
  if (await page.evaluate(() => !!document.activeElement?.closest('.rail'))) throw new Error('Down from the last row jumped into the sidebar');
  for (let i = 0; i < 6 && !(await page.evaluate(() => !!document.activeElement?.closest('section.row-section h2, section.row-section')?.textContent?.includes('New releases'))); i++) await page.keyboard.press('ArrowUp');
  if ((await focused()) !== third) throw new Error(`back up into New releases → ${await focused()}, expected ${third}`);
  let leftFrom = '';
  for (let i = 0; i < 8 && !(await page.evaluate(() => !!document.activeElement?.closest('.rail'))); i++) {
    leftFrom = await focused();
    await page.keyboard.press('ArrowLeft');
  }
  if (!(await page.evaluate(() => document.activeElement?.getAttribute('aria-current') === 'page'))) throw new Error(`left into the sidebar → ${await focused()}`);
  await page.keyboard.press('ArrowRight');
  if ((await focused()) !== leftFrom) throw new Error(`back from the sidebar → ${await focused()}, expected ${leftFrom}`);
  await page.goto(`${APP}/live`);
  await page.locator('.channel-row').first().waitFor();
  // In a dialog, the arrows stay inside it.
  await page.locator('.channel-row').nth(4).click();
  await page.getByRole('button', { name: 'Wrong guide? Fix it' }).click();
  await page.locator('.modal').waitFor();
  for (let i = 0; i < 8; i++) await page.keyboard.press(i % 2 ? 'ArrowDown' : 'ArrowRight');
  if (!(await page.evaluate(() => !!document.activeElement?.closest('.modal')))) throw new Error('focus left the dialog');
  await page.keyboard.press('Escape');
  await page.goto(`${APP}/settings`);
  await page.getByLabel('Remote control navigation').uncheck();
});

await step('MPEG-TS live via mpegts.js', async () => {
  await page.evaluate(async () => {
    const raw = JSON.parse(localStorage.getItem('chilly.profiles'));
    raw.state.profiles[0].output = 'ts';
    localStorage.setItem('chilly.profiles', JSON.stringify(raw));
  });
  await page.goto(`${APP}/live`);
  await page.locator('.channel-row').nth(4).dblclick();
  await playing('.player-full video', 2, 40000);
  const engine = await page.locator('.player').getAttribute('data-engine');
  if (engine !== 'mpegts') throw new Error(`expected mpegts engine, got ${engine}`);
  await page.evaluate(async () => {
    const raw = JSON.parse(localStorage.getItem('chilly.profiles'));
    raw.state.profiles[0].output = 'm3u8';
    localStorage.setItem('chilly.profiles', JSON.stringify(raw));
  });
  await page.goto(`${APP}/`);
});

await step('TV guide grid', async () => {
  await page.locator('.rail-item', { hasText: 'TV Guide' }).click();
  await page.locator('.guide-prog').first().waitFor({ timeout: 30000 });
  await page.screenshot({ path: join(OUT, '05-guide.png') });
  await page.locator('.guide-prog.now').first().click();
  await page.getByRole('button', { name: /Watch live/ }).waitFor();
  await page.screenshot({ path: join(OUT, '05b-guide-programme.png') });
  await page.keyboard.press('Escape');
});

await step('reminder from guide', async () => {
  const future = page.locator('.guide-prog:not(.now):not(.past)').first();
  await future.click();
  await page.getByRole('button', { name: /Remind me/ }).click();
  await page.keyboard.press('Escape');
  await page.locator('.rail-item', { hasText: 'Home' }).click();
  await page.getByRole('heading', { name: 'Reminders' }).waitFor();
});

await step('catch-up playback (timeshift)', async () => {
  await page.locator('.rail-item', { hasText: 'Catch-up' }).click();
  await page.locator('.archive .epg-item .btn').first().waitFor({ timeout: 20000 });
  await page.screenshot({ path: join(OUT, '06-catchup.png') });
  await page.locator('.archive li:not(.now) .btn').first().click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video', 1.5, 40000);
  await page.keyboard.press('Escape');
});

await step('movie detail + playback + resume', async () => {
  await page.locator('.rail-item', { hasText: 'Movies' }).click();
  await page.locator('.poster-card').first().waitFor();
  await page.screenshot({ path: join(OUT, '07-movies.png') });
  await page.locator('.poster-card:has-text("Return of the") .poster-btn').first().click();
  await page.getByRole('button', { name: /^Play$/ }).click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video', 12, 40000);
  await page.keyboard.press('Escape');
  await page.waitForURL(/\/movies\/\d+/);
  await page.getByRole('button', { name: /Resume from/ }).waitFor({ timeout: 10000 });
  await page.screenshot({ path: join(OUT, '08-movie-detail.png') });
});

await step('MKV with AC3 audio (auto remux)', async () => {
  // Movie index 3 is an MKV with AC3 audio, which Chromium plays silently → engine must switch to remux.
  await page.goto(`${APP}/movies/5003`);
  await page.getByRole('button', { name: /^Play$/ }).click();
  await playing('.player-full video', 1);
  await page.waitForFunction(() => document.querySelector('.player')?.getAttribute('data-engine') === 'remux', null, { timeout: 20000 });
  await playing('.player-full video', 1.5, 30000);
  await page.keyboard.press('Escape');
});

await step('series + episode autoplay', async () => {
  await page.locator('.rail-item', { hasText: 'Series' }).click();
  await page.locator('.poster-card .poster-btn').first().click();
  await page.locator('.episode').first().waitFor();
  await page.screenshot({ path: join(OUT, '09-series.png') });
  await page.locator('.episode').first().click();
  await page.waitForURL(/\/play/);
  await playing('.player-full video');
  // Jump close to the end and wait for the next-episode countdown.
  await page.evaluate(() => {
    const v = document.querySelector('.player-full video');
    v.currentTime = v.duration - 1;
  });
  await page.locator('.next-up').waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: /Play now/ }).click();
  await page.waitForFunction(() => /E2/.test(document.querySelector('.player-title .t2')?.textContent ?? ''));
  await page.keyboard.press('Escape');
});

await step('continue watching on home', async () => {
  await page.locator('.rail-item', { hasText: 'Home' }).click();
  await page.getByRole('heading', { name: 'Continue watching' }).waitFor();
  await page.screenshot({ path: join(OUT, '10-home-continue.png') });
});

await step('global search incl. EPG', async () => {
  await page.locator('.rail-item', { hasText: 'Search' }).click();
  await page.getByLabel('Search', { exact: true }).fill('champions');
  await page.getByRole('heading', { name: 'On TV' }).waitFor({ timeout: 15000 });
  await page.getByLabel('Search', { exact: true }).fill('nova');
  await page.getByRole('heading', { name: 'Channels' }).waitFor();
  await page.screenshot({ path: join(OUT, '11-search.png') });
});

await step('multi-view with two streams', async () => {
  await page.locator('.rail-item', { hasText: 'Multi-View' }).click();
  for (const n of [0, 1]) {
    await page.locator('.mv-empty').first().click();
    await page.locator('.picker-list .overlay-ch').nth(n * 3).click();
  }
  await playing('.mv-tile:nth-child(1) video');
  await playing('.mv-tile:nth-child(2) video');
  const muted = await page.$$eval('.mv-tile video', (vs) => vs.map((v) => v.muted));
  if (muted.filter((m) => !m).length !== 1) throw new Error(`expected exactly one unmuted tile, got ${JSON.stringify(muted)}`);
  await page.screenshot({ path: join(OUT, '12-multiview.png') });
  await page.locator('.rail-item', { hasText: 'Home' }).click();
});

await step('parental lock on adult category', async () => {
  await page.locator('.rail-item', { hasText: 'Settings' }).click();
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await page.getByLabel('New PIN (4–8 digits)').fill('1234');
  await page.getByLabel('Repeat PIN').fill('1234');
  await page.getByRole('button', { name: 'Save PIN' }).click();
  await page.screenshot({ path: join(OUT, '13-settings.png'), fullPage: true });
  await page.evaluate(() => sessionStorage.removeItem('chilly.unlocked'));
  await page.goto(`${APP}/live`);
  await page.locator('.cat-item', { hasText: 'Adult XXX' }).click();
  await page.getByLabel('PIN').waitFor();
  await page.getByLabel('PIN').fill('0000');
  await page.getByText('Wrong PIN').waitFor();
  await page.getByLabel('PIN').fill('1234');
  await page.locator('.cat-item.active', { hasText: 'Adult XXX' }).waitFor();
});

await step('server recording', async () => {
  const now = Date.now();
  const res = await fetch(`${APP}/api/recordings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `${MOCK}/live/demo/demo/1.ts`, title: 'E2E recording', channel: 'Metro News 1', start: now, end: now + 12000 }),
  });
  if (!res.ok) throw new Error(`create failed ${res.status}`);
  await page.goto(`${APP}/recordings`);
  await page.getByText('E2E recording').waitFor();
  await page.getByRole('button', { name: /^Play$/ }).waitFor({ timeout: 40000 });
  await page.screenshot({ path: join(OUT, '14-recordings.png') });
  await page.getByRole('button', { name: /^Play$/ }).click();
  await playing('.player-full video', 1);
  await page.keyboard.press('Escape');
});

await step('M3U file playlist', async () => {
  const m3u = await (await fetch(`${MOCK}/get.php?username=demo&password=demo&type=m3u_plus`)).text();
  const file = join(dataDir, 'mock.m3u');
  writeFileSync(file, m3u);
  await page.goto(`${APP}/profiles`);
  await page.getByRole('button', { name: 'Add user' }).click();
  await page.getByRole('tab', { name: /M3U file/ }).click();
  await page.locator('input[type=file]').setInputFiles(file);
  await page.getByLabel('Name', { exact: true }).fill('M3U file');
  await page.getByRole('button', { name: 'Add & connect' }).click();
  await page.waitForURL(`${APP}/`);
  await page.locator('.rail-item', { hasText: 'Live TV' }).click();
  await page.locator('.channel-row').nth(1).click();
  await playing('.player-preview video');
  await page.locator('.channel-row .now-title').first().waitFor({ timeout: 30000 });
  await page.locator('.rail-item', { hasText: 'Series' }).click();
  await page.locator('.poster-card .poster-btn').first().click();
  await page.locator('.episode').first().waitFor();
});

await step('live channel with Dolby (AC-3) sound: converted by the server, not silent', async () => {
  // Browsers can't decode AC-3: the player notices picture without sound and switches to the
  // server's conversion (AAC), and remembers it for the channel.
  const audioPlaying = () => page.waitForFunction(() => {
    const v = document.querySelector('.player-full video');
    return !!v && v.webkitAudioDecodedByteCount > 20000 && document.querySelector('.player')?.getAttribute('data-engine') === 'remux';
  }, null, { timeout: 40000 });
  await page.goto(`${APP}/live`);
  await page.getByPlaceholder(/Filter .* channels/).fill('Arena Documentary 3');
  await page.locator('.channel-row', { hasText: 'Arena Documentary 3' }).first().dblclick();
  await page.waitForURL(/\/play/);
  await audioPlaying();
  await page.keyboard.press('Escape');
  await page.waitForURL(/\/live/);
  // Next time it starts on the conversion straight away.
  await page.getByPlaceholder(/Filter .* channels/).fill('Arena Documentary 3');
  const t0 = Date.now();
  await page.locator('.channel-row', { hasText: 'Arena Documentary 3' }).first().dblclick();
  await page.waitForURL(/\/play/);
  await audioPlaying();
  if (Date.now() - t0 > 15000) throw new Error('the second play waited for the silence check again');
  await page.keyboard.press('Escape');
});

await step('users: status, rename, choose at start, delete', async () => {
  await page.goto(`${APP}/profiles`);
  const cards = page.locator('.user-card:not(.add)');
  await cards.nth(1).waitFor();
  if ((await cards.count()) !== 2) throw new Error(`expected 2 users, got ${await cards.count()}`);
  // The Xtream account's status from the provider: active, days left, connections.
  const mock = cards.filter({ hasText: 'Mock provider' });
  await mock.locator('.user-status.tone-ok', { hasText: /Active · 1[12]\d days left/ }).waitFor({ timeout: 20000 });
  await mock.getByText('0 of 2 connections in use').waitFor();
  await page.screenshot({ path: join(OUT, '16b-users.png') });
  // Renaming (and a new colour) saves without reconnecting.
  const m3u = cards.filter({ hasText: 'M3U file' });
  await m3u.getByRole('button', { name: 'Edit M3U file' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Second user');
  await page.getByRole('radio', { name: 'Teal' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await cards.filter({ hasText: 'Second user' }).waitFor();
  if (!page.url().endsWith('/profiles')) throw new Error(`renaming left the Users screen: ${page.url()}`);
  // "Choose a user when the app opens": the app starts on the Users screen; picking one opens Home.
  await page.getByLabel('Choose a user when the app opens').check();
  await page.goto(`${APP}/`);
  await page.waitForURL(/\/profiles/);
  await page.getByRole('button', { name: /^Watch as Mock provider/ }).click();
  await page.waitForURL(`${APP}/`);
  await page.locator('.profile-chip', { hasText: 'Mock provider' }).waitFor();
  await page.locator('.row-section, .hero').first().waitFor();
  await page.goto(`${APP}/profiles`);
  await page.getByLabel('Choose a user when the app opens').uncheck();
  // Deleting asks first, then removes the user.
  await page.getByRole('button', { name: 'Delete Second user' }).click();
  await page.locator('.modal').getByRole('button', { name: 'Delete' }).click();
  await page.locator('.toast', { hasText: 'Deleted Second user' }).waitFor();
  if ((await cards.count()) !== 1) throw new Error('user not deleted');
  await cards.filter({ hasText: 'Mock provider' }).locator('.badge', { hasText: 'Current' }).waitFor();
});

await step('mobile layout', async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP}/`);
  await page.locator('.hero').waitFor();
  await page.screenshot({ path: join(OUT, '15-mobile-home.png') });
  await page.goto(`${APP}/live`);
  await page.locator('.channel-row').first().waitFor();
  await page.screenshot({ path: join(OUT, '16-mobile-live.png') });
});

await browser.close();
const failed = results.filter((r) => !r.ok);
const relevantErrors = consoleErrors.filter((e) => !/Failed to load resource|net::ERR_ABORTED|ERR_CONNECTION/.test(e));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (relevantErrors.length) console.log(`Console errors (${relevantErrors.length}):\n  ${[...new Set(relevantErrors)].slice(0, 15).join('\n  ')}`);
cleanup();
process.exit(failed.length ? 1 : 0);

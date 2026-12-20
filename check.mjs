// Opt-in integration check against a LOCAL native AIS-catcher viewer only.
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';

const port = Number(process.env.AIS_VIEWER_PORT || 8100);
assert.ok(Number.isInteger(port) && port > 0 && port < 65536, 'Invalid AIS_VIEWER_PORT');
const origin = `http://127.0.0.1:${port}/`;
const chart = new URL('pmtiles/puget.pmtiles', origin).href;
const start = new URL('?tab=map&lat=47.665&lon=-122.435&zoom=12.7&map_day=CharTiles&map_night=CharTiles&map_overlay=ENC+depths&map_overlay=ENC+marks', origin).href;
const overlays = ['ENC depths', 'ENC marks', 'ENC soundings (m)'];

const head = await fetch(chart, {method: 'HEAD', redirect: 'error'});
assert.equal(head.status, 200);
const size = Number(head.headers.get('content-length'));
assert.ok(size > 2 * 1024 * 1024);
assert.equal(head.headers.get('accept-ranges'), 'bytes');
assert.equal(head.headers.get('content-range'), null);
const etag = head.headers.get('etag');
assert.ok(etag, 'Missing native archive ETag');

const firstHead = await fetch(chart, {method: 'HEAD', headers: {Range: 'bytes=0-6'}});
assert.equal(firstHead.status, 206);
assert.equal(firstHead.headers.get('content-length'), '7');
assert.equal(firstHead.headers.get('content-range'), `bytes 0-6/${size}`);
assert.equal((await firstHead.arrayBuffer()).byteLength, 0);
const first = await fetch(chart, {headers: {Range: 'bytes=0-6'}});
assert.equal(first.status, 206);
assert.equal(first.headers.get('content-range'), `bytes 0-6/${size}`);
assert.equal(first.headers.get('etag'), etag);
assert.equal(await first.text(), 'PMTiles');

const suffix = await fetch(chart, {headers: {Range: 'bytes=-512'}});
assert.equal(suffix.status, 206);
assert.equal(suffix.headers.get('content-range'), `bytes ${size - 512}-${size - 1}/${size}`);
const tail = await fetch(chart, {headers: {Range: `bytes=${size - 512}-`}});
assert.equal(tail.status, 206);
const suffixBytes = await suffix.arrayBuffer();
assert.equal(suffixBytes.byteLength, 512);
assert.deepEqual(suffixBytes, await tail.arrayBuffer());
for (const range of ['bytes=-0', 'bytes=-', 'bytes=8-7', `bytes=${size}-`, 'bytes=0-2097152', 'bytes=0-1,3-4']) {
  const rejected = await fetch(chart, {headers: {Range: range}});
  assert.equal(rejected.status, 416, range);
  assert.equal(rejected.headers.get('content-range'), `bytes */${size}`, range);
  await rejected.body?.cancel();
}
const missing = await fetch(new URL('pmtiles/chartiles-test-missing.pmtiles', origin));
assert.equal(missing.status, 404);
await missing.body?.cancel();

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1250, height: 800}});
  const errors = [];
  let ranges = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url() === chart && response.status() === 206) ranges++;
  });
  await page.goto(start);
  await page.waitForFunction(() => typeof window.ol?.source?.PMTilesVector === 'function');
  await page.waitForFunction(() => window.AISCatcher?.PLUGIN_API_VERSION >= 5);
  await page.getByText('CharTiles · NOAA ENC · 15 Dec 2026 · Experimental · Not for navigation', {exact: true}).waitFor();
  await page.evaluate(() => AISCatcher.closeDialog());
  await page.waitForFunction(() => Object.keys(window.AISCatcher?.shipsDB || {}).length > 0);
  const last = await page.evaluate(() => Math.max(...Object.values(AISCatcher.shipsDB).map(s => s.raw.last_signal)));
  await page.waitForFunction(t => Object.values(AISCatcher.shipsDB).some(s => s.raw.last_signal > t), last, {timeout: Number(process.env.AIS_TIMEOUT_MS || 20000)});
  assert.ok(ranges > 1, 'Expected native PMTiles range responses');
  const selection = () => page.evaluate(() => ({
    day: AISCatcher.settings.map_day,
    night: AISCatcher.settings.map_night,
    overlays: AISCatcher.settings.map_overlay,
  }));
  const assertSelection = async (soundings = false) => {
    const selected = await selection();
    assert.equal(selected.day, 'CharTiles');
    assert.equal(selected.night, 'CharTiles');
    for (const name of overlays) {
      assert.equal(selected.overlays.filter(value => value === name).length,
        name === 'ENC soundings (m)' ? Number(soundings) : 1, name);
    }
  };
  await assertSelection();
  if (process.env.AIS_SCREENSHOT === '1') {
    await page.screenshot({path: 'build/ais.png'}); // local only; may contain vessel positions
  }
  await page.locator('[data-action=openMapSettings]').first().click();
  for (const name of overlays) {
    const box = page.locator(`input[name="${name}"]`);
    const enabled = await box.isChecked();
    assert.equal(enabled, name !== 'ENC soundings (m)');
    await box.setChecked(!enabled, {timeout: 3500});
    await page.waitForFunction(({name, enabled}) => AISCatcher.settings.map_overlay.includes(name) === !enabled, {name, enabled});
    await box.setChecked(enabled);
  }
  // Deliberately leave soundings enabled and confirm both URL deduplication
  // and persistence; the test operates in a new, disposable browser context.
  await page.locator('input[name="ENC soundings (m)"]').setChecked(true);
  await assertSelection(true);
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto(start);
    await page.waitForFunction(() => window.AISCatcher?.settings?.map_day === 'CharTiles');
    await page.getByText('CharTiles · NOAA ENC · 15 Dec 2026 · Experimental · Not for navigation', {exact: true}).waitFor();
    await assertSelection(true);
  }
  await page.goto(new URL('?tab=map', origin).href);
  await page.waitForFunction(() => window.AISCatcher?.settings?.map_day === 'CharTiles');
  await page.getByText('CharTiles · NOAA ENC · 15 Dec 2026 · Experimental · Not for navigation', {exact: true}).waitFor();
  await assertSelection(true);
  assert.deepEqual(errors, []);
  await page.close();

  // Browser-only failure injection. No archive or server is modified.
  const failedHeaderPage = await browser.newPage();
  await failedHeaderPage.route(chart, route => route.fulfill({status: 503, body: 'test header failure'}));
  await failedHeaderPage.goto(start);
  await failedHeaderPage.getByText('CharTiles · Chart header did not load · Not for navigation', {exact: true}).waitFor({timeout: 25000});
  await failedHeaderPage.close();

  // The first header request starts at byte zero; deny subsequent data ranges.
  const failedTilePage = await browser.newPage();
  let denied = 0;
  await failedTilePage.route(chart, route => {
    const range = route.request().headers().range;
    if (range && !range.startsWith('bytes=0-')) {
      denied++;
      return route.fulfill({status: 503, body: 'test tile failure'});
    }
    return route.continue();
  });
  await failedTilePage.goto(start);
  await failedTilePage.waitForFunction(() => window.AISCatcher?.PLUGIN_API_VERSION >= 5);
  await failedTilePage.evaluate(() => AISCatcher.closeDialog());
  await failedTilePage.getByText('CharTiles · Chart tile failed to load · Not for navigation', {exact: true}).waitFor({timeout: 25000});
  assert.ok(denied > 0);
  await failedTilePage.close();
  console.log('Native range responses, live AIS, overlays, reload persistence and injected chart warnings verified.');
} finally {
  await browser.close();
}

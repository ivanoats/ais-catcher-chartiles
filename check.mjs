// Run with the preview and local receiver active. Uses a clean browser profile.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';

import {start} from './serve.mjs';

const native = process.argv.includes('--native');
const origin = `http://127.0.0.1:${Number(process.env.PREVIEW_PORT || (native ? 18112 : 18110))}`;
const chart = origin + (native ? '/pmtiles/0.pmtiles' : '/puget.pmtiles');
const head = await fetch(chart, {method: 'HEAD', headers: {Range: 'bytes=0-6'}});
assert.equal(head.status, 200);
const size = Number(head.headers.get('content-length'));
assert.ok(size > 512);
assert.equal(head.headers.get('content-range'), null);
const suffix = await fetch(chart, {headers: {Range: 'bytes=-512'}});
assert.equal(suffix.status, 206);
assert.equal(suffix.headers.get('content-range'), `bytes ${size - 512}-${size - 1}/${size}`);
const tail = await fetch(chart, {headers: {Range: `bytes=${size - 512}-`}});
assert.deepEqual(await suffix.arrayBuffer(), await tail.arrayBuffer());
for (const range of ['bytes=-0', 'bytes=-', 'bytes=8-7', `bytes=${size}-`]) {
  const invalid = await fetch(chart, {headers: {Range: range}});
  assert.equal(invalid.status, 416);
  assert.equal(invalid.headers.get('content-range'), `bytes */${size}`);
}
if (!native) {
  for (const path of ['//example.invalid', '/%2Fexample.invalid', '/api/test?bad=%ZZ']) {
    const rejected = await fetch(`${origin}${path}`, {redirect: 'manual'});
    assert.equal(rejected.status, 400);
  }
  const script = await fetch(`${origin}/script.js`, {headers: {'Accept-Encoding': 'identity'}});
  assert.equal(script.status, 200);
  assert.equal(script.headers.get('content-encoding'), null);
  await script.body.cancel();
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1250, height: 800}});
  const errors = [];
  let ranges = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url() === chart && response.status() === 206) ranges++;
  });
  await page.goto(native ? origin + start : origin);
  await page.waitForFunction(() => Object.keys(window.AISCatcher?.shipsDB || {}).length > 0);
  await page.evaluate(() => window.AISCatcher.closeDialog());
  const last = await page.evaluate(() => Math.max(...Object.values(AISCatcher.shipsDB).map(s => s.raw.last_signal)));
  await page.waitForFunction(t => Object.values(AISCatcher.shipsDB).some(s => s.raw.last_signal > t), last, {timeout: Number(process.env.AIS_TIMEOUT_MS || 20000)});
  assert.ok(ranges > 1);
  assert.equal(await page.evaluate(() => AISCatcher.settings.map_day), 'CharTiles');
  await page.screenshot({path: 'build/ais.png'});
  await page.locator('[data-action=openMapSettings]').first().click();
  for (const name of ['ENC depths', 'ENC marks', 'ENC soundings (m)']) {
    const box = page.locator(`input[name="${name}"]`);
    const enabled = await box.isChecked();
    assert.equal(enabled, name !== 'ENC soundings (m)');
    await box.setChecked(!enabled, {timeout: 3500});
    assert.equal(await page.evaluate(n => AISCatcher.settings.map_overlay.includes(n), name), !enabled);
    await box.setChecked(enabled);
  }
  assert.deepEqual(errors, []);
  console.log('Live AIS update,', ranges, 'range responses, and all three overlay switches verified.');
} finally {
  await browser.close();
}

// Run with the preview and local receiver active. Uses a clean browser profile.
import {chromium} from '@playwright/test';
import assert from 'node:assert/strict';

const browser = await chromium.launch();
try {
  const page = await browser.newPage({viewport: {width: 1250, height: 800}});
  const errors = [];
  let ranges = 0;
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url().endsWith('/puget.pmtiles') && response.status() === 206) ranges++;
  });
  await page.goto('http://127.0.0.1:18110/');
  await page.waitForFunction(() => Object.keys(window.AISCatcher?.shipsDB || {}).length > 0);
  await page.evaluate(() => window.AISCatcher.closeDialog());
  const last = await page.evaluate(() => Math.max(...Object.values(AISCatcher.shipsDB).map(s => s.raw.last_signal)));
  await page.waitForFunction(t => Object.values(AISCatcher.shipsDB).some(s => s.raw.last_signal > t), last, {timeout: 20000});
  assert.ok(ranges > 1);
  assert.equal(await page.evaluate(() => AISCatcher.settings.map_day), 'CharTiles');
  await page.screenshot({path: 'build/ais.png'});
  await page.locator('[data-action=openMapSettings]').first().click();
  for (const name of ['ENC depths', 'ENC marks', 'ENC soundings (m)']) {
    const box = page.locator('input[name="' + name + '"]');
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

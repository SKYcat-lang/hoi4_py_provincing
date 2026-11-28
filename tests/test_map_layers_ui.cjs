// Run with tests/building_ui_server.py and Playwright available through NODE_PATH.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

(async () => {
  const browser = await chromium.launch({headless: true, channel: 'msedge'});
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.pywebview = {api: new Proxy({}, {get: (_, method) => (...args) =>
      fetch(`/api/${method}`, {method: 'POST', body: JSON.stringify(args)}).then(response => response.json())})};
  });
  await page.route('**/api/load_victory_points', route => route.fulfill({json: {
    ok: true, markers: [{provinceId: 1, stateId: 10, value: 50, x: 50.5, y: 60.5}],
    missingProvinceIds: [], gameRoot: 'vanilla fixture',
  }}));
  try {
    await page.goto('http://127.0.0.1:8768/index.html');
    await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')));
    await page.locator('#btn-open').click();
    await page.waitForFunction(() => state.loaded);
    await page.evaluate(() => {
      state.countryColors.set('AAA', [200, 40, 60]);
      countryOverlay.invalidate();
    });
    const readBasePixel = () => page.evaluate(() => Array.from(ctx.getImageData(50, 60, 1, 1).data));
    await page.locator('#layer-country-colors-toggle').check();
    await page.waitForFunction(() => countryOverlay.fillRevision === countryOverlay.revision);
    assert.deepEqual(await readBasePixel(), [200, 40, 60, 255]);
    assert.equal(await page.locator('#country-fill-canvas').count(), 0);
    await page.locator('#tab-state').click();
    assert.deepEqual(await readBasePixel(), await page.evaluate(() => [...state.states[0].color, 255]));
    // A completed async country refresh must retain the currently selected view.
    await page.evaluate(() => {countryOverlay.invalidate(); countryOverlay.schedule();});
    await page.waitForFunction(() => countryOverlay.fillRevision === countryOverlay.revision);
    assert.deepEqual(await readBasePixel(), await page.evaluate(() => [...state.states[0].color, 255]));
    await page.evaluate(() => {
      state.stateById.get(10).color = [12, 190, 90];
      refreshStateImageIfActive();
    });
    assert.deepEqual(await readBasePixel(), [12, 190, 90, 255]);
    await page.locator('#tab-region').click();
    assert.deepEqual(await readBasePixel(), [0, 0, 0, 255]); // Unassigned fixture region.
    await page.locator('#tab-province').click();
    assert.deepEqual(await readBasePixel(), [200, 40, 60, 255]);
    await page.evaluate(() => {
      state.pixelBuf.set([99, 100, 101, 255], (60 * state.width + 50) * 4);
      flushCanvas();
    });
    assert.deepEqual(await readBasePixel(), [99, 100, 101, 255]);
    assert.deepEqual(await page.evaluate(() => getPixel(51, 60)), [80, 130, 95]);
    await page.locator('#layer-victory-points-toggle').check();
    await page.waitForFunction(() => !victoryPointOverlay.busy && victoryPointOverlay.markers !== null);
    await page.waitForFunction(() => !document.querySelector('#victory-point-overlay-canvas').hidden);
    assert.match(await page.locator('#victory-points-feedback').innerText(), /1개/);
    assert.equal(await page.locator('#victory-point-overlay-canvas').evaluate(element => getComputedStyle(element).pointerEvents), 'none');
    await page.evaluate(() => {state.zoom = 2; state.panX = 100; state.panY = 100; applyTransform();});
    await page.waitForFunction(() => victoryPointOverlay.frame === 0);
    assert.ok(await page.evaluate(() => {
      const context = document.querySelector('#victory-point-overlay-canvas').getContext('2d');
      return context.getImageData(193, 213, 70, 20).data.some((value, index) => index % 4 === 3 && value);
    }));
    if (process.env.MAP_LAYERS_SCREENSHOT) await page.screenshot({path: process.env.MAP_LAYERS_SCREENSHOT});
    await page.locator('#layer-victory-points-toggle').uncheck();
    await page.waitForFunction(() => document.querySelector('#victory-point-overlay-canvas').hidden);
    await page.locator('#layer-country-colors-toggle').uncheck();
    assert.deepEqual(await page.evaluate(() => Array.from(ctx.getImageData(51, 60, 1, 1).data)), [80, 130, 95, 255]);
    assert.deepEqual(errors, []);
    console.log('PASS: country base palette, state/region precedence, brush edits, victory-point toggle and transforms');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});

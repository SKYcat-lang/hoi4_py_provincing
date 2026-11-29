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

    // Border labels, white/yellow defaults, and dropdown RGB palette verification
    assert.equal((await page.locator('label[for="layer-province-border-toggle"]').innerText()).trim(), '프로빈스 경계 보기');
    assert.equal((await page.locator('label[for="layer-state-border-toggle"]').innerText()).trim(), '스테이트 경계 보기');
    assert.equal((await page.locator('label[for="layer-country-border-toggle"]').innerText()).trim(), '국가 경계 보기');
    assert.deepEqual(await page.evaluate(() => state.provinceBorderRgb), [255, 255, 255]);
    assert.deepEqual(await page.evaluate(() => state.stateBorderRgb), [255, 255, 255]);
    assert.deepEqual(await page.evaluate(() => state.countryBorderRgb), [255, 255, 0]);
    assert.equal(await page.locator('#layer-province-border-width').inputValue(), '0.65');
    assert.equal(await page.locator('#layer-state-border-width').inputValue(), '2.5');
    assert.equal(await page.locator('#layer-country-border-width').inputValue(), '3.5');

    const stateColorBtn = page.locator('[data-border-color-trigger="state"]');
    await stateColorBtn.click();
    assert.equal(await page.locator('#layer-state-border-toggle').isChecked(), false);
    assert.equal(await page.locator('#border-color-drawer-state').isHidden(), false);
    await page.locator('#border-color-drawer-state input[data-ch="0"]').fill('10');
    await page.locator('#border-color-drawer-state input[data-ch="1"]').fill('220');
    await page.locator('#border-color-drawer-state input[data-ch="2"]').fill('140');
    assert.deepEqual(await page.evaluate(() => state.stateBorderRgb), [10, 220, 140]);
    await page.locator('#border-color-drawer-state .border-color-reset').click();
    assert.deepEqual(await page.evaluate(() => state.stateBorderRgb), [255, 255, 255]);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#border-color-drawer-state').isHidden(), true);

    assert.deepEqual(errors, []);
    console.log('PASS: country base palette, state/region precedence, brush edits, victory-point toggle, border labels & RGB palette');
  } finally {
    await browser.close();
  }
})().catch(error => {console.error(error); process.exitCode = 1;});

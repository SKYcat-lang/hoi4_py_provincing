// Run tests/railway_ui_server.py first. Uses its disposable map and real Python API.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');

(async () => {
  const browser = await chromium.launch({headless: true, channel: 'msedge'});
  const page = await browser.newPage({viewport: {width: 1440, height: 1000}});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.pywebview = {api: new Proxy({}, {get: (_, method) => (...args) =>
      fetch(`/api/${method}`, {method: 'POST', body: JSON.stringify(args)}).then(response => response.json())})};
  });
  const snapshot = () => page.evaluate(() => window.pywebview.api.supply_snapshot());
  const mapPoint = (x, y) => page.evaluate(([x, y]) => {
    const rect = canvas.getBoundingClientRect();
    return [rect.left + (x + 0.5) * state.zoom, rect.top + (y + 0.5) * state.zoom];
  }, [x, y]);
  const clickMap = async (x, y, button = 'left') => page.mouse.click(...await mapPoint(x, y), {button});
  const waitMutation = () => page.waitForFunction(() => !state.supplyMutationBusy && !state.historyBusy);
  const label = index => page.locator(`.supply-rail-route[data-railway-index="${index}"] .supply-rail-level`).first();
  try {
    await page.goto('http://127.0.0.1:8770/index.html');
    await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')));
    await page.locator('#btn-open').click();
    await page.waitForFunction(() => state.loaded);
    await page.evaluate(() => {setMode('supply'); state.zoom = 3; state.panX = 70; state.panY = 100; applyTransform();});
    await page.waitForFunction(() => state.supplyCentroids && state.supplyWarningsLoaded);
    assert.equal(await page.locator('#btn-supply-tool-hub, #btn-supply-tool-rail').count(), 0);
    assert.equal(await page.locator('#supply-rail-controls').isVisible(), true);
    const before = await snapshot();
    await clickMap(10, 95);
    await page.mouse.move(...await mapPoint(150, 95));
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), [5], 'hover must not draw');
    await clickMap(150, 95);
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), [5, 6, 7]);
    assert.deepEqual((await snapshot()).railways, before.railways, 'draft stays local until Apply');
    await page.locator('#btn-supply-rail-finish').click();
    await waitMutation();
    assert.deepEqual((await snapshot()).railways.at(-1), {level: 1, provinces: [5, 6, 7]});
    assert.equal((await snapshot()).saved, before.saved, 'Apply stages the change until Save');

    await clickMap(10, 110, 'right');
    await waitMutation();
    assert.ok((await snapshot()).nodes.some(node => node.province === 5));
    await clickMap(10, 110, 'right');
    await waitMutation();
    assert.equal((await snapshot()).nodes.filter(node => node.province === 5).length, 1);
    assert.equal(await label(0).textContent(), 'Lv.2');
    await label(0).click();
    await waitMutation();
    assert.equal((await snapshot()).railways[0].level, 3);
    assert.equal(await label(0).textContent(), 'Lv.3');
    await label(0).click({button: 'right'});
    await waitMutation();
    assert.equal((await snapshot()).railways[0].level, 2);
    assert.equal((await snapshot()).nodes.length, 2, 'rail right-click must not add a hub');
    await page.evaluate(() => undo());
    assert.equal((await snapshot()).railways[0].level, 3);
    await page.evaluate(() => redo());
    assert.equal((await snapshot()).railways[0].level, 2);
    for (let count = 0; count < 5; count++) {await label(0).click(); await waitMutation();}
    assert.equal((await snapshot()).railways[0].level, 5);
    for (let count = 0; count < 6; count++) {await label(0).click({button: 'right'}); await waitMutation();}
    assert.equal((await snapshot()).railways[0].level, 1);
    const colors = await page.locator('.supply-rail-route').evaluateAll(groups => groups.map(group => group.querySelector('.supply-rail')?.style.stroke));
    assert.notEqual(colors[0], colors[1]);
    const first = await label(0).boundingBox(), second = await label(1).last().boundingBox();
    assert.ok(Math.abs(first.y - second.y) >= 10, 'overlap lanes must remain independently clickable');

    // A right drag remains pan, including when starting on an existing railway.
    const levelBeforePan = (await snapshot()).railways[0].level;
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
    await page.mouse.down({button: 'right'});
    await page.mouse.move(first.x + first.width / 2 + 30, first.y + first.height / 2 + 20);
    await page.mouse.up({button: 'right'});
    await waitMutation();
    assert.equal((await snapshot()).railways[0].level, levelBeforePan);
    assert.equal(await page.evaluate(() => state.panX), 100);

    await clickMap(10, 115); await clickMap(150, 115);
    await clickMap(70, 115); // Backtrack to province 6 without leaving a disconnected tail.
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), [5, 6]);
    await clickMap(220, 115); // Sea endpoint is rejected atomically.
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), [5, 6]);
    await page.locator('#btn-supply-rail-cancel').click();
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), []);
    const failedBefore = await snapshot();
    await page.route('**/api/upsert_supply_railway', route => route.fulfill({json: {ok: false, error: 'test failure'}}));
    await label(0).click(); await waitMutation();
    assert.deepEqual((await snapshot()).railways, failedBefore.railways);
    await page.unroute('**/api/upsert_supply_railway');
    // Shift-click deletes the actual target, even if another railway is selected.
    const beforeDelete = await snapshot();
    await page.evaluate(() => beginSupplyRailEdit(2));
    await label(0).click({modifiers: ['Shift']}); await waitMutation();
    assert.deepEqual((await snapshot()).railways, beforeDelete.railways.slice(1));
    assert.deepEqual((await snapshot()).nodes, beforeDelete.nodes);
    await page.evaluate(() => undo());
    assert.deepEqual((await snapshot()).railways, beforeDelete.railways);
    await page.evaluate(() => redo());
    assert.deepEqual((await snapshot()).railways, beforeDelete.railways.slice(1));
    await page.evaluate(() => undo());

    // The hub marker wins when it overlaps railway endpoints.
    await page.locator('.supply-hub[data-province-id="1"]').click({modifiers: ['Shift']});
    await waitMutation();
    assert.deepEqual((await snapshot()).nodes, beforeDelete.nodes.filter(node => node.province !== 1));
    assert.deepEqual((await snapshot()).railways, beforeDelete.railways);
    await page.evaluate(() => undo());
    assert.deepEqual((await snapshot()).nodes, beforeDelete.nodes);
    await page.evaluate(() => redo());
    assert.ok(!(await snapshot()).nodes.some(node => node.province === 1));
    await page.evaluate(() => undo());

    // A rejected deletion restores both the route and the draft being edited.
    await page.evaluate(() => beginSupplyRailEdit(2));
    const previousDraft = await page.evaluate(() => [...state.supplyRailDraft]);
    await page.route('**/api/delete_supply_railway', route => route.fulfill({json: {ok: false, error: 'test failure'}}));
    await label(0).click({modifiers: ['Shift']}); await waitMutation();
    assert.deepEqual((await snapshot()).railways, beforeDelete.railways);
    assert.deepEqual(await page.evaluate(() => state.supplyRailDraft), previousDraft);
    assert.equal(await page.evaluate(() => state.supplyEditingRailIndex), 2);
    await page.unroute('**/api/delete_supply_railway');
    await page.locator('#btn-supply-rail-cancel').click();
    await page.evaluate(() => {state.zoom = 2; applyTransform();});
    assert.equal(await label(0).evaluate(element => getComputedStyle(element).fontSize), '10px');
    const saved = await page.evaluate(() => window.pywebview.api.commit_save(null, null));
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.notEqual((await snapshot()).saved, before.saved);
    if (process.env.RAILWAY_SCREENSHOT) await page.screenshot({path: process.env.RAILWAY_SCREENSHOT});
    assert.deepEqual(errors, []);
    console.log('PASS: click path, Apply, hubs, levels/bounds, Shift-delete hub/rail, undo/redo, overlap targeting, pan, rejection, save');
  } finally {await browser.close();}
})().catch(error => {console.error(error); process.exitCode = 1;});

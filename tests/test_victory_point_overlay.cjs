const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {test} = require('node:test');
const vm = require('node:vm');
const source = readFileSync(require('node:path').join(__dirname, '../web/victory-point-overlay.js'), 'utf8');
const payload = {ok: true, markers: [{x: 20.5, y: 10.5, value: 50}], missingProvinceIds: [], gameRoot: 'vanilla'};

function fixture(load = async () => payload) {
  const element = () => ({checked: true, style: {}, handlers: {},
    addEventListener(name, handler) { this.handlers[name] = handler; }});
  const draws = [];
  const context = new Proxy({}, {get: (target, key) => target[key] || ((...args) => draws.push([key, ...args]))});
  const map = {loaded: true, mode: 'state', panX: 3, panY: 4, zoom: 2};
  const options = {canvas: {...element(), getContext: () => context}, toggle: element(),
    folderButton: element(), feedback: element(), viewport: {clientWidth: 800, clientHeight: 600},
    getMapState: () => map, load, report() {}};
  const environment = vm.createContext({options, window: {devicePixelRatio: 2},
    ResizeObserver: class {observe() {}}, requestAnimationFrame: () => 1});
  vm.runInContext(source, environment);
  return {overlay: vm.runInContext('new VictoryPointOverlay(options)', environment), options, map, draws};
}

test('markers follow pan/zoom, keep a fixed radius and value, and cull outside the viewport', async () => {
  const {overlay, options, map, draws} = fixture();
  await overlay.loadMarkers(false);
  overlay.render();
  assert.equal(options.canvas.hidden, false);
  assert.equal(options.canvas.width, 1600);
  assert.deepEqual(draws.find(call => call[0] === 'arc').slice(1, 4), [44, 25, 3.5]);
  assert.deepEqual(draws.find(call => call[0] === 'fillText'), ['fillText', '50', 52, 25]);
  draws.length = 0;
  map.zoom = 4; map.panX = 10;
  overlay.render();
  assert.deepEqual(draws.find(call => call[0] === 'arc').slice(1, 4), [92, 46, 3.5]);
  draws.length = 0; map.panX = 5000;
  overlay.render();
  assert.equal(draws.some(call => call[0] === 'arc'), false);
});

test('toggle hides markers and reuses loaded data; map reset clears the old overlay', async () => {
  let loads = 0;
  const {overlay, options} = fixture(async () => {loads++; return payload;});
  await overlay.loadMarkers(false);
  options.toggle.checked = false; overlay.render();
  assert.equal(options.canvas.hidden, true);
  options.toggle.checked = true; options.toggle.handlers.change(); overlay.render();
  assert.equal(options.canvas.hidden, false);
  assert.equal(loads, 1);
  overlay.reset();
  assert.equal(options.canvas.hidden, true);
  assert.equal(overlay.markers, null);
});

test('map reset discards a stale response and unchecking during loading stays hidden', async () => {
  let resolve;
  const {overlay, options} = fixture(() => new Promise(done => {resolve = done;}));
  const stale = overlay.loadMarkers(false);
  overlay.reset(); resolve(payload); await stale;
  assert.equal(overlay.markers, null);
  const current = overlay.loadMarkers(false);
  options.toggle.checked = false; resolve(payload); await current;
  overlay.render();
  assert.equal(options.canvas.hidden, true);
  assert.equal(options.folderButton.disabled, false);
});

test('missing game files and bridge failures are visible; no map skips the bridge', async () => {
  for (const load of [async () => ({ok: false, error: '게임 경로 없음'}), async () => {throw Error('연결 실패');}]) {
    const {overlay, options} = fixture(load);
    await overlay.loadMarkers(false);
    assert.match(options.feedback.textContent, /없음|실패/);
    assert.equal(options.folderButton.disabled, false);
    assert.equal(overlay.markers, null);
  }
  const {overlay, options, map} = fixture(() => {throw Error('unexpected');});
  map.loaded = false;
  await overlay.loadMarkers(false);
  assert.match(options.feedback.textContent, /먼저 맵/);
});

test('sourceSelect switches between mod and vanilla, reloadIfActive refreshes, and erased markers use warning color', async () => {
  const calls = [];
  const element = () => ({checked: true, value: 'mod', style: {}, handlers: {},
    addEventListener(name, handler) { this.handlers[name] = handler; }});
  const styles = [];
  const context = new Proxy({}, {
    set(target, key, value) {
      target[key] = value;
      if (key === 'fillStyle') styles.push(value);
      return true;
    },
    get: (target, key) => target[key] || (() => {}),
  });
  const sourceSelect = element();
  const options = {
    canvas: {...element(), getContext: () => context},
    toggle: element(),
    sourceSelect,
    folderButton: element(),
    feedback: element(),
    viewport: {clientWidth: 800, clientHeight: 600},
    getMapState: () => ({loaded: true, mode: 'province', panX: 0, panY: 0, zoom: 1}),
    load: async (pick, src) => {
      calls.push([pick, src]);
      return {
        ok: true,
        sourceLabel: src === 'vanilla' ? '바닐라 원본' : '현재 모드',
        markers: [{x: 10.5, y: 10.5, value: 15, erased: src === 'mod'}],
        erasedCount: src === 'mod' ? 1 : 0,
        missingProvinceIds: [],
        gameRoot: 'root',
      };
    },
    report() {},
  };
  const environment = vm.createContext({
    options, window: {devicePixelRatio: 1},
    ResizeObserver: class {observe() {}}, requestAnimationFrame: () => 1,
  });
  vm.runInContext(source, environment);
  const overlay = vm.runInContext('new VictoryPointOverlay(options)', environment);
  await overlay.loadMarkers(false);
  overlay.render();
  assert.deepEqual(calls, [[false, 'mod']]);
  assert.match(options.feedback.textContent, /현재 모드/);
  assert.match(options.feedback.textContent, /덮어씀 1개/);
  assert.ok(styles.includes('#ff8a65'));

  styles.length = 0;
  sourceSelect.value = 'vanilla';
  sourceSelect.handlers.change();
  await new Promise(resolve => setImmediate(resolve));
  overlay.render();
  assert.deepEqual(calls[1], [false, 'vanilla']);
  assert.match(options.feedback.textContent, /바닐라 원본/);
  assert.ok(styles.includes('#ffe082'));

  overlay.reloadIfActive();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.length, 3);
});

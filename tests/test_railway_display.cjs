const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const source = readFileSync(require('node:path').join(__dirname, '../web/railway-display.js'), 'utf8');
function build(railways, points, zoom = 1) {
  const environment = vm.createContext({railways, points, zoom});
  vm.runInContext(source, environment);
  return vm.runInContext('buildRailwayDisplay(railways, id => points[id], zoom)', environment);
}
test('nearby railways use different colors and reversed overlapping routes get separate lanes', () => {
  const routes = [{level: 2, provinces: [1, 2]}, {level: 3, provinces: [2, 1]}, {level: 1, provinces: [3, 4]}];
  const points = {1: [0, 0], 2: [100, 0], 3: [0, 10], 4: [100, 10]};
  const output = build(routes, points);
  assert.equal(new Set(output.map(route => route.color)).size, 3);
  assert.equal(output[0].segments[0].start[1], -7);
  assert.equal(output[1].segments[0].end[1], 7);
  const zoomed = build(routes, points, 4);
  assert.equal(zoomed[0].segments[0].start[1] * 4, -7);
  assert.equal(zoomed[0].color, output[0].color);
  assert.deepEqual(points[1], [0, 0]);
});
test('missing intermediate locations do not invent a connecting railway; empty and repeated points are safe', () => {
  const output = build([{level: 1, provinces: [1, 99, 2]}, {level: 1, provinces: [1, 1]},
    {level: 1, provinces: []}], {1: [0, 0], 2: [10, 10]});
  assert.ok(output.every(route => route.segments.length === 0));
});

test('dense overlaps do not wrap a fixed palette back to the same color', () => {
  const routes = Array.from({length: 45}, () => ({level: 1, provinces: [1, 2]}));
  const output = build(routes, {1: [0, 0], 2: [10, 0]});
  assert.equal(new Set(output.map(route => route.color)).size, 45);
  assert.equal(new Set(output.map(route => route.segments[0].start[1])).size, 45);
});

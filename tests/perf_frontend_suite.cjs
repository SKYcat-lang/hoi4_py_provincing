'use strict';
/**
 * Repeatable frontend hotpath & VRAM/RAM footprint benchmark on 5632x2048 (11.53M px).
 * Exercises actual functions from web/country-overlay-data.js, web/impassable-overlay.js,
 * web/province-id-colors.js, and web/app.js.
 */
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const WIDTH = 5632;
const HEIGHT = 2048;
const PIXELS = WIDTH * HEIGHT; // 11,534,336

// Build a realistic 13,400-province 5632x2048 map buffer
function buildSyntheticFullMap() {
  const pixelBuf = new Uint8ClampedArray(PIXELS * 4);
  const rgbToProvinceId = new Map();
  const provinceRgbById = new Map();
  const assignments = new Map();
  const regionAssignments = new Map();
  const stateById = new Map();
  const regionById = new Map();
  const countryColors = new Map();
  const seaRgbSet = new Set();
  const lakeRgbSet = new Set();

  const totalProvinces = 13400;
  const totalStates = 1050;
  const totalRegions = 280;
  const tags = [];
  for (let i = 0; i < 120; i++) {
    const tag = 'T' + String(i).padStart(2, '0');
    tags.push(tag);
    countryColors.set(tag, [(i * 53) & 255, (i * 97) & 255, (i * 173) & 255]);
  }
  for (let sid = 1; sid <= totalStates; sid++) {
    stateById.set(sid, {
      id: sid,
      owner: tags[sid % tags.length],
      impassable: sid % 25 === 0,
      color: [(sid * 37) & 255, (sid * 73) & 255, (sid * 139) & 255],
    });
  }
  for (let rid = 1; rid <= totalRegions; rid++) {
    regionById.set(rid, {
      id: rid,
      color: [(rid * 61) & 255, (rid * 109) & 255, (rid * 181) & 255],
    });
  }

  for (let pid = 1; pid <= totalProvinces; pid++) {
    const r = (pid * 17 + 11) & 255;
    const g = ((pid >> 4) * 31 + 23) & 255;
    const b = ((pid >> 8) * 47 + 59) & 255;
    const key = `${r},${g},${b}`;
    rgbToProvinceId.set(key, pid);
    provinceRgbById.set(pid, [r, g, b]);
    if (pid % 5 === 0) {
      seaRgbSet.add(key);
    } else if (pid % 41 === 0) {
      lakeRgbSet.add(key);
    } else {
      assignments.set(pid, (pid % totalStates) + 1);
    }
    regionAssignments.set(pid, (pid % totalRegions) + 1);
  }

  // Tile provinces into ~30x28 cells across 5632x2048
  const cols = 188;
  for (let y = 0; y < HEIGHT; y++) {
    const rowCell = Math.floor(y / 29) * cols;
    let offset = y * WIDTH * 4;
    for (let x = 0; x < WIDTH; x++) {
      const pid = ((rowCell + Math.floor(x / 30)) % totalProvinces) + 1;
      const rgb = provinceRgbById.get(pid);
      pixelBuf[offset] = rgb[0];
      pixelBuf[offset + 1] = rgb[1];
      pixelBuf[offset + 2] = rgb[2];
      pixelBuf[offset + 3] = 255;
      offset += 4;
    }
  }

  return {
    loaded: true,
    width: WIDTH,
    height: HEIGHT,
    pixelBuf,
    rgbToProvinceId,
    provinceRgbById,
    assignments,
    regionAssignments,
    stateById,
    regionById,
    countryColors,
    seaRgbSet,
    lakeRgbSet,
    protectLakes: true,
    protectSea: true,
  };
}

function medianMs(fn, runs = 3) {
  const times = [];
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now();
    fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return Number(times[Math.floor(times.length / 2)].toFixed(2));
}

function extractFunctionBlock(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`Missing ${signature}`);
  const open = source.indexOf('{', start);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`Unclosed ${signature}`);
}

function measureIdleVramAndRamFromAppJs(appSource) {
  // Inspect applyLoadedMap & canvas allocations statically + structurally
  const applyBlock = extractFunctionBlock(appSource, 'async function applyLoadedMap(');
  const fullSizeCanvasPatterns = [
    'canvas.width = state.width',
    'overlayCanvas.width = state.width',
    'protectCanvas.width = state.width',
    'heightmapLayerCanvas.width = state.width',
    'riversLayerCanvas.width = state.width',
    'terrainLayerCanvas.width = state.width',
    'supplySelectionCanvas.width = state.width',
    'provinceMoveHoleCanvas.width = state.width',
    'provinceMoveCanvas.width = state.width',
    'supportLassoCanvas.width = state.width',
  ];
  const eagerCanvases = fullSizeCanvasPatterns.filter(pat => applyBlock.includes(pat)).length;
  const mbPerRgba = (PIXELS * 4) / 1048576;
  const hasRiversFullEager = appSource.includes('const fullImageData = riversLayerCtx.createImageData(state.width, state.height)');
  const hasSupplyImageDataEager = applyBlock.includes('supplySelectionCtx.createImageData');
  let eagerJsImageBuffers = 3; // imageData + terrainImageData + riversImageData
  if (appSource.includes('state.heightmapImageData = imageData')) eagerJsImageBuffers += 1;
  if (hasRiversFullEager) eagerJsImageBuffers += 1;
  if (hasSupplyImageDataEager) eagerJsImageBuffers += 1;

  return {
    eager_fullsize_2d_canvases: eagerCanvases,
    eager_2d_canvas_vram_mb: Number((eagerCanvases * mbPerRgba).toFixed(1)),
    eager_js_rgba_buffers: eagerJsImageBuffers,
    eager_js_rgba_ram_mb: Number((eagerJsImageBuffers * mbPerRgba).toFixed(1)),
  };
}

function main() {
  const mapState = buildSyntheticFullMap();
  const overlaySandbox = vm.createContext({ Uint8Array, Uint16Array, Uint32Array, Int32Array, Float32Array, Uint8ClampedArray, Map, Set, Math });
  vm.runInContext(readFileSync(path.join(ROOT, 'web/country-overlay-data.js'), 'utf8'), overlaySandbox);
  vm.runInContext(readFileSync(path.join(ROOT, 'web/impassable-overlay.js'), 'utf8').split('class ImpassableOverlay')[0], overlaySandbox);
  vm.runInContext(readFileSync(path.join(ROOT, 'web/province-id-colors.js'), 'utf8').split('class ProvinceIdOverlay')[0], overlaySandbox);

  const appSource = readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');

  // Extract buildAreaImageData and refreshProtectOverlay (plus any helper functions they call)
  let helperPrelude = '';
  for (const helperSig of [
    'function ensurePixelProvinceIdBuffer(',
    'function invalidatePixelProvinceIdBuffer(',
  ]) {
    if (appSource.includes(helperSig)) {
      helperPrelude += extractFunctionBlock(appSource, helperSig) + '\n';
    }
  }
  const buildAreaCode = extractFunctionBlock(appSource, 'function buildAreaImageData(');
  const protectCode = extractFunctionBlock(appSource, 'function refreshProtectOverlay(');

  const reusableOut = { data: new Uint8ClampedArray(PIXELS * 4) };
  const appSandbox = vm.createContext({
    state: mapState,
    ctx: { createImageData: (w, h) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }) },
    protectCanvas: { width: WIDTH, height: HEIGHT },
    protectCtx: {
      clearRect() {},
      createImageData: () => ({ width: WIDTH, height: HEIGHT, data: new Uint8ClampedArray(PIXELS * 4) }),
      putImageData() {},
    },
    Uint8Array, Uint16Array, Uint32Array, Int32Array, Uint8ClampedArray, Map, Set, Math, Number,
  });
  vm.runInContext(`${helperPrelude}\n${buildAreaCode}\n${protectCode}`, appSandbox);

  const metrics = {
    country_overlay_both_ms: medianMs(() => overlaySandbox.buildCountryOverlayData(mapState, { includeBorders: true, includeColors: true })),
    country_overlay_borders_ms: medianMs(() => overlaySandbox.buildCountryOverlayData(mapState, { includeBorders: true, includeColors: false })),
    impassable_overlay_ms: medianMs(() => overlaySandbox.buildImpassablePixels(mapState)),
    province_id_overlay_ms: medianMs(() => overlaySandbox.buildProvinceIdPixels(mapState)),
    mode_switch_state_cold_ms: medianMs(() => {
      mapState.pixelProvinceIds = null;
      mapState.pixelProvinceIdsDirty = true;
      appSandbox.buildAreaImageData(mapState.assignments, mapState.stateById, null);
    }),
    state_select_recolor_warm_ms: medianMs(() => {
      appSandbox.buildAreaImageData(mapState.assignments, mapState.stateById, 42);
    }),
    protect_overlay_ms: medianMs(() => appSandbox.refreshProtectOverlay()),
    ...measureIdleVramAndRamFromAppJs(appSource),
  };

  console.log(JSON.stringify(metrics, null, 2));
}

main();

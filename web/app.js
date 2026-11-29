'use strict';

/* ============================================================
   HOI4 Province Painter - Frontend
   ------------------------------------------------------------
   설계 메모:
   - 메인 캔버스(#map-canvas)는 항상 BMP의 원본 픽셀 크기로 유지한다.
     (왜? 안티앨리어싱과 부동소수점 좌표 오차를 원천 차단하기 위해.)
   - 화면에 보이는 줌/팬은 CSS transform: scale + translate로 처리.
     -> 캔버스 픽셀 데이터는 절대 1:1을 유지하고, 화면 표현만 변형한다.
   - 1×1 픽셀 채색은 ImageData를 직접 수정한다(fillRect는 하위 픽셀로 새는 경우가 있다).
   - 마우스 이동 사이는 Bresenham 라인 알고리즘으로 픽셀 단위 보간.
   ============================================================ */

const $ = (sel) => document.querySelector(sel);

// ---------- 상태 ----------
const state = {
  loaded: false,
  width: 0,
  height: 0,
  imageData: null,         // 프로빈스 편집용 ImageData (편집 대상)
  pixelBuf: null,          // imageData.data (Uint8ClampedArray)
  pixelProvinceIds: null,  // Uint16Array | Uint32Array 캐시 (픽셀 인덱스 -> province_id)
  pixelProvinceIdsDirty: true,
  maxProvinceId: 0,
  stateImageData: null,    // 스테이트 맵용 ImageData (캐시, 매핑 변경 시 갱신)
  stateImageDirty: true,   // 다음 탭 진입 시 재구성해야 하는가
  stateBorderImageData: null,
  stateBordersDirty: true,
  regionImageData: null,   // 전략구역 맵용 ImageData
  regionImageDirty: true,
  mode: 'province',        // 'province' | 'state' | 'region' | 'split' | ...
  splitClickedXY: null,    // 분할 모드에서 마지막으로 클릭한 픽셀
  zoom: 1,
  panX: 0,
  panY: 0,
  currentRgb: [255, 0, 0],
  tool: 'brush',           // 'brush' | 'fill' | 'lasso' | heightmap-only 'coast'
  brushDown: false,
  rightDown: false,
  rightDragMoved: false,
  lastPaintX: -1,
  lastPaintY: -1,
  strokeChanges: [],
  strokePixels: [],
  strokeLockTerrainIndex: null,
  // 한 번의 브러시 스트로크 동안 "잠긴 원본 색".
  // mouseDown 시점의 픽셀 색으로 설정되며, 드래그 중에는 이 색을 가진 픽셀만 칠함.
  // mouseUp에서 null로 리셋.
  strokeLockRgb: null,
  undoStack: [],
  redoStack: [],
  historyBusy: false,
  protectLakes: true,
  protectSea: true,
  lakeRgbSet: new Set(),
  seaRgbSet: new Set(),
  states: [],
  stateCategoryNames: [],
  resourceNames: [],
  stateById: new Map(),       // id -> {id, name, color}
  countryColors: new Map(),
  rgbToProvinceId: new Map(), // "r,g,b" -> province_id
  provinceRgbById: new Map(), // province_id -> [r,g,b]
  assignments: new Map(),     // province_id -> state_id
  selectedStateId: null,      // 현재 선택된 스테이트 ID
  loadedStatePropertiesId: null,
  statePropertiesBusy: false,
  stateCreateBusy: false,
  stateHistoryEditorId: null,
  stateHistoryBusy: false,
  regions: [],
  regionById: new Map(),
  regionAssignments: new Map(),
  selectedRegionId: null,
  continents: [],
  newProvincesPreview: [],
  terrainEditable: false,
  terrainPalette: [],
  terrainImageData: null,
  terrainPixelBuf: null,
  terrainIndexBuf: null,
  currentTerrainIndex: 0,
  heightmapEditable: false,
  heightmapImageData: null,
  heightmapPixelBuf: null,
  heightmapValueBuf: null,
  heightmapStrokeOriginals: new Map(),
  heightmapHueDisplay: false,
  heightmapCoastBusy: false,
  worldNormalAvailable: false,
  worldNormalStale: false,
  riversEditable: false,
  riversImageData: null,
  riversPixelBuf: null,
  riversFullImageData: null,
  riversFullPixelBuf: null,
  riversPalette: [],
  riversDisplayMode: null,
  riversIndexBuf: null,
  currentRiverIndex: 3,
  supplyEditable: false,
  supplyNodes: [],
  railways: [],
  supplyCentroids: null,
  supplyTemporaryPoints: new Map(),
  supplyRailDraft: [],
  supplyRailAnchor: null,
  supplyRightRailIndex: null,
  supplyRenderedZoom: null,
  supplyEditingRailIndex: null,
  supplyWarnings: [],
  supplyWarningsLoaded: false,
  supplyMutationBusy: false,
  supplySelectionImageData: null,
  supplySelectionPixelBuf: null,
  supplySelectionKey: '',
  activeStrokeKind: null,
  provinceBordersDirty: true,
  provinceBorderDirtyBounds: null,
  stateBorderDirtyBounds: null,
  stateBorderFullDirty: true,
  provinceBorderRgb: [255, 255, 255],
  stateBorderRgb: [255, 255, 255],
  countryBorderRgb: [255, 255, 0],
  referenceLayers: [],
  nextReferenceLayerId: 1,
  selectedReferenceLayerId: null,
  referenceTransform: null,
  provinceMoveSelectedIds: new Set(),
  provinceMoveSelectedPixels: new Uint32Array(0),
  provinceMoveBounds: null,
  provinceMoveDrag: null,
  supportLassoMode: null,
  supportLassoPoints: [],
  supportLassoSelectedPixels: new Uint32Array(0),
  supportLassoBounds: null,
  supportLassoDrawing: false,
  supportLassoDrag: null,
  provincePixelsRevision: 0,
  mapCanvasBase: {
    kind: null,
    revision: -1,
    countryColors: false,
    countryFillRev: -1,
  },
};

function createDirtyRect() {
  return { minX: 0x7fffffff, minY: 0x7fffffff, maxX: -1, maxY: -1 };
}
function resetDirtyRect(d) {
  d.minX = 0x7fffffff;
  d.minY = 0x7fffffff;
  d.maxX = -1;
  d.maxY = -1;
}
function markDirtyPixel(d, x, y) {
  if (x < d.minX) d.minX = x;
  if (y < d.minY) d.minY = y;
  if (x > d.maxX) d.maxX = x;
  if (y > d.maxY) d.maxY = y;
}
function consumeDirtyRect(d, maxW, maxH) {
  if (d.maxX < d.minX || d.maxY < d.minY) return null;
  const x = Math.max(0, d.minX);
  const y = Math.max(0, d.minY);
  const x1 = Math.min(maxW - 1, d.maxX);
  const y1 = Math.min(maxH - 1, d.maxY);
  resetDirtyRect(d);
  if (x1 < x || y1 < y) return null;
  return { x, y, w: x1 - x + 1, h: y1 - y + 1 };
}
const dirtyRects = {
  province: createDirtyRect(),
  terrain: createDirtyRect(),
  heightmap: createDirtyRect(),
  rivers: createDirtyRect(),
};

const canvas = $('#map-canvas');
const ctx = canvas.getContext('2d', { willReadFrequently: true });
ctx.imageSmoothingEnabled = false;

const overlayCanvas = $('#overlay-canvas');
const overlayCtx = overlayCanvas.getContext('2d');

const protectCanvas = $('#protect-canvas');
const protectCtx = protectCanvas.getContext('2d', { willReadFrequently: true });
protectCtx.imageSmoothingEnabled = false;

// 레이어 캔버스 (rivers, terrain)
const riversLayerCanvas = $('#rivers-layer-canvas');
const riversLayerCtx = riversLayerCanvas.getContext('2d', { willReadFrequently: true });
riversLayerCtx.imageSmoothingEnabled = false;

const terrainLayerCanvas = $('#terrain-layer-canvas');
const terrainLayerCtx = terrainLayerCanvas.getContext('2d', { willReadFrequently: true });
terrainLayerCtx.imageSmoothingEnabled = false;

const heightmapLayerCanvas = $('#heightmap-layer-canvas');
const heightmapLayerCtx = heightmapLayerCanvas.getContext('2d', { willReadFrequently: true });
heightmapLayerCtx.imageSmoothingEnabled = false;
const supplySvg = $('#supply-svg');
const supplySelectionCanvas = $('#supply-selection-canvas');
const supplySelectionCtx = supplySelectionCanvas.getContext('2d', { willReadFrequently: true });
supplySelectionCtx.imageSmoothingEnabled = false;
const provinceMoveHoleCanvas = $('#province-move-hole-canvas');
const provinceMoveHoleCtx = provinceMoveHoleCanvas.getContext('2d');
provinceMoveHoleCtx.imageSmoothingEnabled = false;
const provinceMoveCanvas = $('#province-move-canvas');
const provinceMoveCtx = provinceMoveCanvas.getContext('2d');
provinceMoveCtx.imageSmoothingEnabled = false;
const supportLassoCanvas = $('#support-lasso-canvas');
const supportLassoCtx = supportLassoCanvas.getContext('2d');
supportLassoCtx.imageSmoothingEnabled = false;

const provinceBorderCanvas = $('#province-border-canvas');
const countryOverlay = new CountryOverlay(
  $('#country-overlay-canvas'), () => state, refreshMapBase,
);
const provinceIdOverlay = new ProvinceIdOverlay($('#province-id-colors-canvas'), () => state);
const impassableOverlay = new ImpassableOverlay($('#impassable-overlay-canvas'), () => state);
const victoryPointOverlay = new VictoryPointOverlay({
  canvas: $('#victory-point-overlay-canvas'), toggle: $('#layer-victory-points-toggle'),
  sourceSelect: $('#victory-points-source'),
  folderButton: $('#victory-points-folder'), feedback: $('#victory-points-feedback'),
  viewport: $('#canvas-area'), getMapState: () => state, report: setStatus,
  load: (pickFolder, source) => pickFolder
    ? window.pywebview.api.pick_victory_point_game_root(source)
    : window.pywebview.api.load_victory_points('', source),
});
const provinceSearch = new ProvinceSearch({
  form: $('#province-search-form'), input: $('#province-search-input'),
  clearButton: $('#province-search-clear'), marker: $('#province-search-marker'),
  feedback: $('#province-search-feedback'),
  viewport: $('#canvas-area'), getMapState: () => state,
  locate: identifier => window.pywebview.api.locate_province(identifier),
  transform: applyTransform, report: setStatus,
});
let provinceBorderRenderer = null;
const buildingEditor = new BuildingEditor({
  state: () => state, base: canvas, api: () => window.pywebview.api, report: setStatus,
  transform: applyTransform, undo, redo,
  history: change => { state.undoStack.push(change); state.redoStack = []; updateUndoButtons(); },
  clearHistory: () => {
    state.undoStack = state.undoStack.filter(stroke => stroke.kind !== 'buildings');
    state.redoStack = state.redoStack.filter(stroke => stroke.kind !== 'buildings');
    updateUndoButtons();
  },
});
let provinceBorderFrame = 0;
const selectionGpuCanvas = $('#selection-gpu-canvas');
let selectionOverlayRenderer = null;
let selectionOverlayFrame = 0;
let selectionOverlayMaskDirty = true;

const referenceLayerHost = $('#reference-layer-host');
const canvasAreaEl = $('#canvas-area');
const statusEl = $('#status');
const zoomInfoEl = $('#zoom-info');
const cursorInfoEl = $('#cursor-info');
const supportBrushPreviewEl = $('#support-brush-preview');

let cachedCanvasAreaRect = null;
function invalidateCanvasAreaRect() {
  cachedCanvasAreaRect = null;
}
function getCanvasAreaRect() {
  if (!cachedCanvasAreaRect) {
    cachedCanvasAreaRect = canvasAreaEl.getBoundingClientRect();
  }
  return cachedCanvasAreaRect;
}

// 24비트 RGB(r<<16 | g<<8 | b) 호수/바다 보호 비트셋 (각 2MiB 지연 할당)
let lakeRgbBits = null;
let seaRgbBits = null;
let waterBitsValid = false;
let waterBitsLakeSize = -1;
let waterBitsSeaSize = -1;
let lastSetRgbPacked = -1;
let lastSetRgbPid = 0;
let lastSetRgbMapSize = -1;

function invalidateWaterRgbBitsets() {
  waterBitsValid = false;
  lastSetRgbPacked = -1;
}

function fillRgbBitsetFromKeySet(bits, keySet) {
  bits.fill(0);
  for (const k of keySet) {
    const c1 = k.indexOf(',');
    const c2 = k.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const r = Number(k.slice(0, c1)) & 0xff;
    const g = Number(k.slice(c1 + 1, c2)) & 0xff;
    const b = Number(k.slice(c2 + 1)) & 0xff;
    const packed = (r << 16) | (g << 8) | b;
    bits[packed >>> 3] |= 1 << (packed & 7);
  }
}

function ensureWaterRgbBitsets() {
  if (waterBitsValid &&
      waterBitsLakeSize === state.lakeRgbSet.size &&
      waterBitsSeaSize === state.seaRgbSet.size &&
      lakeRgbBits && seaRgbBits) {
    return;
  }
  if (!lakeRgbBits) lakeRgbBits = new Uint8Array(1 << 21);
  if (!seaRgbBits) seaRgbBits = new Uint8Array(1 << 21);
  fillRgbBitsetFromKeySet(lakeRgbBits, state.lakeRgbSet);
  fillRgbBitsetFromKeySet(seaRgbBits, state.seaRgbSet);
  waterBitsLakeSize = state.lakeRgbSet.size;
  waterBitsSeaSize = state.seaRgbSet.size;
  waterBitsValid = true;
}

// 높이맵/강 브러시 스트로크 원본값 스탬프 버퍼 (모드 사용 시에만 지연 할당)
let strokeOrigValues = null;
let strokeOrigIndices = [];
function ensureStrokeOrigBuffer() {
  const total = state.width * state.height;
  if (!strokeOrigValues || strokeOrigValues.length !== total) {
    strokeOrigValues = new Int16Array(total);
    strokeOrigValues.fill(-1);
  }
  strokeOrigIndices.length = 0;
}
function releaseStrokeOrigBuffer() {
  strokeOrigValues = null;
  strokeOrigIndices.length = 0;
}

// X-crossing 좌표 [(x,y), ...]
state.xcrossings = [];

// 보호 오버레이 캐시 무효 플래그
state.protectOverlayDirty = true;

// ---------- 유틸 ----------
function rgbKey(r, g, b) { return `${r},${g},${b}`; }
function rgbToHex([r, g, b]) {
  const h = (n) => n.toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`;
}
function setStatus(msg) {
  if (statusEl.textContent !== msg) statusEl.textContent = msg;
}

let lastZoomPct = -1;
function updateZoomLabel() {
  const pct = Math.round(state.zoom * 100);
  if (pct !== lastZoomPct) {
    lastZoomPct = pct;
    zoomInfoEl.textContent = `${pct}%`;
  }
}
function updateCurrentColorLabel() {
  $('#current-swatch').style.background = rgbToHex(state.currentRgb);
  $('#current-rgb').textContent = rgbToHex(state.currentRgb).toUpperCase();
  const inputs = [
    $('#province-color-r'), $('#province-color-g'), $('#province-color-b'),
  ];
  inputs.forEach((input, index) => {
    if (input) input.value = String(state.currentRgb[index]);
  });
}

function applyManualProvinceRgb() {
  const inputs = [
    $('#province-color-r'), $('#province-color-g'), $('#province-color-b'),
  ];
  const rgb = inputs.map(input => Number(input?.value));
  if (rgb.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
    setStatus('프로빈스 RGB는 각각 0~255의 정수로 입력하세요.');
    return;
  }
  if (rgb[0] === 0 && rgb[1] === 0 && rgb[2] === 0) {
    setStatus('RGB(0, 0, 0)은 프로빈스 공백용 무효 색이라 선택할 수 없습니다.');
    return;
  }
  state.currentRgb = rgb;
  updateCurrentColorLabel();
  const provinceId = state.rgbToProvinceId?.get(rgbKey(rgb[0], rgb[1], rgb[2]));
  setStatus(
    provinceId === undefined
      ? `수동 RGB 선택: ${rgbToHex(rgb).toUpperCase()} · 새 프로빈스 색`
      : `수동 RGB 선택: ${rgbToHex(rgb).toUpperCase()} · 기존 프로빈스 ID ${provinceId} 색`,
  );
}
let terrainPaletteButtons = [];
let activeTerrainPaletteBtn = null;

function terrainPaletteEntry(index = state.currentTerrainIndex) {
  return state.terrainPalette[index] ||
    state.terrainPalette.find(entry => entry.index === index) || null;
}
function updateTerrainPaletteLabel() {
  const entry = terrainPaletteEntry();
  const swatch = $('#terrain-swatch');
  const label = $('#terrain-index-label');
  if (!entry) {
    if (swatch) swatch.style.background = 'transparent';
    if (label) label.textContent = '-';
    if (activeTerrainPaletteBtn) {
      activeTerrainPaletteBtn.classList.remove('active');
      activeTerrainPaletteBtn = null;
    }
    return;
  }
  if (swatch) swatch.style.background = rgbToHex(entry.rgb);
  if (label) {
    label.textContent = `#${entry.index} ${entry.name || '이름 없음'} · ${rgbToHex(entry.rgb).toUpperCase()}`;
  }
  const nextActive = terrainPaletteButtons[entry.index] ||
    document.querySelector(`.terrain-palette-item[data-terrain-index="${entry.index}"]`);
  if (activeTerrainPaletteBtn && activeTerrainPaletteBtn !== nextActive) {
    activeTerrainPaletteBtn.classList.remove('active');
  }
  if (nextActive) nextActive.classList.add('active');
  activeTerrainPaletteBtn = nextActive || null;
}

function selectTerrainIndex(index, announce = true) {
  const entry = terrainPaletteEntry(index);
  if (!entry) return;
  state.currentTerrainIndex = entry.index;
  const select = $('#terrain-palette-select');
  if (select) select.value = String(entry.index);
  updateTerrainPaletteLabel();
  if (announce) {
    setStatus(`지형 선택: #${entry.index} ${entry.name || '이름 없음'}`);
  }
}

function renderTerrainPaletteGrid() {
  const grid = $('#terrain-palette-grid');
  if (!grid) return;
  grid.replaceChildren();
  terrainPaletteButtons = [];
  activeTerrainPaletteBtn = null;
  const frag = document.createDocumentFragment();
  for (const entry of state.terrainPalette) {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'terrain-palette-item';
    item.dataset.terrainIndex = String(entry.index);
    item.title = `#${entry.index} · ${entry.name || '이름 없음'} · ${rgbToHex(entry.rgb).toUpperCase()}`;

    const chip = document.createElement('span');
    chip.className = 'palette-chip';
    chip.style.background = rgbToHex(entry.rgb);
    const index = document.createElement('span');
    index.className = 'palette-index';
    index.textContent = `#${entry.index}${entry.used ? ' · 사용 중' : ''}`;
    const name = document.createElement('span');
    name.className = 'palette-name';
    name.textContent = entry.name || '이름 없음';
    item.append(chip, index, name);
    terrainPaletteButtons[entry.index] = item;
    frag.appendChild(item);
  }
  grid.appendChild(frag);
  updateTerrainPaletteLabel();
}

function updateHeightmapBrushReadout() {
  const valueInput = $('#height-brush-value');
  const readout = $('#height-brush-readout');
  if (!valueInput || !readout) return;
  const value = Math.max(0, Math.min(255, Number(valueInput.value) || 0));
  valueInput.value = String(Math.round(value));
  readout.textContent = `${(value / 10).toFixed(1)} / ${value <= 95 ? '수면 이하' : '육지'}`;
}

function refreshWorldNormalAction() {
  const button = $('#action-world-normal');
  if (!button) return;
  button.disabled = !state.heightmapEditable;
  const hint = button.querySelector('small');
  if (!hint) return;
  if (!state.heightmapEditable) {
    hint.textContent = 'heightmap.bmp를 사용할 수 없음';
  } else if (state.worldNormalStale) {
    hint.textContent = '높이맵 변경됨 · 재생성 필요';
  } else if (state.worldNormalAvailable) {
    hint.textContent = 'world_normal.bmp · 즉시 재생성';
  } else {
    hint.textContent = 'world_normal.bmp 없음 · 생성 가능';
  }
}

function markWorldNormalStale() {
  state.worldNormalStale = true;
  refreshWorldNormalAction();
}

// ---------- 변환 ----------
// ---------- 레이어 (rivers / terrain) ----------
function loadOverlayLayer(layerCanvas, layerCtx, dataUrl) {
  if (!dataUrl) {
    // 데이터 없음 — 캔버스 비움
    layerCtx.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
    return;
  }
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    layerCtx.clearRect(0, 0, layerCanvas.width, layerCanvas.height);
    layerCtx.drawImage(img, 0, 0);
  };
  img.onerror = () => {
    console.warn('레이어 이미지 로드 실패');
  };
  img.src = dataUrl;
}

async function loadImageElement(dataUrl) {
  if (!dataUrl) return null;
  if (typeof window.createImageBitmap === 'function' && typeof window.fetch === 'function') {
    try {
      const response = await fetch(dataUrl);
      const blob = await response.blob();
      return await createImageBitmap(blob, {
        premultiplyAlpha: 'none',
        colorSpaceConversion: 'none',
      });
    } catch (_err) {
      // Fallback to HTMLImageElement below.
    }
  }
  const image = new Image();
  image.decoding = 'async';
  await new Promise((resolve, reject) => {
    image.onload = resolve;
    image.onerror = reject;
    image.src = dataUrl;
  });
  return image;
}

function releaseDecodedImage(image) {
  if (image && typeof image.close === 'function') {
    try { image.close(); } catch (_err) {}
  }
}

function ensureCanvasSize(el, w = state.width, h = state.height) {
  if (!el || w <= 0 || h <= 0) return false;
  if (el.width !== w || el.height !== h) {
    el.width = w;
    el.height = h;
    return true;
  }
  return false;
}

function releaseCanvasSurface(el) {
  if (!el) return;
  if (el.width !== 1 || el.height !== 1) {
    el.width = 1;
    el.height = 1;
  }
}

async function loadTerrainEditorData(colorDataUrl, indexDataUrl) {
  state.terrainImageData = null;
  state.terrainPixelBuf = null;
  state.terrainIndexBuf = null;

  const [colorImage, indexImage] = await Promise.all([
    loadImageElement(colorDataUrl),
    loadImageElement(indexDataUrl),
  ]);
  if (!colorImage && !indexImage) return;

  const decodeCanvas = document.createElement('canvas');
  decodeCanvas.width = state.width;
  decodeCanvas.height = state.height;
  const decodeCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });
  decodeCtx.imageSmoothingEnabled = false;

  if (colorImage) {
    decodeCtx.clearRect(0, 0, state.width, state.height);
    decodeCtx.drawImage(colorImage, 0, 0);
    releaseDecodedImage(colorImage);
    state.terrainImageData = decodeCtx.getImageData(
      0, 0, state.width, state.height,
    );
    state.terrainPixelBuf = state.terrainImageData.data;
  }

  if (indexImage) {
    decodeCtx.clearRect(0, 0, state.width, state.height);
    decodeCtx.drawImage(indexImage, 0, 0);
    releaseDecodedImage(indexImage);
    const rgba = decodeCtx.getImageData(0, 0, state.width, state.height).data;
    const indices = new Uint8Array(state.width * state.height);
    for (let source = 0, target = 0; source < rgba.length; source += 4, target++) {
      indices[target] = rgba[source];
    }
    state.terrainIndexBuf = indices;
  }
  decodeCanvas.width = 1;
  decodeCanvas.height = 1;
}

async function loadHeightmapEditorData(dataUrl) {
  state.heightmapImageData = null;
  state.heightmapPixelBuf = null;
  state.heightmapValueBuf = null;
  const image = await loadImageElement(dataUrl);
  if (!image) return;
  const decodeCanvas = document.createElement('canvas');
  decodeCanvas.width = state.width;
  decodeCanvas.height = state.height;
  const decodeCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });
  decodeCtx.imageSmoothingEnabled = false;
  decodeCtx.drawImage(image, 0, 0);
  releaseDecodedImage(image);
  const rgba = decodeCtx.getImageData(0, 0, state.width, state.height).data;
  const values = new Uint8Array(state.width * state.height);
  for (let source = 0, target = 0; source < rgba.length; source += 4, target++) {
    values[target] = rgba[source];
  }
  decodeCanvas.width = 1;
  decodeCanvas.height = 1;
  state.heightmapValueBuf = values;
}

function ensureHeightmapLayerSurface() {
  if (!state.heightmapEditable || !state.heightmapValueBuf) return;
  const resized = ensureCanvasSize(heightmapLayerCanvas);
  if (!state.heightmapImageData ||
      state.heightmapImageData.width !== state.width ||
      state.heightmapImageData.height !== state.height) {
    state.heightmapImageData = heightmapLayerCtx.createImageData(state.width, state.height);
    state.heightmapPixelBuf = state.heightmapImageData.data;
    refreshHeightmapDisplay();
  } else if (resized) {
    heightmapLayerCtx.putImageData(state.heightmapImageData, 0, 0);
  }
}

function releaseHeightmapLayerSurface() {
  releaseCanvasSurface(heightmapLayerCanvas);
  state.heightmapImageData = null;
  state.heightmapPixelBuf = null;
}

const RIVER_COLORS = new Map([
  [0, [0, 255, 0]], [1, [255, 0, 0]], [2, [255, 252, 0]],
  [3, [0, 225, 255]], [4, [0, 200, 255]], [5, [0, 150, 255]],
  [6, [0, 100, 255]], [7, [0, 0, 255]], [8, [0, 0, 225]],
  [9, [0, 0, 200]], [10, [0, 0, 150]], [11, [0, 0, 100]],
]);

function setRiverDisplayPixel(offset, index) {
  const color = state.riversPalette[index] || RIVER_COLORS.get(index) || [0, 0, 0];
  if (state.riversFullPixelBuf) {
    state.riversFullPixelBuf[offset] = color[0];
    state.riversFullPixelBuf[offset + 1] = color[1];
    state.riversFullPixelBuf[offset + 2] = color[2];
    state.riversFullPixelBuf[offset + 3] = 255;
  }
  if (state.riversPixelBuf) {
    if (index <= 11) {
      const overlayColor = RIVER_COLORS.get(index) || color;
      state.riversPixelBuf[offset] = overlayColor[0];
      state.riversPixelBuf[offset + 1] = overlayColor[1];
      state.riversPixelBuf[offset + 2] = overlayColor[2];
      state.riversPixelBuf[offset + 3] = 255;
    } else {
      // 12..255 are non-river comment/background indices and are ignored by HOI4.
      state.riversPixelBuf[offset + 3] = 0;
    }
  }
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
function packRgba32(r, g, b, a = 255) {
  return IS_LITTLE_ENDIAN
    ? (((a << 24) | (b << 16) | (g << 8) | r) >>> 0)
    : (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
}

function ensureRiversFullImageData() {
  if (!state.riversEditable || !state.riversIndexBuf) return null;
  if (state.riversFullImageData &&
      state.riversFullImageData.width === state.width &&
      state.riversFullImageData.height === state.height) {
    return state.riversFullImageData;
  }
  const fullImageData = ctx.createImageData(state.width, state.height);
  const dst = fullImageData.data;
  const indices = state.riversIndexBuf;
  const total = indices.length;
  const lut32 = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    const c = state.riversPalette[i] || RIVER_COLORS.get(i) || [0, 0, 0];
    lut32[i] = packRgba32(c[0], c[1], c[2], 255);
  }
  if (dst.byteOffset % 4 === 0) {
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, total);
    for (let idx = 0; idx < total; idx++) {
      dst32[idx] = lut32[indices[idx]];
    }
  } else {
    for (let idx = 0, off = 0; idx < total; idx++, off += 4) {
      const c = state.riversPalette[indices[idx]] || RIVER_COLORS.get(indices[idx]) || [0, 0, 0];
      dst[off] = c[0];
      dst[off + 1] = c[1];
      dst[off + 2] = c[2];
      dst[off + 3] = 255;
    }
  }
  state.riversFullImageData = fullImageData;
  state.riversFullPixelBuf = dst;
  return fullImageData;
}

async function loadRiversEditorData(indexDataUrl, palette = []) {
  state.riversImageData = null;
  state.riversPixelBuf = null;
  state.riversFullImageData = null;
  state.riversFullPixelBuf = null;
  state.riversIndexBuf = null;
  state.riversPalette = palette;
  state.riversDisplayMode = null;
  const image = await loadImageElement(indexDataUrl);
  if (!image) return;
  const indexCanvas = document.createElement('canvas');
  indexCanvas.width = state.width;
  indexCanvas.height = state.height;
  const indexCtx = indexCanvas.getContext('2d', { willReadFrequently: true });
  indexCtx.imageSmoothingEnabled = false;
  indexCtx.drawImage(image, 0, 0);
  releaseDecodedImage(image);
  const source = indexCtx.getImageData(0, 0, state.width, state.height).data;
  indexCanvas.width = 1;
  indexCanvas.height = 1;
  const total = state.width * state.height;
  const indices = new Uint8Array(total);
  const imageData = ctx.createImageData(state.width, state.height);
  state.riversImageData = imageData;
  const dst = imageData.data;
  state.riversPixelBuf = dst;
  const overlayLut32 = new Uint32Array(256);
  for (let i = 0; i <= 11; i++) {
    const c = RIVER_COLORS.get(i) || palette[i] || [0, 0, 0];
    overlayLut32[i] = packRgba32(c[0], c[1], c[2], 255);
  }
  if (dst.byteOffset % 4 === 0) {
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, total);
    for (let idx = 0, rgbaOffset = 0; idx < total; idx++, rgbaOffset += 4) {
      const rIdx = source[rgbaOffset];
      indices[idx] = rIdx;
      if (rIdx <= 11) dst32[idx] = overlayLut32[rIdx];
    }
  } else {
    for (let rgbaOffset = 0, indexOffset = 0;
         rgbaOffset < source.length;
         rgbaOffset += 4, indexOffset++) {
      const index = source[rgbaOffset];
      indices[indexOffset] = index;
      setRiverDisplayPixel(rgbaOffset, index);
    }
  }
  state.riversIndexBuf = indices;
}

function ensureSupplySelectionSurface() {
  if (!state.loaded || !state.supplyEditable) return;
  ensureCanvasSize(supplySelectionCanvas);
  if (!state.supplySelectionImageData ||
      state.supplySelectionImageData.width !== state.width ||
      state.supplySelectionImageData.height !== state.height) {
    state.supplySelectionImageData = supplySelectionCtx.createImageData(
      state.width, state.height,
    );
    state.supplySelectionPixelBuf = state.supplySelectionImageData.data;
    state.supplySelectionKey = '';
  }
}

function releaseSupplySelectionSurface() {
  releaseCanvasSurface(supplySelectionCanvas);
  state.supplySelectionImageData = null;
  state.supplySelectionPixelBuf = null;
  state.supplySelectionKey = '';
  prevSupplySelectionBounds = null;
}

function applyLayerVisibility(layerCanvas, enabled, opacityPercent) {
  // CSS opacity로 투명도 적용. enabled=false면 0
  const op = enabled ? Math.max(0, Math.min(1, opacityPercent / 100)) : 0;
  layerCanvas.style.opacity = String(op);
  // pointer-events는 항상 none이라 클릭 통과는 보장
}

function refreshTerrainLayerVisibility() {
  const toggle = $('#layer-terrain-toggle');
  const opacity = $('#layer-terrain-opacity');
  const readout = $('#layer-terrain-opacity-readout');
  if (!toggle || !opacity) return;
  const opacityVal = parseInt(opacity.value, 10);
  const inTerrainMode = state.mode === 'terrain' && state.terrainEditable;
  const visible = Boolean(
    state.loaded && state.terrainImageData &&
    (inTerrainMode || (toggle.checked && opacityVal > 0))
  );
  if (visible) {
    if (ensureCanvasSize(terrainLayerCanvas)) flushTerrainCanvas();
    applyLayerVisibility(terrainLayerCanvas, true, inTerrainMode ? 100 : opacityVal);
  } else {
    applyLayerVisibility(terrainLayerCanvas, false, opacityVal);
    releaseCanvasSurface(terrainLayerCanvas);
  }
  if (readout) readout.textContent = `${opacity.value}%`;
}

function refreshSupportEditorLayers() {
  const inHeightmap = state.loaded && state.mode === 'heightmap' && state.heightmapEditable;
  if (inHeightmap) {
    ensureHeightmapLayerSurface();
    heightmapLayerCanvas.style.opacity = '1';
  } else {
    heightmapLayerCanvas.style.opacity = '0';
    releaseHeightmapLayerSurface();
  }

  const toggle = $('#layer-rivers-toggle');
  const opacity = $('#layer-rivers-opacity');
  const riversOpacityVal = opacity ? parseInt(opacity.value, 10) : 100;
  if (state.loaded && state.mode === 'rivers' && state.riversEditable) {
    ensureRiversFullImageData();
    const resized = ensureCanvasSize(riversLayerCanvas);
    if (resized || state.riversDisplayMode !== 'full') flushRiversCanvas();
    applyLayerVisibility(riversLayerCanvas, true, 100);
  } else {
    state.riversFullImageData = null;
    state.riversFullPixelBuf = null;
    const riversVisible = Boolean(
      state.loaded && state.riversImageData && toggle && toggle.checked && riversOpacityVal > 0
    );
    if (riversVisible) {
      const resized = ensureCanvasSize(riversLayerCanvas);
      if (resized || state.riversDisplayMode !== 'overlay') flushRiversCanvas();
      applyLayerVisibility(riversLayerCanvas, true, riversOpacityVal);
    } else {
      if (toggle && opacity) applyLayerVisibility(riversLayerCanvas, false, riversOpacityVal);
      releaseCanvasSurface(riversLayerCanvas);
      state.riversDisplayMode = null;
    }
  }

  const inSupply = Boolean(state.loaded && state.mode === 'supply' && state.supplyEditable);
  if (supplySvg) {
    supplySvg.style.display = inSupply ? 'block' : 'none';
  }
  if (supplySelectionCanvas) {
    if (inSupply) {
      supplySelectionCanvas.style.opacity = '1';
      if (state.supplyRailDraft.length > 0) {
        ensureSupplySelectionSurface();
        renderSupplyProvinceSelection();
      }
    } else {
      supplySelectionCanvas.style.opacity = '0';
      releaseSupplySelectionSurface();
    }
  }
}

function updateSupportBrushPreview(clientX, clientY) {
  const preview = supportBrushPreviewEl;
  if (!preview || !canvasAreaEl || state.mode !== 'heightmap' ||
      !state.heightmapEditable || state.tool !== 'brush') {
    if (preview && preview.style.display !== 'none') preview.style.display = 'none';
    return;
  }
  const rect = getCanvasAreaRect();
  const x = Math.floor((clientX - rect.left - state.panX) / state.zoom);
  const y = Math.floor((clientY - rect.top - state.panY) / state.zoom);
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    if (preview.style.display !== 'none') preview.style.display = 'none';
    return;
  }
  const diameter = Math.max(2, heightmapBrushSettings().radius * 2 * state.zoom);
  if (preview.style.display !== 'block') preview.style.display = 'block';
  preview.style.width = `${diameter}px`;
  preview.style.height = `${diameter}px`;
  preview.style.left = `${clientX - rect.left - diameter / 2}px`;
  preview.style.top = `${clientY - rect.top - diameter / 2}px`;
}

function cloneSupplyNetwork() {
  return {
    nodes: state.supplyNodes.map(node => ({ ...node })),
    railways: state.railways.map(railway => ({
      level: railway.level,
      provinces: [...railway.provinces],
    })),
  };
}

function provinceIdAtPixel(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return null;
  if (state.pixelProvinceIds && !state.pixelProvinceIdsDirty) {
    const pid = state.pixelProvinceIds[y * state.width + x];
    return pid > 0 ? pid : null;
  }
  const off = (y * state.width + x) * 4;
  const buf = state.pixelBuf;
  return state.rgbToProvinceId.get(`${buf[off]},${buf[off + 1]},${buf[off + 2]}`) ?? null;
}

function supplyPointForProvince(provinceId) {
  return state.supplyCentroids?.[provinceId] ||
    state.supplyTemporaryPoints.get(provinceId) || null;
}

let supplyRoutesLayer = null;
let supplyDraftLayer = null;
let supplyHubsLayer = null;
let supplyWarningsLayer = null;
let supplyHubCircles = [];
let supplyWarningZoomItems = [];
let prevSupplySelectedIndex = null;
let prevSupplySelectionBounds = null;
let supplyRoutesRendered = false;
let supplyCentroidsPromise = null;

function resetSupplySvgCache() {
  if (supplySvg) {
    supplySvg.replaceChildren();
    supplySvg._shiftedLines = [];
    supplySvg._routeGroups = new Map();
  }
  supplyRoutesLayer = null;
  supplyDraftLayer = null;
  supplyHubsLayer = null;
  supplyWarningsLayer = null;
  supplyHubCircles = [];
  supplyWarningZoomItems = [];
  prevSupplySelectedIndex = null;
  prevSupplySelectionBounds = null;
  supplyRoutesRendered = false;
}

function invalidateSupplyCentroids() {
  state.supplyCentroids = null;
  supplyCentroidsPromise = null;
  supplyRoutesRendered = false;
  if (window.AdjMode?.invalidateCentroids) window.AdjMode.invalidateCentroids();
}

function ensureSupplySvgLayers() {
  if (!supplySvg) return false;
  if (supplyRoutesLayer && supplyRoutesLayer.parentNode === supplySvg) {
    return true;
  }
  const ns = 'http://www.w3.org/2000/svg';
  supplySvg.setAttribute('width', String(state.width));
  supplySvg.setAttribute('height', String(state.height));
  supplySvg.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  supplySvg.replaceChildren();
  supplyRoutesLayer = document.createElementNS(ns, 'g');
  supplyRoutesLayer.id = 'supply-routes-layer';
  supplyDraftLayer = document.createElementNS(ns, 'g');
  supplyDraftLayer.id = 'supply-draft-layer';
  supplyHubsLayer = document.createElementNS(ns, 'g');
  supplyHubsLayer.id = 'supply-hubs-layer';
  supplyWarningsLayer = document.createElementNS(ns, 'g');
  supplyWarningsLayer.id = 'supply-warnings-layer';
  supplySvg.append(
    supplyRoutesLayer,
    supplyDraftLayer,
    supplyHubsLayer,
    supplyWarningsLayer,
  );
  supplyHubCircles = [];
  supplyWarningZoomItems = [];
  prevSupplySelectedIndex = null;
  supplyRoutesRendered = false;
  return true;
}

async function ensureSupplyCentroids(renderWhenDone = true) {
  if (state.supplyCentroids) return state.supplyCentroids;
  if (supplyCentroidsPromise) return supplyCentroidsPromise;
  const readout = $('#supply-edit-readout');
  if (readout) readout.textContent = '기존 보급망 위치 계산 중…';
  supplyCentroidsPromise = (async () => {
    try {
      const result = await window.pywebview.api.get_province_centroids();
      state.supplyCentroids = result && result.ok ? (result.centroids || {}) : {};
    } catch (error) {
      console.error('supply centroid load failed', error);
      state.supplyCentroids = {};
    } finally {
      supplyCentroidsPromise = null;
    }
    if (renderWhenDone && state.mode === 'supply') {
      renderSupplyOverlay();
    }
    if (readout && state.mode === 'supply' && state.supplyRailDraft.length === 0) {
      readout.textContent = '좌클릭 경로 연결 · 우클릭 허브 추가 · Shift+좌클릭 허브/철도 삭제 · 철도 좌/우클릭: 레벨 +1/−1';
    }
    return state.supplyCentroids;
  })();
  return supplyCentroidsPromise;
}

async function enterSupplyMode() {
  refreshSupplyRailList();
  const needCentroids = !state.supplyCentroids;
  const needWarnings = !state.supplyWarningsLoaded;
  if (!needCentroids && !needWarnings) {
    if (!supplyRoutesRendered) renderSupplyOverlay();
    else {
      renderSupplyDraftAndSelectionOnly();
      if (state.supplyRenderedZoom !== state.zoom) {
        applySupplyZoomUpdates(Math.max(state.zoom, 0.05));
      }
    }
    return;
  }
  const tasks = [];
  if (needCentroids) tasks.push(ensureSupplyCentroids(false));
  if (needWarnings) tasks.push(refreshSupplyWarnings(false));
  else if (!supplyRoutesRendered && state.supplyCentroids) renderSupplyOverlay();
  await Promise.all(tasks);
  if (state.mode === 'supply') {
    renderSupplyOverlay();
  }
}

function renderSupplyProvinceSelection() {
  if (!state.pixelBuf || state.mode !== 'supply') return;
  const selectionKey = state.supplyRailDraft.join(',');
  if (selectionKey === state.supplySelectionKey) return;
  if (state.supplyRailDraft.length === 0 && !state.supplySelectionImageData) {
    state.supplySelectionKey = '';
    return;
  }
  ensureSupplySelectionSurface();
  if (!state.supplySelectionImageData || !state.supplySelectionPixelBuf) return;

  const w = state.width;
  const h = state.height;
  const output = state.supplySelectionPixelBuf;
  const dst32 = output.byteOffset % 4 === 0
    ? new Uint32Array(output.buffer, output.byteOffset, w * h)
    : null;
  const highlight32 = packRgba32(255, 199, 42, 150);

  let dirtyBounds = prevSupplySelectionBounds
    ? { ...prevSupplySelectionBounds }
    : null;

  if (prevSupplySelectionBounds) {
    const px0 = Math.max(0, prevSupplySelectionBounds.minX);
    const py0 = Math.max(0, prevSupplySelectionBounds.minY);
    const px1 = Math.min(w - 1, prevSupplySelectionBounds.maxX);
    const py1 = Math.min(h - 1, prevSupplySelectionBounds.maxY);
    if (dst32) {
      for (let y = py0; y <= py1; y++) {
        dst32.fill(0, y * w + px0, y * w + px1 + 1);
      }
    } else {
      for (let y = py0; y <= py1; y++) {
        for (let x = px0; x <= px1; x++) output[(y * w + x) * 4 + 3] = 0;
      }
    }
    prevSupplySelectionBounds = null;
  }

  let curBounds = null;
  if (state.supplyRailDraft.length > 0) {
    const { pids, maxPid } = ensurePixelProvinceIdBuffer();
    const boundsData = ensureProvincePixelBounds();
    const selectedFlags = new Uint8Array(maxPid + 1);
    let uMinX = w, uMinY = h, uMaxX = -1, uMaxY = -1;
    for (const provinceId of state.supplyRailDraft) {
      if (provinceId > 0 && provinceId <= maxPid) {
        selectedFlags[provinceId] = 1;
        const bOff = provinceId * 4;
        const pMaxX = boundsData[bOff + 2];
        if (pMaxX >= 0) {
          if (boundsData[bOff] < uMinX) uMinX = boundsData[bOff];
          if (boundsData[bOff + 1] < uMinY) uMinY = boundsData[bOff + 1];
          if (pMaxX > uMaxX) uMaxX = pMaxX;
          if (boundsData[bOff + 3] > uMaxY) uMaxY = boundsData[bOff + 3];
        }
      }
    }
    if (uMaxX >= uMinX && uMaxY >= uMinY) {
      curBounds = { minX: uMinX, minY: uMinY, maxX: uMaxX, maxY: uMaxY };
      prevSupplySelectionBounds = curBounds;
      dirtyBounds = mergeBoundsInto(dirtyBounds, curBounds);
      if (dst32) {
        for (let y = uMinY; y <= uMaxY; y++) {
          const rowBase = y * w;
          for (let x = uMinX; x <= uMaxX; x++) {
            const idx = rowBase + x;
            if (selectedFlags[pids[idx]]) dst32[idx] = highlight32;
          }
        }
      } else {
        for (let y = uMinY; y <= uMaxY; y++) {
          const rowBase = y * w;
          for (let x = uMinX; x <= uMaxX; x++) {
            const idx = rowBase + x;
            if (!selectedFlags[pids[idx]]) continue;
            const off = idx * 4;
            output[off] = 255;
            output[off + 1] = 199;
            output[off + 2] = 42;
            output[off + 3] = 150;
          }
        }
      }
    }
  }

  if (dirtyBounds) {
    const dx0 = Math.max(0, dirtyBounds.minX);
    const dy0 = Math.max(0, dirtyBounds.minY);
    const dw = Math.min(w - 1, dirtyBounds.maxX) - dx0 + 1;
    const dh = Math.min(h - 1, dirtyBounds.maxY) - dy0 + 1;
    if (dw > 0 && dh > 0) {
      supplySelectionCtx.putImageData(
        state.supplySelectionImageData, 0, 0, dx0, dy0, dw, dh,
      );
    }
  }
  state.supplySelectionKey = selectionKey;
}

function paintSupplySelectionSeeds(seeds) {
  if (!seeds.length || !state.pixelBuf) return;
  ensureSupplySelectionSurface();
  if (!state.supplySelectionImageData || !state.supplySelectionPixelBuf) return;
  const source = state.pixelBuf;
  const output = state.supplySelectionPixelBuf;
  let minX = state.width, minY = state.height, maxX = -1, maxY = -1;
  for (const [seedX, seedY] of seeds) {
    if (seedX < 0 || seedY < 0 || seedX >= state.width || seedY >= state.height) continue;
    const seedPixel = seedY * state.width + seedX;
    const seedOffset = seedPixel * 4;
    const targetR = source[seedOffset];
    const targetG = source[seedOffset + 1];
    const targetB = source[seedOffset + 2];
    const stack = [seedPixel];
    while (stack.length) {
      const pixel = stack.pop();
      const offset = pixel * 4;
      if (output[offset + 3] !== 0 ||
          source[offset] !== targetR || source[offset + 1] !== targetG ||
          source[offset + 2] !== targetB) continue;
      const x = pixel % state.width;
      const y = (pixel / state.width) | 0;
      output[offset] = 255;
      output[offset + 1] = 199;
      output[offset + 2] = 42;
      output[offset + 3] = 150;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (x > 0) stack.push(pixel - 1);
      if (x + 1 < state.width) stack.push(pixel + 1);
      if (y > 0) stack.push(pixel - state.width);
      if (y + 1 < state.height) stack.push(pixel + state.width);
    }
  }
  if (maxX >= minX && maxY >= minY) {
    prevSupplySelectionBounds = mergeBoundsInto(
      prevSupplySelectionBounds,
      { minX, minY, maxX, maxY },
    );
    supplySelectionCtx.putImageData(
      state.supplySelectionImageData, 0, 0,
      minX, minY, maxX - minX + 1, maxY - minY + 1,
    );
  }
  state.supplySelectionKey = state.supplyRailDraft.join(',');
}

function syncSupplyRailSelectState() {
  const select = $('#supply-rail-list');
  if (!select) return;
  if (state.railways.length === 0) {
    select.disabled = true;
    $('#btn-supply-rail-delete').disabled = true;
    select.value = '';
  } else {
    select.disabled = false;
    $('#btn-supply-rail-delete').disabled = state.supplyEditingRailIndex === null;
    select.value = state.supplyEditingRailIndex !== null &&
      state.railways[state.supplyEditingRailIndex]
      ? String(state.supplyEditingRailIndex)
      : '';
  }
}

function refreshSupplyRailList() {
  const select = $('#supply-rail-list');
  if (!select) return;
  if (state.railways.length === 0) {
    select.innerHTML = '<option value="">철도 없음</option>';
    syncSupplyRailSelectState();
    return;
  }
  const parts = new Array(state.railways.length + 1);
  parts[0] = '<option value="">철도 선택…</option>';
  for (let i = 0; i < state.railways.length; i++) {
    const railway = state.railways[i];
    parts[i + 1] = `<option value="${i}">철도 ${i + 1} · Lv.${railway.level} · ${railway.provinces.length}개</option>`;
  }
  select.innerHTML = parts.join('');
  syncSupplyRailSelectState();
}

function renderSupplyDraftLayer() {
  if (!ensureSupplySvgLayers()) return;
  supplyDraftLayer.replaceChildren();
  if (state.supplyRailDraft.length > 0) {
    const ns = 'http://www.w3.org/2000/svg';
    const points = state.supplyRailDraft
      .map(supplyPointForProvince)
      .filter(Boolean);
    if (points.length > 0) {
      const draft = document.createElementNS(ns, 'polyline');
      draft.setAttribute('points', points.map(point => `${point[0]},${point[1]}`).join(' '));
      draft.setAttribute('class', 'supply-rail supply-rail-draft');
      supplyDraftLayer.appendChild(draft);
    }
  }
}

function syncSupplyRouteSelectionHighlight() {
  const nextIndex = state.supplyEditingRailIndex;
  if (prevSupplySelectedIndex === nextIndex) return;
  const routeGroups = supplySvg?._routeGroups;
  if (routeGroups) {
    if (prevSupplySelectedIndex !== null) {
      const prevGroup = routeGroups.get(prevSupplySelectedIndex);
      if (prevGroup?._lines) {
        for (const line of prevGroup._lines) line.style.filter = '';
      }
    }
    if (nextIndex !== null) {
      const nextGroup = routeGroups.get(nextIndex);
      if (nextGroup?._lines) {
        for (const line of nextGroup._lines) line.style.filter = 'drop-shadow(0 0 2px white)';
      }
    }
  }
  prevSupplySelectedIndex = nextIndex;
}

function renderSupplyDraftAndSelectionOnly() {
  if (!supplyRoutesRendered) {
    renderSupplyOverlay();
    return;
  }
  syncSupplyRailSelectState();
  syncSupplyRouteSelectionHighlight();
  renderSupplyDraftLayer();
  renderSupplyProvinceSelection();
}

function updateSupplyRailLevelInPlace(index, level) {
  if (!supplyRoutesRendered || !supplySvg?._routeGroups?.has(index)) {
    renderSupplyOverlay();
    return;
  }
  const group = supplySvg._routeGroups.get(index);
  if (group._titleEl) {
    group._titleEl.textContent = `철도 ${index + 1} · Lv.${level} · 좌클릭 +1 / 우클릭 −1 · Shift+좌클릭 삭제`;
  }
  const strokeWidthStr = String(2 + level * 0.5);
  const labelText = `Lv.${level}`;
  if (group._lines) {
    for (const line of group._lines) line.style.strokeWidth = strokeWidthStr;
  }
  if (group._labels) {
    for (const label of group._labels) label.textContent = labelText;
  }
  const select = $('#supply-rail-list');
  const option = select?.options?.[index + 1];
  if (option && state.railways[index]) {
    option.textContent = `철도 ${index + 1} · Lv.${level} · ${state.railways[index].provinces.length}개`;
  }
  renderSupplyWarningsOnly();
}

function renderSupplyHubsOnly() {
  if (!supplyRoutesRendered) {
    renderSupplyOverlay();
    return;
  }
  ensureSupplySvgLayers();
  const ns = 'http://www.w3.org/2000/svg';
  supplyHubsLayer.replaceChildren();
  supplyHubCircles = [];
  const frag = document.createDocumentFragment();
  const hubRadius = String(6 / Math.max(state.zoom, 0.05));
  for (const node of state.supplyNodes) {
    const point = supplyPointForProvince(node.province);
    if (!point) continue;
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('class', 'supply-hub');
    circle.dataset.provinceId = String(node.province);
    circle.setAttribute('cx', String(point[0]));
    circle.setAttribute('cy', String(point[1]));
    circle.setAttribute('r', hubRadius);
    circle.addEventListener('mousedown', event => {
      if (state.mode !== 'supply') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.button === 0 && event.shiftKey) {
        handleSupplyHubClick(Math.floor(point[0]), Math.floor(point[1]), true, node.province);
      } else {
        onMouseDown(event);
      }
    });
    const title = document.createElementNS(ns, 'title');
    title.textContent = `보급허브 ${node.province} · Shift+좌클릭 삭제`;
    circle.appendChild(title);
    supplyHubCircles.push(circle);
    frag.appendChild(circle);
  }
  supplyHubsLayer.appendChild(frag);
}

function renderSupplyWarningsOnly() {
  if (!ensureSupplySvgLayers()) return;
  const ns = 'http://www.w3.org/2000/svg';
  supplyWarningsLayer.replaceChildren();
  supplyWarningZoomItems = [];
  if (!state.supplyWarnings.length) return;
  const frag = document.createDocumentFragment();
  const zoom = Math.max(state.zoom, 0.05);
  const rStr = String(8 / zoom);
  const yStr = String(3.5 / zoom);
  const fsStr = String(11 / zoom);
  for (const warning of state.supplyWarnings) {
    const fromPoint = warning.from !== undefined
      ? supplyPointForProvince(warning.from) : null;
    const toPoint = warning.to !== undefined
      ? supplyPointForProvince(warning.to) : null;
    const provincePoint = warning.province !== undefined
      ? supplyPointForProvince(warning.province) : null;
    let markerPoint = provincePoint;
    if (fromPoint && toPoint) {
      const segment = document.createElementNS(ns, 'line');
      segment.setAttribute('class', 'supply-warning-segment');
      segment.setAttribute('x1', String(fromPoint[0]));
      segment.setAttribute('y1', String(fromPoint[1]));
      segment.setAttribute('x2', String(toPoint[0]));
      segment.setAttribute('y2', String(toPoint[1]));
      const title = document.createElementNS(ns, 'title');
      title.textContent = supplyIssueLabel(warning);
      segment.appendChild(title);
      frag.appendChild(segment);
      markerPoint = [
        (fromPoint[0] + toPoint[0]) / 2,
        (fromPoint[1] + toPoint[1]) / 2,
      ];
    }
    if (!markerPoint) continue;
    const marker = document.createElementNS(ns, 'g');
    marker.setAttribute('class', 'supply-warning-icon');
    marker.setAttribute('transform', `translate(${markerPoint[0]} ${markerPoint[1]})`);
    const circle = document.createElementNS(ns, 'circle');
    circle.setAttribute('r', rStr);
    const text = document.createElementNS(ns, 'text');
    text.setAttribute('x', '0');
    text.setAttribute('y', yStr);
    text.setAttribute('font-size', fsStr);
    text.textContent = '!';
    const title = document.createElementNS(ns, 'title');
    title.textContent = supplyIssueLabel(warning);
    marker.append(circle, text, title);
    supplyWarningZoomItems.push({ circle, text });
    frag.appendChild(marker);
  }
  supplyWarningsLayer.appendChild(frag);
}

function renderSupplyOverlay() {
  if (!supplySvg) return;
  ensureSupplySvgLayers();
  supplySvg.setAttribute('width', String(state.width));
  supplySvg.setAttribute('height', String(state.height));
  supplySvg.setAttribute('viewBox', `0 0 ${state.width} ${state.height}`);
  supplyRoutesLayer.replaceChildren();
  refreshSupplyRailList();
  const selectedIndex = state.supplyEditingRailIndex;
  const safeZoom = Math.max(state.zoom, 0.05);
  renderRailwayDisplay(
    supplyRoutesLayer,
    state.railways,
    supplyPointForProvince,
    safeZoom,
    selectedIndex,
    handleSupplyRailPointer,
    supplySvg,
  );
  prevSupplySelectedIndex = selectedIndex;
  supplyRoutesRendered = Boolean(state.supplyCentroids || state.railways.length === 0);
  state.supplyRenderedZoom = state.zoom;
  renderSupplyDraftLayer();
  renderSupplyHubsOnly();
  renderSupplyWarningsOnly();
  renderSupplyProvinceSelection();
}

function supplyIssueLabel(issue) {
  const labels = {
    invalid_node_province: '허브가 유효한 육지 프로빈스에 있지 않습니다',
    stateless_node: '허브가 스테이트 없는 프로빈스에 있습니다',
    duplicate_node: '같은 프로빈스에 허브가 중복됩니다',
    invalid_railway_province: '철도가 유효한 육지 프로빈스를 벗어났습니다',
    stateless_railway: '철도가 스테이트 없는 프로빈스를 지납니다',
    disjointed_railway: '서로 인접하지 않은 철도 구간입니다',
    railway_too_short: '철도는 프로빈스 2개 이상이어야 합니다',
  };
  const label = labels[issue?.kind] || issue?.kind || '알 수 없는 보급망 오류';
  if (issue?.from !== undefined && issue?.to !== undefined) {
    return `${label} (${issue.from} → ${issue.to})`;
  }
  if (issue?.province !== undefined) return `${label} (${issue.province})`;
  return label;
}

function isRailSupplyWarning(warning) {
  return [
    'invalid_railway', 'invalid_railway_province', 'stateless_railway',
    'disjointed_railway', 'railway_level', 'railway_too_short',
  ].includes(warning?.kind);
}

function setSupplyRailWarnings(index, warnings = []) {
  state.supplyWarnings = state.supplyWarnings.filter(
    warning => !isRailSupplyWarning(warning) || warning.index !== index,
  );
  state.supplyWarnings.push(...warnings.map(warning => ({ ...warning, index })));
}

function removeSupplyRailWarnings(index) {
  state.supplyWarnings = state.supplyWarnings.flatMap(warning => {
    if (!isRailSupplyWarning(warning)) return [warning];
    if (warning.index === index) return [];
    if (Number.isInteger(warning.index) && warning.index > index) {
      return [{ ...warning, index: warning.index - 1 }];
    }
    return [warning];
  });
}

function insertSupplyRailWarnings(index, warnings = []) {
  state.supplyWarnings = state.supplyWarnings.map(warning => (
    isRailSupplyWarning(warning) && Number.isInteger(warning.index) && warning.index >= index
      ? { ...warning, index: warning.index + 1 }
      : warning
  ));
  state.supplyWarnings.push(...warnings.map(warning => ({ ...warning, index })));
}

let supplyWarningsPromise = null;

async function refreshSupplyWarnings(renderWhenDone = true) {
  if (!supplyWarningsPromise) {
    supplyWarningsPromise = (async () => {
      try {
        const result = await window.pywebview.api.validate_supply_network();
        if (!result || !result.ok) return false;
        state.supplyWarnings = [
          ...(result.issues || []),
          ...(result.warnings || []),
        ];
        state.supplyWarningsLoaded = true;
        return true;
      } catch (error) {
        console.error('supply validation failed', error);
        return false;
      } finally {
        supplyWarningsPromise = null;
      }
    })();
  }
  const ok = await supplyWarningsPromise;
  if (ok && renderWhenDone && state.mode === 'supply') {
    if (supplyRoutesRendered) renderSupplyWarningsOnly();
    else renderSupplyOverlay();
  }
}

async function handleSupplyHubClick(x, y, remove = false, provinceId = provinceIdAtPixel(x, y)) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  if (provinceId === null) return;
  const index = state.supplyNodes.findIndex(node => node.province === provinceId);
  if (remove) {
    if (index < 0) {
      setStatus(`프로빈스 ${provinceId}에는 삭제할 보급 허브가 없습니다.`);
      return;
    }
  } else {
    if (index >= 0) {
      setStatus(`프로빈스 ${provinceId}에는 이미 보급 허브가 있습니다.`);
      return;
    }
  }
  state.supplyMutationBusy = true;
  $('#supply-edit-readout').textContent =
    `보급 허브 ${remove ? '삭제' : '추가'} 중 · 프로빈스 ${provinceId}`;
  let result;
  try {
    result = remove
      ? await window.pywebview.api.delete_supply_node(provinceId)
      : await window.pywebview.api.add_supply_node(provinceId);
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  state.supplyMutationBusy = false;
  if (!result || !result.ok) {
    const firstIssue = result?.issues?.[0];
    setStatus(`보급 허브 ${remove ? '삭제' : '추가'} 실패: ${result?.error || supplyIssueLabel(firstIssue)}`);
    return;
  }
  if (remove) {
    const removed = state.supplyNodes.splice(index, 1)[0];
    state.supplyTemporaryPoints.delete(provinceId);
    state.undoStack.push({
      kind: 'supply_hub_delete', index, node: { ...removed }, x, y,
    });
  } else {
    const node = { level: Number(result.node?.level) || 1, province: provinceId };
    state.supplyNodes.push(node);
    state.supplyTemporaryPoints.set(provinceId, [x, y]);
    state.undoStack.push({ kind: 'supply_hub_add', node: { ...node }, x, y });
  }
  state.redoStack = [];
  updateUndoButtons();
  renderSupplyHubsOnly();
  $('#supply-edit-readout').textContent =
    `보급 허브 ${remove ? '삭제' : '추가'} 완료 · 프로빈스 ${provinceId}`;
  setStatus(`보급 허브 ${remove ? '삭제' : '추가'}: 프로빈스 ${provinceId}`);
}

function appendSupplyRailProvince(x, y) {
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null || state.supplyRailDraft.includes(provinceId)) return;
  state.supplyRailDraft.push(provinceId);
  state.supplyTemporaryPoints.set(provinceId, [x, y]);
  paintSupplySelectionSeeds([[x, y]]);
  $('#supply-edit-readout').textContent =
    `${state.supplyEditingRailIndex === null ? '새 철도' : `철도 ${state.supplyEditingRailIndex + 1} 편집`} · ` +
    `${state.supplyRailDraft.length}개 프로빈스 선택`;
  renderSupplyDraftAndSelectionOnly();
}

function handleSupplyRailClick(x, y) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null) return;
  const rgb = state.provinceRgbById.get(provinceId);
  const colorKey = rgb ? `${rgb[0]},${rgb[1]},${rgb[2]}` : '';
  if (!rgb || state.seaRgbSet.has(colorKey) || state.lakeRgbSet.has(colorKey) ||
      !state.assignments.has(provinceId)) {
    setStatus('철도는 스테이트에 할당된 육지 프로빈스에서 연결하세요.');
    return;
  }
  const previousPosition = state.supplyRailDraft.indexOf(provinceId);
  if (previousPosition >= 0) {
    state.supplyRailDraft = state.supplyRailDraft.slice(0, previousPosition + 1);
    renderSupplyDraftAndSelectionOnly();
  } else if (state.supplyRailDraft.length) {
    const start = state.supplyRailAnchor || supplyPointForProvince(state.supplyRailDraft.at(-1));
    if (!start) {setStatus('경로 시작 위치를 계산 중입니다. 잠시 후 다시 클릭하세요.'); return;}
    if (!appendSupplyRailLine(Math.floor(start[0]), Math.floor(start[1]), x, y)) return;
  } else {
    appendSupplyRailProvince(x, y);
  }
  state.supplyRailAnchor = [x, y];
  $('#supply-edit-readout').textContent = `${state.supplyRailDraft.length}개 프로빈스 · 다음 지점을 클릭하거나 적용`;
}

function handleSupplyRailPointer(event, index) {
  if (state.mode !== 'supply' || ![0, 2].includes(event.button)) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.button === 0) {
    if (event.shiftKey) deleteSupplyRailway(index);
    else changeSupplyRailLevel(index, 1);
  } else {
    onMouseDown(event);
    if (event.button === 2) state.supplyRightRailIndex = index;
  }
}

async function changeSupplyRailLevel(index, delta) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  const current = state.railways[index];
  if (!current) return;
  const level = Math.max(1, Math.min(5, current.level + delta));
  if (level === current.level) {setStatus(`철도 레벨은 1~5입니다. 현재 Lv.${level}`); return;}
  const before = {level: current.level, provinces: [...current.provinces]};
  const beforeWarnings = state.supplyWarnings.filter(warning => isRailSupplyWarning(warning) && warning.index === index);
  state.supplyMutationBusy = true;
  try {
    const result = await window.pywebview.api.upsert_supply_railway(index, {...before, level});
    if (!result?.ok || !result.valid) throw new Error(result?.error || supplyIssueLabel(result?.issues?.[0]));
    const after = {level: result.railway.level, provinces: [...result.railway.provinces]};
    state.railways[index] = after;
    setSupplyRailWarnings(index, result.warnings || []);
    state.undoStack.push({kind: 'supply_rail_edit', index, before, after,
      beforeWarnings, afterWarnings: result.warnings || []});
    state.redoStack = [];
    if (state.supplyEditingRailIndex === index) $('#supply-rail-level').value = String(level);
    updateUndoButtons();
    updateSupplyRailLevelInPlace(index, level);
    $('#supply-edit-readout').textContent = `철도 ${index + 1} · Lv.${before.level} → Lv.${level}`;
    setStatus(`철도 ${index + 1} 레벨 변경: ${level}`);
  } catch (error) {
    setStatus(`철도 레벨 변경 실패: ${error.message || error}`);
  } finally {
    state.supplyMutationBusy = false;
  }
}

function appendSupplyRailLine(x0, y0, x1, y1) {
  const previousLength = state.supplyRailDraft.length;
  const nextDraft = [...state.supplyRailDraft];
  const selectionSeeds = [];
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let steppedX = 0, steppedY = 0;
  let x = x0, y = y0;
  let safety = dx + dy + 2;
  while (safety-- > 0) {
    const provinceId = provinceIdAtPixel(x, y);
    const rgb = state.provinceRgbById.get(provinceId);
    const colorKey = rgb ? `${rgb[0]},${rgb[1]},${rgb[2]}` : '';
    if (!rgb || state.seaRgbSet.has(colorKey) || state.lakeRgbSet.has(colorKey) ||
        !state.assignments.has(provinceId)) {
      setStatus('연결 구간이 바다·미등록·미할당 프로빈스를 지납니다. 다른 지점을 선택하세요.');
      return false;
    }
    const existing = nextDraft.indexOf(provinceId);
    if (existing >= 0 && existing !== nextDraft.length - 1) nextDraft.splice(existing + 1);
    if (nextDraft.at(-1) !== provinceId) {
      nextDraft.push(provinceId);
      selectionSeeds.push([x, y]);
    }
    if (x === x1 && y === y1) break;
    if ((1 + 2 * steppedX) * dy < (1 + 2 * steppedY) * dx) {
      x += sx;
      steppedX += 1;
    } else {
      y += sy;
      steppedY += 1;
    }
  }
  state.supplyRailDraft = nextDraft;
  for (const [seedX, seedY] of selectionSeeds) {
    state.supplyTemporaryPoints.set(provinceIdAtPixel(seedX, seedY), [seedX, seedY]);
  }
  if (nextDraft.length !== previousLength || selectionSeeds.length) {
    $('#supply-edit-readout').textContent =
      `${state.supplyEditingRailIndex === null ? '새 철도' : `철도 ${state.supplyEditingRailIndex + 1} 편집`} · ` +
      `${state.supplyRailDraft.length}개 프로빈스 선택`;
    renderSupplyDraftAndSelectionOnly();
  }
  return true;
}

function beginSupplyRailEdit(index) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  const railway = state.railways[index];
  if (!railway) return;
  state.supplyEditingRailIndex = index;
  state.supplyRailDraft = [...railway.provinces];
  state.supplyRailAnchor = null;
  $('#supply-rail-level').value = String(railway.level);
  $('#supply-rail-list').value = String(index);
  $('#supply-edit-readout').textContent =
    `철도 ${index + 1} 편집 중 · 경로의 프로빈스를 클릭해 뒤 구간을 줄이거나 새 지점으로 연장 · 적용으로 확정`;
  renderSupplyDraftAndSelectionOnly();
}

function cancelSupplyRailway(announce = true) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  state.supplyRailAnchor = null;
  state.supplyRailDraft = [];
  state.supplyEditingRailIndex = null;
  renderSupplyDraftAndSelectionOnly();
  if (announce) {
    $('#supply-edit-readout').textContent = '철도 편집 취소 · 좌클릭으로 새 경로 작성';
  }
}

async function finishSupplyRailway() {
  if (state.supplyMutationBusy || state.historyBusy) return;
  if (state.supplyRailDraft.length < 2) {
    setStatus('철도 경로는 인접한 프로빈스 2개 이상을 클릭하여 연결하세요.');
    return;
  }
  const draft = [...state.supplyRailDraft];
  const editingIndex = state.supplyEditingRailIndex;
  const railway = {
    level: parseInt($('#supply-rail-level').value, 10) || 1,
    provinces: [...state.supplyRailDraft],
  };
  const before = editingIndex === null ? null : {
    level: state.railways[editingIndex].level,
    provinces: [...state.railways[editingIndex].provinces],
  };
  const beforeWarnings = editingIndex === null ? [] : state.supplyWarnings.filter(
    warning => isRailSupplyWarning(warning) && warning.index === editingIndex,
  );
  state.supplyMutationBusy = true;
  $('#supply-edit-readout').textContent = '철도 적용 중…';
  let result;
  try {
    result = await window.pywebview.api.upsert_supply_railway(
      editingIndex, railway,
    );
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  state.supplyMutationBusy = false;
  if (!result || !result.ok || !result.valid) {
    const firstIssue = result?.issues?.[0];
    state.supplyRailDraft = draft;
    state.supplyEditingRailIndex = editingIndex;
    renderSupplyOverlay();
    setStatus(`철도 적용 실패: ${result?.error || supplyIssueLabel(firstIssue)}`);
    return;
  }
  const index = Number(result.index);
  const saved = {
    level: Number(result.railway.level),
    provinces: result.railway.provinces.map(Number),
  };
  if (editingIndex === null) state.railways.splice(index, 0, saved);
  else state.railways[index] = saved;
  setSupplyRailWarnings(index, result.warnings || []);
  state.supplyRailDraft = [];
  state.supplyEditingRailIndex = null;
  state.undoStack.push(editingIndex === null
    ? {
        kind: 'supply_rail_create', index, railway: saved,
        warnings: result.warnings || [],
      }
    : {
        kind: 'supply_rail_edit', index, before, after: saved,
        beforeWarnings, afterWarnings: result.warnings || [],
      });
  state.redoStack = [];
  updateUndoButtons();
  renderSupplyOverlay();
  const warningText = result.warnings?.length
    ? ` · 확인할 구간 ${result.warnings.length}개를 빨간 !로 표시`
    : '';
  $('#supply-edit-readout').textContent = `철도 적용 완료${warningText} · 좌클릭으로 새 경로 작성`;
  setStatus(`철도 ${editingIndex === null ? '생성' : '수정'} 완료${warningText}`);
}

async function deleteSelectedSupplyRailway() {
  const selectedValue = parseInt($('#supply-rail-list').value, 10);
  const index = state.supplyEditingRailIndex !== null
    ? state.supplyEditingRailIndex
    : selectedValue;
  return deleteSupplyRailway(index);
}

async function deleteSupplyRailway(index) {
  if (state.supplyMutationBusy || state.historyBusy) return;
  if (!Number.isInteger(index) || !state.railways[index]) return;
  const previous = cloneSupplyNetwork();
  const deletedRailway = {
    level: state.railways[index].level,
    provinces: [...state.railways[index].provinces],
  };
  const previousDraft = [...state.supplyRailDraft];
  const previousAnchor = state.supplyRailAnchor;
  const previousEditingIndex = state.supplyEditingRailIndex;
  state.railways.splice(index, 1);
  state.supplyEditingRailIndex = null;
  state.supplyRailDraft = [];
  state.supplyRailAnchor = null;
  renderSupplyOverlay();
  $('#supply-edit-readout').textContent = `철도 ${index + 1} 삭제 중…`;
  state.supplyMutationBusy = true;
  let result;
  try {
    result = await window.pywebview.api.delete_supply_railway(index);
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  state.supplyMutationBusy = false;
  if (!result || !result.ok) {
    state.supplyNodes = previous.nodes;
    state.railways = previous.railways;
    state.supplyRailDraft = previousDraft;
    state.supplyRailAnchor = previousAnchor;
    state.supplyEditingRailIndex = previousEditingIndex;
    renderSupplyOverlay();
    setStatus(`철도 삭제 실패: ${result?.error || 'unknown'}`);
    return;
  }
  state.undoStack.push({
    kind: 'supply_rail_delete',
    index,
    railway: deletedRailway,
    warnings: state.supplyWarnings.filter(
      warning => isRailSupplyWarning(warning) && warning.index === index,
    ),
  });
  removeSupplyRailWarnings(index);
  state.redoStack = [];
  updateUndoButtons();
  renderSupplyOverlay();
  $('#supply-edit-readout').textContent =
    `철도 ${index + 1} 삭제 완료 · 남은 철도 ${state.railways.length}개`;
  setStatus(`철도 ${index + 1} 삭제 완료`);
}

function applySupplyZoomUpdates(safeZoom) {
  const hubR = String(6 / safeZoom);
  for (let i = 0; i < supplyHubCircles.length; i++) {
    supplyHubCircles[i].setAttribute('r', hubR);
  }
  updateRailwayDisplayZoom(supplySvg, safeZoom);
  if (supplyWarningZoomItems.length > 0) {
    const warnR = String(8 / safeZoom);
    const warnY = String(3.5 / safeZoom);
    const warnFs = String(11 / safeZoom);
    for (let i = 0; i < supplyWarningZoomItems.length; i++) {
      const item = supplyWarningZoomItems[i];
      item.circle.setAttribute('r', warnR);
      item.text.setAttribute('y', warnY);
      item.text.setAttribute('font-size', warnFs);
    }
  }
  state.supplyRenderedZoom = state.zoom;
}

function applyTransform() {
  if (buildingEditor.active) buildingEditor.view.schedule();
  const t = `translate(${state.panX}px, ${state.panY}px) scale(${state.zoom})`;
  canvas.style.transform = t;
  overlayCanvas.style.transform = t;
  protectCanvas.style.transform = t;
  riversLayerCanvas.style.transform = t;
  heightmapLayerCanvas.style.transform = t;
  supplySvg.style.transform = t;
  supplySelectionCanvas.style.transform = t;
  provinceMoveHoleCanvas.style.transform = t;
  applyProvinceMoveCanvasTransform();
  applySupportLassoCanvasTransform();
  if (state.mode === 'supply' && state.supplyRenderedZoom !== state.zoom) {
    applySupplyZoomUpdates(Math.max(state.zoom, 0.05));
  }
  terrainLayerCanvas.style.transform = t;
  if (state.referenceLayers.length > 0) {
    referenceLayerHost.style.width = `${state.width}px`;
    referenceLayerHost.style.height = `${state.height}px`;
    referenceLayerHost.style.transform = t;
    referenceLayerHost.style.setProperty('--reference-handle-size', `${10 / state.zoom}px`);
    referenceLayerHost.style.setProperty('--reference-pivot-size', `${12 / state.zoom}px`);
    referenceLayerHost.style.setProperty('--reference-rotate-offset', `${28 / state.zoom}px`);
    referenceLayerHost.style.setProperty('--reference-border-width', `${1 / state.zoom}px`);
  }
  updateZoomLabel();
  scheduleProvinceBorderRender();
  scheduleSelectionOverlayRender();
  // SVG 마커는 transform과 별개로 화면 좌표로 다시 계산
  renderMarkers();
  provinceSearch.render();
  victoryPointOverlay.schedule();
}

function screenToPixel(clientX, clientY) {
  const rect = getCanvasAreaRect();
  const x = (clientX - rect.left - state.panX) / state.zoom;
  const y = (clientY - rect.top - state.panY) / state.zoom;
  return [Math.floor(x), Math.floor(y)];
}

function screenToMapPoint(clientX, clientY) {
  const rect = getCanvasAreaRect();
  return [
    (clientX - rect.left - state.panX) / state.zoom,
    (clientY - rect.top - state.panY) / state.zoom,
  ];
}

// ---------- 픽셀 조작 ----------
function getPixel(x, y) {
  const i = (y * state.width + x) * 4;
  const buf = state.pixelBuf;
  return [buf[i], buf[i + 1], buf[i + 2]];
}

function setPixelRaw(x, y, r, g, b) {
  const pixelIndex = y * state.width + x;
  const i = pixelIndex * 4;
  const buf = state.pixelBuf;
  buf[i] = r;
  buf[i + 1] = g;
  buf[i + 2] = b;
  buf[i + 3] = 255;
  markDirtyPixel(dirtyRects.province, x, y);
  state.provincePixelsRevision++;
  if (state.pixelProvinceIds && !state.pixelProvinceIdsDirty) {
    const packed = (r << 16) | (g << 8) | b;
    let pid;
    if (packed === 0) {
      pid = 0;
    } else if (packed === lastSetRgbPacked && lastSetRgbMapSize === state.rgbToProvinceId.size) {
      pid = lastSetRgbPid;
    } else {
      pid = state.rgbToProvinceId.get(`${r},${g},${b}`) || 0;
      lastSetRgbPacked = packed;
      lastSetRgbPid = pid;
      lastSetRgbMapSize = state.rgbToProvinceId.size;
    }
    if (pid <= 65535 || state.pixelProvinceIds instanceof Uint32Array) {
      state.pixelProvinceIds[pixelIndex] = pid;
      if (pid > state.maxProvinceId) state.maxProvinceId = pid;
    } else {
      invalidatePixelProvinceIdBuffer();
    }
  }
  state.stateImageDirty = true;
  state.regionImageDirty = true;
  state.stateBordersDirty = true;
  state.stateBorderImageData = null;
  if (!state.stateBorderFullDirty) {
    const sb = state.stateBorderDirtyBounds;
    if (!sb) {
      state.stateBorderDirtyBounds = { minX: x, minY: y, maxX: x, maxY: y };
    } else {
      if (x < sb.minX) sb.minX = x;
      if (y < sb.minY) sb.minY = y;
      if (x > sb.maxX) sb.maxX = x;
      if (y > sb.maxY) sb.maxY = y;
    }
  }
}

function getTerrainIndex(x, y) {
  return state.terrainIndexBuf[y * state.width + x];
}

function setTerrainPixelRaw(x, y, terrainIndex) {
  const entry = state.terrainPalette[terrainIndex] || terrainPaletteEntry(terrainIndex);
  if (!entry || !state.terrainPixelBuf || !state.terrainIndexBuf) return;
  const offset = (y * state.width + x) * 4;
  state.terrainPixelBuf[offset] = entry.rgb[0];
  state.terrainPixelBuf[offset + 1] = entry.rgb[1];
  state.terrainPixelBuf[offset + 2] = entry.rgb[2];
  state.terrainPixelBuf[offset + 3] = 255;
  state.terrainIndexBuf[y * state.width + x] = terrainIndex;
  markDirtyPixel(dirtyRects.terrain, x, y);
}

function getHeightmapValue(x, y) {
  return state.heightmapValueBuf[y * state.width + x];
}

function heightmapHueRgb(value) {
  // Keep the useful HOI4 terrain-height range in the full blue-to-red arc.
  // Values outside the two anchors stay pinned to their endpoint colour.
  const normalized = Math.max(0, Math.min(1, (value - 89) / (160 - 89)));
  const hue = (1 - normalized) * 240;
  const sector = hue / 60;
  const x = Math.round(255 * (1 - Math.abs((sector % 2) - 1)));
  if (sector < 1) return [255, x, 0];
  if (sector < 2) return [x, 255, 0];
  if (sector < 3) return [0, 255, x];
  if (sector < 4) return [0, x, 255];
  if (sector < 5) return [x, 0, 255];
  return [255, 0, x];
}

const HEIGHTMAP_HUE_LUT = Array.from(
  { length: 256 }, (_, value) => heightmapHueRgb(value),
);
const HEIGHTMAP_HUE_LUT32 = new Uint32Array(256);
const HEIGHTMAP_GRAY_LUT32 = new Uint32Array(256);
for (let v = 0; v < 256; v++) {
  const hc = HEIGHTMAP_HUE_LUT[v];
  HEIGHTMAP_HUE_LUT32[v] = packRgba32(hc[0], hc[1], hc[2], 255);
  HEIGHTMAP_GRAY_LUT32[v] = packRgba32(v, v, v, 255);
}

function setHeightmapDisplayPixel(offset, value) {
  if (state.heightmapHueDisplay) {
    const color = HEIGHTMAP_HUE_LUT[value];
    state.heightmapPixelBuf[offset] = color[0];
    state.heightmapPixelBuf[offset + 1] = color[1];
    state.heightmapPixelBuf[offset + 2] = color[2];
  } else {
    state.heightmapPixelBuf[offset] = value;
    state.heightmapPixelBuf[offset + 1] = value;
    state.heightmapPixelBuf[offset + 2] = value;
  }
  state.heightmapPixelBuf[offset + 3] = 255;
}

function refreshHeightmapDisplay() {
  if (!state.heightmapImageData || !state.heightmapPixelBuf ||
      !state.heightmapValueBuf) return;
  const vals = state.heightmapValueBuf;
  const dst = state.heightmapPixelBuf;
  const total = vals.length;
  const lut32 = state.heightmapHueDisplay
    ? HEIGHTMAP_HUE_LUT32
    : HEIGHTMAP_GRAY_LUT32;
  if (dst.byteOffset % 4 === 0) {
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, total);
    for (let index = 0; index < total; index++) {
      dst32[index] = lut32[vals[index]];
    }
  } else {
    for (let index = 0; index < total; index++) {
      setHeightmapDisplayPixel(index * 4, vals[index]);
    }
  }
  resetDirtyRect(dirtyRects.heightmap);
  if (heightmapLayerCanvas.width === state.width &&
      heightmapLayerCanvas.height === state.height) {
    heightmapLayerCtx.putImageData(state.heightmapImageData, 0, 0);
  }
}

function setHeightmapPixelRaw(x, y, value) {
  value = Math.max(0, Math.min(255, Math.round(value)));
  const index = y * state.width + x;
  const offset = index * 4;
  state.heightmapValueBuf[index] = value;
  if (state.heightmapPixelBuf) {
    setHeightmapDisplayPixel(offset, value);
    markDirtyPixel(dirtyRects.heightmap, x, y);
  }
}

function getRiverIndex(x, y) {
  return state.riversIndexBuf[y * state.width + x];
}

function riverBackgroundIndex(x, y) {
  ensureWaterRgbBitsets();
  const off = (y * state.width + x) * 4;
  const buf = state.pixelBuf;
  const packed = (buf[off] << 16) | (buf[off + 1] << 8) | buf[off + 2];
  const byteIdx = packed >>> 3;
  const bitMask = 1 << (packed & 7);
  return ((seaRgbBits[byteIdx] | lakeRgbBits[byteIdx]) & bitMask) ? 254 : 255;
}

function protectedProvinceKindAt(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return null;
  if (!state.protectLakes && !state.protectSea) return null;
  ensureWaterRgbBitsets();
  const off = (y * state.width + x) * 4;
  const buf = state.pixelBuf;
  const packed = (buf[off] << 16) | (buf[off + 1] << 8) | buf[off + 2];
  const byteIdx = packed >>> 3;
  const bitMask = 1 << (packed & 7);
  if (state.protectLakes && (lakeRgbBits[byteIdx] & bitMask)) return 'lake';
  if (state.protectSea && (seaRgbBits[byteIdx] & bitMask)) return 'sea';
  return null;
}

function setRiverPixelRaw(x, y, index) {
  const bufferIndex = y * state.width + x;
  const offset = bufferIndex * 4;
  state.riversIndexBuf[bufferIndex] = index;
  setRiverDisplayPixel(offset, index);
  markDirtyPixel(dirtyRects.rivers, x, y);
}

function paintPixel(x, y) {
  const w = state.width;
  if (x < 0 || y < 0 || x >= w || y >= state.height) return;

  const off = (y * w + x) * 4;
  const buf = state.pixelBuf;
  const r0 = buf[off];
  const g0 = buf[off + 1];
  const b0 = buf[off + 2];

  // 스트로크 잠금: 시작 시점 색과 같은 픽셀만 허용 (실수로 다른 프로빈스 침범 방지)
  const lock = state.strokeLockRgb;
  if (lock !== null) {
    if (r0 !== lock[0] || g0 !== lock[1] || b0 !== lock[2]) return;
  }

  const [r, g, b] = state.currentRgb;
  if (r0 === r && g0 === g && b0 === b) return; // 변화 없음

  // 보호 토글 검사 (24-bit RGB 비트셋: 문자열/배열 할당 0)
  if (state.protectLakes || state.protectSea) {
    ensureWaterRgbBitsets();
    const packed = (r0 << 16) | (g0 << 8) | b0;
    const byteIdx = packed >>> 3;
    const bitMask = 1 << (packed & 7);
    if (state.protectLakes && (lakeRgbBits[byteIdx] & bitMask)) return;
    if (state.protectSea && (seaRgbBits[byteIdx] & bitMask)) return;
  }

  // 스트로크 변경분 기록
  state.strokeChanges.push([x, y, r0, g0, b0]);
  state.strokePixels.push([x, y]);

  setPixelRaw(x, y, r, g, b);
}

function paintTerrainPixel(x, y) {
  if (!state.terrainEditable ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const currentIndex = getTerrainIndex(x, y);
  if (state.strokeLockTerrainIndex !== null &&
      currentIndex !== state.strokeLockTerrainIndex) return;
  if (currentIndex === state.currentTerrainIndex) return;

  state.strokeChanges.push([x, y, currentIndex]);
  state.strokePixels.push([x, y]);
  setTerrainPixelRaw(x, y, state.currentTerrainIndex);
}

function paintLine(x0, y0, x1, y1) {
  // Bresenham
  let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  // 안전 상한
  let safety = (Math.abs(x1 - x0) + Math.abs(y1 - y0)) * 4 + 8;
  while (safety-- > 0) {
    paintPixel(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
}

function paintTerrainLine(x0, y0, x1, y1) {
  let dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  let dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  let x = x0, y = y0;
  let safety = (Math.abs(x1 - x0) + Math.abs(y1 - y0)) * 4 + 8;
  while (safety-- > 0) {
    paintTerrainPixel(x, y);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x += sx; }
    if (e2 <= dx) { err += dx; y += sy; }
  }
}

function heightmapBrushSettings() {
  return {
    radius: Math.max(0.5, (Number($('#height-brush-size')?.value) || 32) / 2),
    strength: Math.max(0.01, Math.min(1, (Number($('#height-brush-strength')?.value) || 25) / 100)),
    target: Math.max(0, Math.min(255, Number($('#height-brush-value')?.value) || 0)),
  };
}

function paintHeightmapBrush(centerX, centerY, settings = heightmapBrushSettings()) {
  if (!state.heightmapEditable || !state.heightmapValueBuf) return;
  const { radius, strength, target } = settings;
  const radiusSq = radius * radius;
  const invRadius = 1 / Math.max(radius, 0.5);
  const w = state.width;
  const minX = Math.max(0, Math.floor(centerX - radius));
  const maxX = Math.min(w - 1, Math.ceil(centerX + radius));
  const minY = Math.max(0, Math.floor(centerY - radius));
  const maxY = Math.min(state.height - 1, Math.ceil(centerY + radius));
  const checkWater = state.protectLakes || state.protectSea;
  if (checkWater) ensureWaterRgbBitsets();
  const pBuf = state.pixelBuf;
  const valBuf = state.heightmapValueBuf;
  const targetSign = Math.sign(target);

  for (let y = minY; y <= maxY; y++) {
    const dy = y + 0.5 - centerY;
    const dySq = dy * dy;
    const rowBase = y * w;
    for (let x = minX; x <= maxX; x++) {
      const dx = x + 0.5 - centerX;
      const distSq = dx * dx + dySq;
      if (distSq > radiusSq) continue;
      const key = rowBase + x;
      if (checkWater) {
        const pOff = key * 4;
        const packed = (pBuf[pOff] << 16) | (pBuf[pOff + 1] << 8) | pBuf[pOff + 2];
        const byteIdx = packed >>> 3;
        const bitMask = 1 << (packed & 7);
        if ((state.protectLakes && (lakeRgbBits[byteIdx] & bitMask)) ||
            (state.protectSea && (seaRgbBits[byteIdx] & bitMask))) {
          continue;
        }
      }
      const distance = Math.sqrt(distSq);
      const falloff = Math.max(0, 1 - distance * invRadius);
      const current = valBuf[key];
      let next = Math.round(current + (target - current) * strength * falloff);
      if (next === current && current !== target && falloff > 0.35) {
        next = current + (target > current ? 1 : (target < current ? -1 : targetSign));
      }
      if (next < 0) next = 0;
      else if (next > 255) next = 255;
      if (next === current) continue;
      if (strokeOrigValues && strokeOrigValues[key] < 0) {
        strokeOrigValues[key] = current;
        strokeOrigIndices.push(key);
      }
      setHeightmapPixelRaw(x, y, next);
    }
  }
}

function paintHeightmapLine(x0, y0, x1, y1) {
  const settings = heightmapBrushSettings();
  const distance = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.max(1, Math.ceil(distance / Math.max(1, settings.radius * 0.3)));
  for (let step = 1; step <= steps; step++) {
    const t = step / steps;
    paintHeightmapBrush(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, settings);
  }
}

function paintRiverPixel(x, y, requestedIndex = state.currentRiverIndex) {
  if (!state.riversEditable || !state.riversIndexBuf ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const next = requestedIndex === 'erase'
    ? riverBackgroundIndex(x, y)
    : Number(requestedIndex);
  if (!(Number.isInteger(next) && ((next >= 0 && next <= 11) || next === 254 || next === 255))) return;
  const key = y * state.width + x;
  const current = state.riversIndexBuf[key];
  if (current === next) return;
  if (strokeOrigValues && strokeOrigValues[key] < 0) {
    strokeOrigValues[key] = current;
    strokeOrigIndices.push(key);
  }
  setRiverPixelRaw(x, y, next);
}

function paintRiverOrthogonalLine(x0, y0, x1, y1) {
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx - dy;
  let safety = (dx + dy) * 3 + 8;
  while (safety-- > 0) {
    paintRiverPixel(x, y);
    if (x === x1 && y === y1) break;
    const twice = error * 2;
    if (twice > -dy && x !== x1) {
      error -= dy;
      x += sx;
      paintRiverPixel(x, y);
    }
    if (twice < dx && y !== y1) {
      error += dx;
      y += sy;
    }
  }
}

function activeCountryFillRevision() {
  const checked = Boolean($('#layer-country-colors-toggle')?.checked);
  return checked && countryOverlay.fillRevision === countryOverlay.revision
    ? countryOverlay.fillRevision
    : -1;
}

function recordProvinceCanvasState() {
  state.mapCanvasBase.kind = 'province';
  state.mapCanvasBase.revision = state.provincePixelsRevision;
  state.mapCanvasBase.countryFillRev = activeCountryFillRevision();
  if (buildingEditor?.view?.models?.terrain) {
    buildingEditor.view.models.terrain.dirty = true;
  }
}

function flushCanvas() {
  if (!state.imageData) return;
  resetDirtyRect(dirtyRects.province);
  countryOverlay.drawProvinceBase(ctx, state.imageData, null);
  recordProvinceCanvasState();
}

function flushCanvasDirty() {
  if (!state.imageData) return;
  if (state.mapCanvasBase.kind !== 'province' ||
      state.mapCanvasBase.countryFillRev !== activeCountryFillRevision()) {
    flushCanvas();
    return;
  }
  const rect = consumeDirtyRect(dirtyRects.province, state.width, state.height);
  if (!rect) return;
  if (rect.w * rect.h > state.width * state.height * 0.5) {
    countryOverlay.drawProvinceBase(ctx, state.imageData, null);
  } else {
    countryOverlay.drawProvinceBase(ctx, state.imageData, rect);
  }
  recordProvinceCanvasState();
}

function ensureProvinceBaseOnCanvas() {
  if (!state.imageData) return;
  if (state.mapCanvasBase.kind === 'province' &&
      state.mapCanvasBase.revision === state.provincePixelsRevision &&
      dirtyRects.province.maxX < dirtyRects.province.minX &&
      state.mapCanvasBase.countryFillRev === activeCountryFillRevision()) {
    return;
  }
  flushCanvas();
}

function refreshMapBase() {
  if (!state.loaded) return;
  if (state.mode === 'state') {
    ensureStateImageData();
    ctx.putImageData(state.stateImageData, 0, 0);
    state.mapCanvasBase.kind = 'state';
  } else if (state.mode === 'region') {
    ensureRegionImageData();
    ctx.putImageData(state.regionImageData, 0, 0);
    state.mapCanvasBase.kind = 'region';
  } else {
    flushCanvas();
  }
}

function flushTerrainCanvas() {
  resetDirtyRect(dirtyRects.terrain);
  if (state.terrainImageData &&
      terrainLayerCanvas.width === state.width &&
      terrainLayerCanvas.height === state.height) {
    terrainLayerCtx.putImageData(state.terrainImageData, 0, 0);
  }
}

function flushTerrainCanvasDirty() {
  const rect = consumeDirtyRect(dirtyRects.terrain, state.width, state.height);
  if (!rect || !state.terrainImageData ||
      terrainLayerCanvas.width !== state.width ||
      terrainLayerCanvas.height !== state.height) {
    return;
  }
  if (rect.w * rect.h > state.width * state.height * 0.5) {
    terrainLayerCtx.putImageData(state.terrainImageData, 0, 0);
  } else {
    terrainLayerCtx.putImageData(
      state.terrainImageData, 0, 0, rect.x, rect.y, rect.w, rect.h,
    );
  }
}

function flushHeightmapCanvas() {
  resetDirtyRect(dirtyRects.heightmap);
  if (state.heightmapImageData &&
      heightmapLayerCanvas.width === state.width &&
      heightmapLayerCanvas.height === state.height) {
    heightmapLayerCtx.putImageData(state.heightmapImageData, 0, 0);
  }
}

function flushHeightmapCanvasDirty() {
  const rect = consumeDirtyRect(dirtyRects.heightmap, state.width, state.height);
  if (!rect || !state.heightmapImageData ||
      heightmapLayerCanvas.width !== state.width ||
      heightmapLayerCanvas.height !== state.height) {
    return;
  }
  if (rect.w * rect.h > state.width * state.height * 0.5) {
    heightmapLayerCtx.putImageData(state.heightmapImageData, 0, 0);
  } else {
    heightmapLayerCtx.putImageData(
      state.heightmapImageData, 0, 0, rect.x, rect.y, rect.w, rect.h,
    );
  }
}

function flushRiversCanvas() {
  resetDirtyRect(dirtyRects.rivers);
  const full = state.mode === 'rivers';
  const imageData = full ? ensureRiversFullImageData() : state.riversImageData;
  if (imageData &&
      riversLayerCanvas.width === state.width &&
      riversLayerCanvas.height === state.height) {
    riversLayerCtx.putImageData(imageData, 0, 0);
    state.riversDisplayMode = full ? 'full' : 'overlay';
  }
}

function flushRiversCanvasDirty() {
  const full = state.mode === 'rivers';
  const expectedMode = full ? 'full' : 'overlay';
  if (state.riversDisplayMode !== expectedMode) {
    flushRiversCanvas();
    return;
  }
  const rect = consumeDirtyRect(dirtyRects.rivers, state.width, state.height);
  const imageData = full ? ensureRiversFullImageData() : state.riversImageData;
  if (!rect || !imageData ||
      riversLayerCanvas.width !== state.width ||
      riversLayerCanvas.height !== state.height) {
    return;
  }
  if (rect.w * rect.h > state.width * state.height * 0.5) {
    riversLayerCtx.putImageData(imageData, 0, 0);
  } else {
    riversLayerCtx.putImageData(
      imageData, 0, 0, rect.x, rect.y, rect.w, rect.h,
    );
  }
}

function compileBorderShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) || 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}

function createBorderProgram(gl, vertexSource, fragmentSource) {
  const vertex = compileBorderShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileBorderShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) || 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

function initProvinceBorderRenderer() {
  if (provinceBorderRenderer) return provinceBorderRenderer;
  const gl = provinceBorderCanvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    provinceBorderRenderer = {
      available: false,
      error: 'WebGL2를 사용할 수 없습니다.',
    };
    return provinceBorderRenderer;
  }

  const fullscreenVertex = `#version 300 es
    precision highp float;
    void main() {
      vec2 position;
      if (gl_VertexID == 0) position = vec2(-1.0, -1.0);
      else if (gl_VertexID == 1) position = vec2(3.0, -1.0);
      else position = vec2(-1.0, 3.0);
      gl_Position = vec4(position, 0.0, 1.0);
    }
  `;
  const maskFragment = `#version 300 es
    precision highp float;
    precision highp int;
    uniform sampler2D u_provinces;
    uniform ivec2 u_map_size;
    uniform bool u_state_layer;
    out vec4 out_color;

    bool differs(ivec2 a, ivec2 b) {
      vec3 first = texelFetch(u_provinces, a, 0).rgb;
      vec3 second = texelFetch(u_provinces, b, 0).rgb;
      if (u_state_layer) {
        bool either_assigned = any(greaterThan(first, vec3(0.0))) ||
                               any(greaterThan(second, vec3(0.0)));
        return either_assigned && any(notEqual(first, second));
      }
      return any(notEqual(first, second));
    }

    void main() {
      ivec2 cell = ivec2(gl_FragCoord.xy);
      bool edge = false;
      if (cell.x + 1 < u_map_size.x) {
        edge = edge || differs(cell, cell + ivec2(1, 0));
      }
      if (cell.y + 1 < u_map_size.y) {
        edge = edge || differs(cell, cell + ivec2(0, 1));
      }
      out_color = vec4(edge ? 1.0 : 0.0, 0.0, 0.0, 1.0);
    }
  `;
  const screenFragment = `#version 300 es
    precision highp float;
    precision highp int;
    uniform sampler2D u_provinces;
    uniform sampler2D u_border_mask;
    uniform sampler2D u_states;
    uniform sampler2D u_state_border_mask;
    uniform ivec2 u_map_size;
    uniform vec2 u_pan;
    uniform float u_zoom;
    uniform float u_device_scale;
    uniform float u_framebuffer_height;
    uniform float u_line_width;
    uniform float u_state_line_width;
    uniform bool u_show_province;
    uniform bool u_show_state;
    uniform vec3 u_province_color;
    uniform vec3 u_state_color;
    out vec4 out_color;

    bool differsFromCenter(vec3 center, ivec2 neighbor, bool state_layer, bool center_assigned) {
      if (state_layer) {
        vec3 second = texelFetch(u_states, neighbor, 0).rgb;
        bool either_assigned = center_assigned || any(greaterThan(second, vec3(0.0)));
        return either_assigned && any(notEqual(center, second));
      }
      return any(notEqual(center, texelFetch(u_provinces, neighbor, 0).rgb));
    }

    float layerAlpha(
      vec2 map_point,
      float physical_zoom,
      float lod,
      float line_width,
      bool state_layer
    ) {
      float mip_alpha = 0.0;
      if (physical_zoom < 1.25) {
        vec2 uv = (map_point + vec2(0.5)) / vec2(u_map_size);
        float mask_coverage = state_layer
          ? textureLod(u_state_border_mask, uv, lod).r
          : textureLod(u_border_mask, uv, lod).r;
        mip_alpha = clamp(
          mask_coverage * line_width / max(u_zoom, 0.02),
          0.0,
          1.0
        );
      }
      float alpha = mip_alpha;
      if (physical_zoom > 0.75) {
        float feather = max(0.5 / u_device_scale, 0.12);
        float half_width = line_width * 0.5;
        float limit_px = half_width + feather;
        vec2 inside = fract(map_point);
        float left_px = inside.x * u_zoom;
        float right_px = (1.0 - inside.x) * u_zoom;
        float top_px = inside.y * u_zoom;
        float bottom_px = (1.0 - inside.y) * u_zoom;
        float exact_alpha = 0.0;
        if (left_px < limit_px || right_px < limit_px ||
            top_px < limit_px || bottom_px < limit_px) {
          ivec2 cell = ivec2(floor(map_point));
          vec3 center = state_layer
            ? texelFetch(u_states, cell, 0).rgb
            : texelFetch(u_provinces, cell, 0).rgb;
          bool center_assigned = state_layer && any(greaterThan(center, vec3(0.0)));
          float distance_px = 1.0e20;
          if (left_px < limit_px && cell.x > 0 &&
              differsFromCenter(center, cell + ivec2(-1, 0), state_layer, center_assigned)) {
            distance_px = left_px;
          }
          if (right_px < limit_px && right_px < distance_px && cell.x + 1 < u_map_size.x &&
              differsFromCenter(center, cell + ivec2(1, 0), state_layer, center_assigned)) {
            distance_px = right_px;
          }
          if (top_px < limit_px && top_px < distance_px && cell.y > 0 &&
              differsFromCenter(center, cell + ivec2(0, -1), state_layer, center_assigned)) {
            distance_px = top_px;
          }
          if (bottom_px < limit_px && bottom_px < distance_px && cell.y + 1 < u_map_size.y &&
              differsFromCenter(center, cell + ivec2(0, 1), state_layer, center_assigned)) {
            distance_px = bottom_px;
          }
          exact_alpha = clamp(
            (limit_px - distance_px) / (2.0 * feather),
            0.0,
            1.0
          );
        }
        alpha = mix(
          mip_alpha,
          exact_alpha,
          smoothstep(0.75, 1.25, physical_zoom)
        );
      }
      return alpha;
    }

    void main() {
      vec2 screen = vec2(
        gl_FragCoord.x,
        u_framebuffer_height - gl_FragCoord.y
      ) / u_device_scale;
      vec2 map_point = (screen - u_pan) / u_zoom;
      vec2 map_size = vec2(u_map_size);
      if (map_point.x < 0.0 || map_point.y < 0.0 ||
          map_point.x >= map_size.x || map_point.y >= map_size.y) {
        discard;
      }

      float physical_zoom = u_zoom * u_device_scale;
      float lod = max(0.0, log2(1.0 / max(physical_zoom, 0.0001)));
      float province_alpha = u_show_province
        ? layerAlpha(map_point, physical_zoom, lod, u_line_width, false)
        : 0.0;
      float state_alpha = u_show_state
        ? layerAlpha(map_point, physical_zoom, lod, u_state_line_width, true)
        : 0.0;
      vec4 prov = vec4(u_province_color * province_alpha, province_alpha);
      vec4 st = vec4(u_state_color * state_alpha, state_alpha);
      vec4 combined = st + prov * (1.0 - st.a);
      if (combined.a <= 0.001) discard;
      out_color = combined;
    }
  `;

  try {
    const maskProgram = createBorderProgram(gl, fullscreenVertex, maskFragment);
    const screenProgram = createBorderProgram(gl, fullscreenVertex, screenFragment);
    provinceBorderRenderer = {
      available: true,
      gl,
      maskProgram,
      screenProgram,
      maskUniforms: {
        provinces: gl.getUniformLocation(maskProgram, 'u_provinces'),
        stateLayer: gl.getUniformLocation(maskProgram, 'u_state_layer'),
        mapSize: gl.getUniformLocation(maskProgram, 'u_map_size'),
      },
      screenUniforms: {
        provinces: gl.getUniformLocation(screenProgram, 'u_provinces'),
        borderMask: gl.getUniformLocation(screenProgram, 'u_border_mask'),
        states: gl.getUniformLocation(screenProgram, 'u_states'),
        stateBorderMask: gl.getUniformLocation(screenProgram, 'u_state_border_mask'),
        mapSize: gl.getUniformLocation(screenProgram, 'u_map_size'),
        pan: gl.getUniformLocation(screenProgram, 'u_pan'),
        zoom: gl.getUniformLocation(screenProgram, 'u_zoom'),
        deviceScale: gl.getUniformLocation(screenProgram, 'u_device_scale'),
        framebufferHeight: gl.getUniformLocation(screenProgram, 'u_framebuffer_height'),
        lineWidth: gl.getUniformLocation(screenProgram, 'u_line_width'),
        stateLineWidth: gl.getUniformLocation(screenProgram, 'u_state_line_width'),
        showProvince: gl.getUniformLocation(screenProgram, 'u_show_province'),
        showState: gl.getUniformLocation(screenProgram, 'u_show_state'),
        provinceColor: gl.getUniformLocation(screenProgram, 'u_province_color'),
        stateColor: gl.getUniformLocation(screenProgram, 'u_state_color'),
      },
      provinceTexture: gl.createTexture(),
      maskTexture: gl.createTexture(),
      maskFramebuffer: gl.createFramebuffer(),
      stateTexture: gl.createTexture(),
      stateMaskTexture: gl.createTexture(),
      stateMaskFramebuffer: gl.createFramebuffer(),
      vertexArray: gl.createVertexArray(),
      width: 0,
      height: 0,
      textureReady: false,
      stateTextureReady: false,
      maskMipmapDirty: false,
      stateMaskMipmapDirty: false,
    };
  } catch (error) {
    console.error('province border WebGL initialization failed', error);
    provinceBorderRenderer = { available: false, error: String(error) };
  }
  return provinceBorderRenderer;
}

function ensureProvinceBorderTextures(renderer) {
  const { gl } = renderer;
  if (renderer.width === state.width && renderer.height === state.height) return;
  renderer.width = state.width;
  renderer.height = state.height;
  renderer.stateWidth = 0;
  renderer.stateHeight = 0;
  renderer.textureReady = false;
  renderer.stateTextureReady = false;

  gl.bindTexture(gl.TEXTURE_2D, renderer.provinceTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.RGBA8, state.width, state.height, 0,
    gl.RGBA, gl.UNSIGNED_BYTE, null,
  );

  gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.R8, state.width, state.height, 0,
    gl.RED, gl.UNSIGNED_BYTE, null,
  );

  gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.maskFramebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D, renderer.maskTexture, 0,
  );
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('프로빈스 경계 마스크 framebuffer를 만들 수 없습니다.');
  }

  // 스테이트 경계 텍스처는 토글 활성화 전까지 1x1 플레이스홀더로 유지 (~59MB GPU VRAM 절감)
  gl.bindTexture(gl.TEXTURE_2D, renderer.stateTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0,
    gl.RGBA, gl.UNSIGNED_BYTE, null,
  );

  gl.bindTexture(gl.TEXTURE_2D, renderer.stateMaskTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.R8, 1, 1, 0,
    gl.RED, gl.UNSIGNED_BYTE, null,
  );
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function ensureStateBorderTextures(renderer) {
  ensureProvinceBorderTextures(renderer);
  if (renderer.stateWidth === state.width && renderer.stateHeight === state.height) return;
  const { gl } = renderer;
  renderer.stateWidth = state.width;
  renderer.stateHeight = state.height;
  renderer.stateTextureReady = false;

  gl.bindTexture(gl.TEXTURE_2D, renderer.stateTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.RGBA8, state.width, state.height, 0,
    gl.RGBA, gl.UNSIGNED_BYTE, null,
  );

  gl.bindTexture(gl.TEXTURE_2D, renderer.stateMaskTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.R8, state.width, state.height, 0,
    gl.RED, gl.UNSIGNED_BYTE, null,
  );

  gl.bindFramebuffer(gl.FRAMEBUFFER, renderer.stateMaskFramebuffer);
  gl.framebufferTexture2D(
    gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D, renderer.stateMaskTexture, 0,
  );
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw new Error('스테이트 경계 마스크 framebuffer를 만들 수 없습니다.');
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

function normalizedProvinceBorderBounds(bounds) {
  if (!bounds) return null;
  const x0 = Math.max(0, bounds.minX - 1);
  const y0 = Math.max(0, bounds.minY - 1);
  const x1 = Math.min(state.width - 1, bounds.maxX + 1);
  const y1 = Math.min(state.height - 1, bounds.maxY + 1);
  const width = x1 - x0 + 1;
  const height = y1 - y0 + 1;
  if (width * height > state.width * state.height * 0.4) return null;
  return { x0, y0, width, height };
}

function uploadProvinceBorderPixels(renderer, bounds) {
  const { gl } = renderer;
  ensureProvinceBorderTextures(renderer);
  const area = normalizedProvinceBorderBounds(bounds);
  gl.bindTexture(gl.TEXTURE_2D, renderer.provinceTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  if (!renderer.textureReady || !area) {
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, state.width, state.height,
      gl.RGBA, gl.UNSIGNED_BYTE, state.pixelBuf,
    );
    renderer.textureReady = true;
    return null;
  }

  const pixels = new Uint8Array(area.width * area.height * 4);
  const sourceStride = state.width * 4;
  const targetStride = area.width * 4;
  for (let row = 0; row < area.height; row++) {
    const sourceStart = (area.y0 + row) * sourceStride + area.x0 * 4;
    pixels.set(
      state.pixelBuf.subarray(sourceStart, sourceStart + targetStride),
      row * targetStride,
    );
  }
  gl.texSubImage2D(
    gl.TEXTURE_2D, 0, area.x0, area.y0, area.width, area.height,
    gl.RGBA, gl.UNSIGNED_BYTE, pixels,
  );
  return area;
}

let stateBorderColor32Cache = null;
let stateBorderColor32MaxPid = -1;
function invalidateStateBorderColorCache() {
  stateBorderColor32Cache = null;
  stateBorderColor32MaxPid = -1;
}
function getStateBorderColors32(maxPid) {
  if (stateBorderColor32Cache && stateBorderColor32MaxPid >= maxPid) {
    return stateBorderColor32Cache;
  }
  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const pack32 = isLE
    ? (r, g, b) => ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
    : (r, g, b) => (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
  const colors = new Uint32Array(maxPid + 1);
  colors.fill(pack32(0, 0, 0));
  for (const [pid, areaId] of state.assignments) {
    if (pid <= 0 || pid > maxPid || areaId === undefined || areaId === null) continue;
    const area = state.stateById.get(areaId);
    const base = area ? area.color : [128, 128, 128];
    colors[pid] = pack32(base[0], base[1], base[2]);
  }
  stateBorderColor32Cache = colors;
  stateBorderColor32MaxPid = maxPid;
  return colors;
}

function uploadStateBorderPixels(renderer, bounds = null) {
  const { gl } = renderer;
  ensureStateBorderTextures(renderer);
  const area = renderer.stateTextureReady
    ? normalizedProvinceBorderBounds(bounds)
    : null;
  gl.bindTexture(gl.TEXTURE_2D, renderer.stateTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  if (area) {
    const { pids, maxPid } = ensurePixelProvinceIdBuffer();
    const color32ByPid = getStateBorderColors32(maxPid);
    const pixels = new Uint8Array(area.width * area.height * 4);
    const pixels32 = new Uint32Array(pixels.buffer);
    const mapWidth = state.width;
    let dstIdx = 0;
    for (let row = 0; row < area.height; row++) {
      let srcIdx = (area.y0 + row) * mapWidth + area.x0;
      for (let col = 0; col < area.width; col++) {
        pixels32[dstIdx++] = color32ByPid[pids[srcIdx++]];
      }
    }
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, area.x0, area.y0, area.width, area.height,
      gl.RGBA, gl.UNSIGNED_BYTE, pixels,
    );
    return area;
  }

  const canReuseStateImage = (
    !state.stateImageDirty &&
    state.stateImageData &&
    state.selectedStateId === null &&
    state.stateImageData.width === state.width &&
    state.stateImageData.height === state.height
  );
  const borderImg = canReuseStateImage
    ? state.stateImageData
    : buildAreaImageData(state.assignments, state.stateById, null);
  gl.texSubImage2D(
    gl.TEXTURE_2D, 0, 0, 0, state.width, state.height,
    gl.RGBA, gl.UNSIGNED_BYTE, borderImg.data,
  );
  state.stateBorderImageData = null;
  renderer.stateTextureReady = true;
  return null;
}

function rebuildProvinceBorderMask(
  renderer,
  area,
  sourceTexture = renderer.provinceTexture,
  maskTexture = renderer.maskTexture,
  maskFramebuffer = renderer.maskFramebuffer,
  stateLayer = false,
) {
  const { gl, maskUniforms } = renderer;
  gl.bindFramebuffer(gl.FRAMEBUFFER, maskFramebuffer);
  gl.viewport(0, 0, state.width, state.height);
  gl.disable(gl.BLEND);
  if (area) {
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(area.x0, area.y0, area.width, area.height);
  } else {
    gl.disable(gl.SCISSOR_TEST);
  }
  gl.useProgram(renderer.maskProgram);
  gl.bindVertexArray(renderer.vertexArray);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, sourceTexture);
  gl.uniform1i(maskUniforms.provinces, 0);
  gl.uniform1i(maskUniforms.stateLayer, stateLayer ? 1 : 0);
  gl.uniform2i(maskUniforms.mapSize, state.width, state.height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.disable(gl.SCISSOR_TEST);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);

  const physicalZoom = state.zoom * Math.max(1, window.devicePixelRatio || 1);
  if (physicalZoom < 1.25) {
    gl.bindTexture(gl.TEXTURE_2D, maskTexture);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (stateLayer) renderer.stateMaskMipmapDirty = false;
    else renderer.maskMipmapDirty = false;
  } else {
    if (stateLayer) renderer.stateMaskMipmapDirty = true;
    else renderer.maskMipmapDirty = true;
  }
}

function renderProvinceBorders(renderer) {
  const { gl, screenUniforms } = renderer;
  const deviceScale = Math.max(1, window.devicePixelRatio || 1);
  const physicalZoom = state.zoom * deviceScale;
  const showProvince = $('#layer-province-border-toggle')?.checked ? 1 : 0;
  const showState = $('#layer-state-border-toggle')?.checked ? 1 : 0;
  if (physicalZoom < 1.25) {
    if (showProvince && renderer.maskMipmapDirty) {
      gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      renderer.maskMipmapDirty = false;
    }
    if (showState && renderer.stateMaskMipmapDirty) {
      gl.bindTexture(gl.TEXTURE_2D, renderer.stateMaskTexture);
      gl.generateMipmap(gl.TEXTURE_2D);
      renderer.stateMaskMipmapDirty = false;
    }
  }
  const cssWidth = Math.max(1, provinceBorderCanvas.clientWidth);
  const cssHeight = Math.max(1, provinceBorderCanvas.clientHeight);
  const bufferWidth = Math.max(1, Math.round(cssWidth * deviceScale));
  const bufferHeight = Math.max(1, Math.round(cssHeight * deviceScale));
  if (provinceBorderCanvas.width !== bufferWidth ||
      provinceBorderCanvas.height !== bufferHeight) {
    provinceBorderCanvas.width = bufferWidth;
    provinceBorderCanvas.height = bufferHeight;
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.viewport(0, 0, bufferWidth, bufferHeight);
  gl.disable(gl.BLEND);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.useProgram(renderer.screenProgram);
  gl.bindVertexArray(renderer.vertexArray);

  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, renderer.provinceTexture);
  gl.uniform1i(screenUniforms.provinces, 0);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
  gl.uniform1i(screenUniforms.borderMask, 1);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, renderer.stateTexture);
  gl.uniform1i(screenUniforms.states, 2);
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, renderer.stateMaskTexture);
  gl.uniform1i(screenUniforms.stateBorderMask, 3);
  gl.uniform2i(screenUniforms.mapSize, state.width, state.height);
  gl.uniform2f(screenUniforms.pan, state.panX, state.panY);
  gl.uniform1f(screenUniforms.zoom, state.zoom);
  gl.uniform1f(screenUniforms.deviceScale, deviceScale);
  gl.uniform1f(screenUniforms.framebufferHeight, bufferHeight);
  const widthInput = $('#layer-province-border-width');
  const lineWidth = Math.max(0.1, Number(widthInput?.value) || 0.65);
  gl.uniform1f(screenUniforms.lineWidth, lineWidth);
  const stateWidthInput = $('#layer-state-border-width');
  const stateLineWidth = Math.max(0.1, Number(stateWidthInput?.value) || 2.5);
  gl.uniform1f(screenUniforms.stateLineWidth, stateLineWidth);
  gl.uniform1i(screenUniforms.showProvince, showProvince);
  gl.uniform1i(screenUniforms.showState, showState);
  const provColor = state.provinceBorderRgb || [255, 255, 255];
  gl.uniform3f(
    screenUniforms.provinceColor,
    provColor[0] / 255,
    provColor[1] / 255,
    provColor[2] / 255,
  );
  const stColor = state.stateBorderRgb || [255, 255, 255];
  gl.uniform3f(
    screenUniforms.stateColor,
    stColor[0] / 255,
    stColor[1] / 255,
    stColor[2] / 255,
  );
  gl.drawArrays(gl.TRIANGLES, 0, 3);
}

function initSelectionOverlayRenderer() {
  if (selectionOverlayRenderer) return selectionOverlayRenderer;
  const gl = selectionGpuCanvas?.getContext('webgl2', {
    alpha: true,
    antialias: true,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    preserveDrawingBuffer: false,
    powerPreference: 'high-performance',
  });
  if (!gl) {
    selectionOverlayRenderer = {
      available: false,
      error: 'WebGL2 selection overlay is unavailable.',
    };
    return selectionOverlayRenderer;
  }

  const fullscreenVertex = `#version 300 es
    precision highp float;
    void main() {
      vec2 position;
      if (gl_VertexID == 0) position = vec2(-1.0, -1.0);
      else if (gl_VertexID == 1) position = vec2(3.0, -1.0);
      else position = vec2(-1.0, 3.0);
      gl_Position = vec4(position, 0.0, 1.0);
    }
  `;
  const hatchFragment = `#version 300 es
    precision highp float;
    precision highp int;
    uniform sampler2D u_mask;
    uniform ivec2 u_map_size;
    uniform vec2 u_pan;
    uniform vec2 u_selection_offset;
    uniform float u_zoom;
    uniform float u_device_scale;
    uniform float u_framebuffer_height;
    out vec4 out_color;

    void main() {
      vec2 screen = vec2(
        gl_FragCoord.x,
        u_framebuffer_height - gl_FragCoord.y
      ) / u_device_scale;
      vec2 map_point = (screen - u_pan) / u_zoom - u_selection_offset;
      ivec2 cell = ivec2(floor(map_point));
      if (cell.x < 0 || cell.y < 0 ||
          cell.x >= u_map_size.x || cell.y >= u_map_size.y ||
          texelFetch(u_mask, cell, 0).r < 0.5) {
        discard;
      }

      float period = 10.0;
      float phase = mod(screen.x + screen.y, period);
      float distance_to_line = min(phase, period - phase);
      float alpha = 0.92 * (1.0 - smoothstep(0.75, 1.5, distance_to_line));
      if (alpha <= 0.001) discard;
      out_color = vec4(vec3(alpha), alpha);
    }
  `;
  const lineVertex = `#version 300 es
    precision highp float;
    layout(location = 0) in vec2 a_position;
    uniform vec2 u_viewport;
    void main() {
      vec2 clip = vec2(
        a_position.x / u_viewport.x * 2.0 - 1.0,
        1.0 - a_position.y / u_viewport.y * 2.0
      );
      gl_Position = vec4(clip, 0.0, 1.0);
    }
  `;
  const lineFragment = `#version 300 es
    precision highp float;
    uniform vec4 u_color;
    out vec4 out_color;
    void main() {
      out_color = vec4(u_color.rgb * u_color.a, u_color.a);
    }
  `;

  try {
    selectionOverlayRenderer = {
      available: true,
      gl,
      hatchProgram: createBorderProgram(gl, fullscreenVertex, hatchFragment),
      lineProgram: createBorderProgram(gl, lineVertex, lineFragment),
      maskTexture: gl.createTexture(),
      vertexArray: gl.createVertexArray(),
      lineVertexArray: gl.createVertexArray(),
      lineBuffer: gl.createBuffer(),
      width: 0,
      height: 0,
      maskReady: false,
    };
  } catch (error) {
    console.error('selection overlay WebGL initialization failed', error);
    selectionOverlayRenderer = { available: false, error: String(error) };
  }
  return selectionOverlayRenderer;
}

function ensureSelectionOverlayTexture(renderer) {
  if (renderer.width === state.width && renderer.height === state.height) return;
  const { gl } = renderer;
  if (state.width > gl.getParameter(gl.MAX_TEXTURE_SIZE) ||
      state.height > gl.getParameter(gl.MAX_TEXTURE_SIZE)) {
    throw new Error('Map exceeds the GPU selection texture limit.');
  }
  renderer.width = state.width;
  renderer.height = state.height;
  renderer.maskReady = false;
  renderer.maskBuffer = new Uint8Array(state.width * state.height);
  renderer.prevSelectedPixels = new Uint32Array(0);
  renderer.prevMaskBounds = null;
  selectionOverlayMaskDirty = true;
  gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(
    gl.TEXTURE_2D, 0, gl.R8, state.width, state.height, 0,
    gl.RED, gl.UNSIGNED_BYTE, null,
  );
}

function uploadSelectionOverlayMask(renderer) {
  ensureSelectionOverlayTexture(renderer);
  if (!selectionOverlayMaskDirty && renderer.maskReady) return;
  const total = state.width * state.height;
  if (!renderer.maskBuffer || renderer.maskBuffer.length !== total) {
    renderer.maskBuffer = new Uint8Array(total);
    renderer.prevSelectedPixels = new Uint32Array(0);
    renderer.prevMaskBounds = null;
    renderer.maskReady = false;
  }
  const mask = renderer.maskBuffer;
  const prevPixels = renderer.prevSelectedPixels;
  for (let i = 0; i < prevPixels.length; i++) {
    mask[prevPixels[i]] = 0;
  }
  const curPixels = state.provinceMoveSelectedPixels;
  for (let i = 0; i < curPixels.length; i++) {
    mask[curPixels[i]] = 255;
  }
  const { gl } = renderer;
  gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);

  const curBounds = curPixels.length > 0 ? state.provinceMoveBounds : null;
  let union = null;
  if (renderer.maskReady) {
    if (renderer.prevMaskBounds && curBounds) {
      union = {
        minX: Math.min(renderer.prevMaskBounds.minX, curBounds.minX),
        minY: Math.min(renderer.prevMaskBounds.minY, curBounds.minY),
        maxX: Math.max(renderer.prevMaskBounds.maxX, curBounds.maxX),
        maxY: Math.max(renderer.prevMaskBounds.maxY, curBounds.maxY),
      };
    } else {
      union = renderer.prevMaskBounds || curBounds;
    }
  }

  if (!renderer.maskReady) {
    gl.texSubImage2D(
      gl.TEXTURE_2D, 0, 0, 0, state.width, state.height,
      gl.RED, gl.UNSIGNED_BYTE, mask,
    );
    renderer.maskReady = true;
  } else if (union) {
    const x0 = Math.max(0, union.minX);
    const y0 = Math.max(0, union.minY);
    const x1 = Math.min(state.width - 1, union.maxX);
    const y1 = Math.min(state.height - 1, union.maxY);
    const uw = x1 - x0 + 1;
    const uh = y1 - y0 + 1;
    if (uw * uh > total * 0.4) {
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, 0, 0, state.width, state.height,
        gl.RED, gl.UNSIGNED_BYTE, mask,
      );
    } else if (uw > 0 && uh > 0) {
      const sub = new Uint8Array(uw * uh);
      const mapWidth = state.width;
      for (let row = 0; row < uh; row++) {
        const srcStart = (y0 + row) * mapWidth + x0;
        sub.set(mask.subarray(srcStart, srcStart + uw), row * uw);
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D, 0, x0, y0, uw, uh,
        gl.RED, gl.UNSIGNED_BYTE, sub,
      );
    }
  }

  renderer.prevSelectedPixels = curPixels;
  renderer.prevMaskBounds = curBounds
    ? { minX: curBounds.minX, minY: curBounds.minY, maxX: curBounds.maxX, maxY: curBounds.maxY }
    : null;
  selectionOverlayMaskDirty = false;
}

function selectionLineVertices(points, closed, width, deviceScale, offsetX, offsetY) {
  const vertices = [];
  const segmentCount = closed ? points.length : points.length - 1;
  for (let index = 0; index < segmentCount; index++) {
    const first = points[index];
    const second = points[(index + 1) % points.length];
    const ax = (state.panX + (first[0] + offsetX) * state.zoom) * deviceScale;
    const ay = (state.panY + (first[1] + offsetY) * state.zoom) * deviceScale;
    const bx = (state.panX + (second[0] + offsetX) * state.zoom) * deviceScale;
    const by = (state.panY + (second[1] + offsetY) * state.zoom) * deviceScale;
    const length = Math.hypot(bx - ax, by - ay);
    if (length < 0.001) continue;
    const nx = -(by - ay) / length * width * deviceScale * 0.5;
    const ny = (bx - ax) / length * width * deviceScale * 0.5;
    vertices.push(
      ax + nx, ay + ny, ax - nx, ay - ny, bx + nx, by + ny,
      bx + nx, by + ny, ax - nx, ay - ny, bx - nx, by - ny,
    );
  }
  return new Float32Array(vertices);
}

function drawSelectionLasso(renderer, bufferWidth, bufferHeight, deviceScale) {
  const points = state.supportLassoPoints;
  if (state.tool !== 'lasso' ||
      !['terrain', 'heightmap', 'rivers'].includes(state.mode) ||
      state.supportLassoMode !== state.mode || points.length < 2) return;
  const drag = state.supportLassoDrag;
  const offsetX = drag?.dx || 0;
  const offsetY = drag?.dy || 0;
  const closed = !state.supportLassoDrawing && points.length > 2;
  const { gl } = renderer;
  gl.useProgram(renderer.lineProgram);
  gl.bindVertexArray(renderer.lineVertexArray);
  gl.bindBuffer(gl.ARRAY_BUFFER, renderer.lineBuffer);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.uniform2f(
    gl.getUniformLocation(renderer.lineProgram, 'u_viewport'),
    bufferWidth,
    bufferHeight,
  );
  for (const [width, color] of [
    [3.5, [0, 0, 0, 0.82]],
    [1.5, [1, 1, 1, 1]],
  ]) {
    const vertices = selectionLineVertices(
      points, closed, width, deviceScale, offsetX, offsetY,
    );
    if (!vertices.length) continue;
    gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.DYNAMIC_DRAW);
    gl.uniform4f(
      gl.getUniformLocation(renderer.lineProgram, 'u_color'),
      color[0], color[1], color[2], color[3],
    );
    gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 2);
  }
}

function renderSelectionOverlay() {
  const hatchVisible = state.loaded && state.mode === 'move' &&
    state.provinceMoveSelectedPixels.length > 0;
  const lassoVisible = state.loaded && state.tool === 'lasso' &&
    ['terrain', 'heightmap', 'rivers'].includes(state.mode) &&
    state.supportLassoMode === state.mode && state.supportLassoPoints.length > 1;
  const visible = hatchVisible || lassoVisible;
  selectionGpuCanvas.style.display = visible ? 'block' : 'none';
  if (!visible) return;

  const renderer = initSelectionOverlayRenderer();
  if (!renderer.available) {
    selectionGpuCanvas.style.display = 'none';
    console.warn(`GPU selection overlay unavailable: ${renderer.error}`);
    return;
  }
  const { gl } = renderer;
  try {
  const deviceScale = Math.max(1, window.devicePixelRatio || 1);
  const cssWidth = Math.max(1, selectionGpuCanvas.clientWidth);
  const cssHeight = Math.max(1, selectionGpuCanvas.clientHeight);
  const bufferWidth = Math.max(1, Math.round(cssWidth * deviceScale));
  const bufferHeight = Math.max(1, Math.round(cssHeight * deviceScale));
  if (selectionGpuCanvas.width !== bufferWidth ||
      selectionGpuCanvas.height !== bufferHeight) {
    selectionGpuCanvas.width = bufferWidth;
    selectionGpuCanvas.height = bufferHeight;
  }

  gl.viewport(0, 0, bufferWidth, bufferHeight);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  if (hatchVisible) {
    uploadSelectionOverlayMask(renderer);
    gl.useProgram(renderer.hatchProgram);
    gl.bindVertexArray(renderer.vertexArray);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, renderer.maskTexture);
    gl.uniform1i(gl.getUniformLocation(renderer.hatchProgram, 'u_mask'), 0);
    gl.uniform2i(
      gl.getUniformLocation(renderer.hatchProgram, 'u_map_size'),
      state.width,
      state.height,
    );
    gl.uniform2f(
      gl.getUniformLocation(renderer.hatchProgram, 'u_pan'),
      state.panX,
      state.panY,
    );
    gl.uniform1f(
      gl.getUniformLocation(renderer.hatchProgram, 'u_zoom'),
      state.zoom,
    );
    gl.uniform1f(
      gl.getUniformLocation(renderer.hatchProgram, 'u_device_scale'),
      deviceScale,
    );
    gl.uniform1f(
      gl.getUniformLocation(renderer.hatchProgram, 'u_framebuffer_height'),
      bufferHeight,
    );
    const drag = state.provinceMoveDrag;
    gl.uniform2f(
      gl.getUniformLocation(renderer.hatchProgram, 'u_selection_offset'),
      drag?.dx || 0,
      drag?.dy || 0,
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  drawSelectionLasso(renderer, bufferWidth, bufferHeight, deviceScale);
  } catch (error) {
    console.error('selection overlay render failed', error);
    selectionGpuCanvas.style.display = 'none';
  }
}

function scheduleSelectionOverlayRender() {
  if (selectionOverlayFrame) return;
  selectionOverlayFrame = window.requestAnimationFrame(() => {
    selectionOverlayFrame = 0;
    renderSelectionOverlay();
  });
}

function markSelectionOverlayMaskDirty() {
  selectionOverlayMaskDirty = true;
  scheduleSelectionOverlayRender();
}

function computePointBounds(points) {
  if (!points || points.length === 0 || points.length > 500000) {
    return null;
  }
  let minX = state.width;
  let minY = state.height;
  let maxX = -1;
  let maxY = -1;
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    const x = point[0];
    const y = point[1];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return maxX >= 0 ? { minX, minY, maxX, maxY } : null;
}

function mergeBoundsInto(current, bounds) {
  if (!bounds) return null;
  if (!current) {
    return {
      minX: bounds.minX,
      minY: bounds.minY,
      maxX: bounds.maxX,
      maxY: bounds.maxY,
    };
  }
  if (bounds.minX < current.minX) current.minX = bounds.minX;
  if (bounds.minY < current.minY) current.minY = bounds.minY;
  if (bounds.maxX > current.maxX) current.maxX = bounds.maxX;
  if (bounds.maxY > current.maxY) current.maxY = bounds.maxY;
  return current;
}

function scheduleProvinceBorderRender() {
  impassableOverlay.schedule();
  provinceIdOverlay.schedule();
  countryOverlay.schedule();
  const provinceEnabled = $('#layer-province-border-toggle')?.checked;
  const stateEnabled = $('#layer-state-border-toggle')?.checked;
  if (!state.loaded || (!provinceEnabled && !stateEnabled) || provinceBorderFrame) return;
  provinceBorderFrame = window.requestAnimationFrame(() => {
    provinceBorderFrame = 0;
    refreshProvinceBorders();
  });
}

function markProvinceBordersDirty(points = null) {
  const bounds = computePointBounds(points);
  if (bounds) {
    impassableOverlay.patchBounds(bounds);
  } else {
    impassableOverlay.invalidate();
  }
  provinceSearch.clear();
  provinceIdOverlay.invalidate();
  countryOverlay.invalidate();
  const wasDirty = state.provinceBordersDirty;
  state.provinceBordersDirty = true;
  if (!bounds || (wasDirty && state.provinceBorderDirtyBounds === null)) {
    state.provinceBorderDirtyBounds = null;
  } else {
    state.provinceBorderDirtyBounds = mergeBoundsInto(
      state.provinceBorderDirtyBounds, bounds,
    );
  }
  state.stateBordersDirty = true;
  state.stateBorderImageData = null;
  if (!bounds) {
    state.stateBorderFullDirty = true;
    state.stateBorderDirtyBounds = null;
  } else if (!state.stateBorderFullDirty) {
    state.stateBorderDirtyBounds = mergeBoundsInto(
      state.stateBorderDirtyBounds, bounds,
    );
  }
  scheduleProvinceBorderRender();
}

function markStateBordersDirty() {
  invalidateStateBorderColorCache();
  impassableOverlay.invalidate();
  countryOverlay.invalidate();
  state.stateBordersDirty = true;
  state.stateBorderFullDirty = true;
  state.stateBorderDirtyBounds = null;
  state.stateBorderImageData = null;
  scheduleProvinceBorderRender();
}

function refreshProvinceBorders(force = false) {
  const toggle = $('#layer-province-border-toggle');
  const stateToggle = $('#layer-state-border-toggle');
  const provinceEnabled = Boolean(toggle?.checked && state.loaded);
  const stateEnabled = Boolean(stateToggle?.checked && state.loaded);
  const enabled = provinceEnabled || stateEnabled;
  provinceBorderCanvas.style.display = enabled ? 'block' : 'none';
  if (!enabled || !state.imageData) return;

  const renderer = initProvinceBorderRenderer();
  if (!renderer.available) {
    if (toggle) toggle.checked = false;
    if (stateToggle) stateToggle.checked = false;
    provinceBorderCanvas.style.display = 'none';
    setStatus(`GPU 경계 렌더러 사용 불가: ${renderer.error}`);
    return;
  }

  try {
    if (provinceEnabled && (state.provinceBordersDirty || !renderer.textureReady)) {
      const area = uploadProvinceBorderPixels(
        renderer,
        state.provinceBorderDirtyBounds,
      );
      rebuildProvinceBorderMask(renderer, area);
      state.provinceBordersDirty = false;
      state.provinceBorderDirtyBounds = null;
    }
    if (stateEnabled && (state.stateBordersDirty || !renderer.stateTextureReady)) {
      const stateBounds = state.stateBorderFullDirty
        ? null
        : state.stateBorderDirtyBounds;
      const stateArea = uploadStateBorderPixels(renderer, stateBounds);
      rebuildProvinceBorderMask(
        renderer,
        stateArea,
        renderer.stateTexture,
        renderer.stateMaskTexture,
        renderer.stateMaskFramebuffer,
        true,
      );
      state.stateBordersDirty = false;
      state.stateBorderFullDirty = false;
      state.stateBorderDirtyBounds = null;
    }
    if (force || renderer.textureReady || renderer.stateTextureReady) {
      renderProvinceBorders(renderer);
    }
  } catch (error) {
    console.error('province border render failed', error);
    if (toggle) toggle.checked = false;
    if (stateToggle) stateToggle.checked = false;
    provinceBorderCanvas.style.display = 'none';
    setStatus(`GPU 경계 렌더링 실패: ${error}`);
  }
}

function escapeHtmlText(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character]));
}

function getReferenceLayer(id) {
  return state.referenceLayers.find(layer => layer.id === id) || null;
}

function updateReferenceLayerElement(layer) {
  if (!layer || !layer.element) return;
  layer.element.style.left = `${layer.centerX - layer.width / 2}px`;
  layer.element.style.top = `${layer.centerY - layer.height / 2}px`;
  layer.element.style.width = `${layer.width}px`;
  layer.element.style.height = `${layer.height}px`;
  layer.element.style.transform = `rotate(${layer.rotation}deg)`;
  layer.image.style.opacity = String(layer.opacity);
  layer.element.style.zIndex = String(state.referenceLayers.indexOf(layer) + 1);
  layer.element.classList.toggle('hidden', !layer.visible);
  layer.element.classList.toggle(
    'selected',
    layer.id === state.selectedReferenceLayerId,
  );
}

function createReferenceLayerElement(layer) {
  const element = document.createElement('div');
  element.className = 'reference-layer-object';
  element.dataset.referenceId = String(layer.id);
  layer.image.draggable = false;
  element.appendChild(layer.image);

  const frame = document.createElement('div');
  frame.className = 'reference-selection-frame';
  element.appendChild(frame);

  const pivot = document.createElement('span');
  pivot.className = 'reference-transform-pivot';
  pivot.title = '변형 중심';
  element.appendChild(pivot);

  for (const handle of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'rotate']) {
    const point = document.createElement('button');
    point.type = 'button';
    point.className = 'reference-transform-handle';
    point.dataset.handle = handle;
    point.setAttribute('aria-label', handle === 'rotate' ? '회전' : `크기 조절 ${handle}`);
    element.appendChild(point);
  }

  layer.element = element;
  referenceLayerHost.appendChild(element);
  updateReferenceLayerElement(layer);
}

function selectReferenceLayer(id, refreshList = true) {
  state.selectedReferenceLayerId = getReferenceLayer(id) ? id : null;
  for (const layer of state.referenceLayers) updateReferenceLayerElement(layer);
  if (refreshList) {
    renderReferenceLayerList();
  } else {
    document.querySelectorAll('.reference-layer-item').forEach(item => {
      item.classList.toggle(
        'selected',
        parseInt(item.dataset.referenceId, 10) === state.selectedReferenceLayerId,
      );
    });
  }
}

function renderReferenceLayerList() {
  const list = $('#reference-layer-list');
  if (!list) return;
  if (!state.referenceLayers.length) {
    list.innerHTML = '<span class="reference-layer-empty">이미지를 놓으면 맵 위에 겹쳐집니다.</span>';
    return;
  }
  list.innerHTML = state.referenceLayers.map(layer => {
    const scale = Math.round((layer.width / layer.naturalWidth) * 100);
    const selected = layer.id === state.selectedReferenceLayerId ? ' selected' : '';
    return `
      <div class="reference-layer-item${selected}" data-reference-id="${layer.id}">
        <input class="reference-layer-visible" type="checkbox"
               ${layer.visible ? 'checked' : ''} title="표시/숨김" />
        <span class="reference-layer-name" title="${escapeHtmlText(layer.name)}">${escapeHtmlText(layer.name)}</span>
        <input class="reference-layer-scale" type="number" min="1" max="2000" step="5"
               value="${scale}" title="원본 기준 균일 크기 (%)" />
        <button class="reference-layer-remove" title="레이어 삭제">×</button>
        <label class="reference-layer-opacity">
          <span>불투명도</span>
          <input type="range" min="0" max="100" step="1"
                 value="${Math.round(layer.opacity * 100)}" />
          <span>${Math.round(layer.opacity * 100)}%</span>
        </label>
      </div>
    `;
  }).join('');
}

function clearReferenceLayers() {
  for (const layer of state.referenceLayers) layer.element?.remove();
  state.referenceLayers = [];
  state.nextReferenceLayerId = 1;
  state.selectedReferenceLayerId = null;
  state.referenceTransform = null;
  renderReferenceLayerList();
}

function deleteReferenceLayer(id) {
  const layer = getReferenceLayer(id);
  if (!layer) return;
  layer.element?.remove();
  state.referenceLayers = state.referenceLayers.filter(item => item.id !== id);
  if (state.selectedReferenceLayerId === id) {
    const next = state.referenceLayers[state.referenceLayers.length - 1];
    state.selectedReferenceLayerId = next ? next.id : null;
  }
  state.referenceTransform = null;
  for (const item of state.referenceLayers) updateReferenceLayerElement(item);
  renderReferenceLayerList();
  setStatus(`참조 이미지 레이어 삭제: ${layer.name}`);
}

async function addReferenceImage(file, dropX = state.width / 2, dropY = state.height / 2) {
  const looksLikeImage = file && (
    file.type.startsWith('image/') ||
    /\.(png|jpe?g|bmp|gif|webp)$/i.test(file.name)
  );
  if (!state.loaded || !looksLikeImage) return;
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = reject;
      image.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }

  const initialScale = Math.min(
    1,
    (state.width * 0.6) / image.naturalWidth,
    (state.height * 0.6) / image.naturalHeight,
  );
  const layer = {
    id: state.nextReferenceLayerId++,
    name: file.name,
    image,
    element: null,
    naturalWidth: image.naturalWidth,
    naturalHeight: image.naturalHeight,
    centerX: dropX,
    centerY: dropY,
    width: Math.max(1, image.naturalWidth * initialScale),
    height: Math.max(1, image.naturalHeight * initialScale),
    rotation: 0,
    opacity: 0.6,
    visible: true,
  };
  state.referenceLayers.push(layer);
  createReferenceLayerElement(layer);
  selectReferenceLayer(layer.id, false);
  applyTransform();
  renderReferenceLayerList();
  setMode('reference');
  setStatus(`참조 이미지 레이어 추가: ${file.name}`);
}

function beginReferenceTransform(event) {
  if (state.mode !== 'reference' || event.button !== 0) return;
  const element = event.target.closest('.reference-layer-object');
  if (!element) return;
  const layer = getReferenceLayer(parseInt(element.dataset.referenceId, 10));
  if (!layer || !layer.visible) return;

  selectReferenceLayer(layer.id);
  const handleElement = event.target.closest('.reference-transform-handle');
  const handle = handleElement?.dataset.handle || 'move';
  const [mapX, mapY] = screenToMapPoint(event.clientX, event.clientY);
  const centerAngle = Math.atan2(mapY - layer.centerY, mapX - layer.centerX);
  state.referenceTransform = {
    layerId: layer.id,
    handle,
    startMapX: mapX,
    startMapY: mapY,
    startCenterX: layer.centerX,
    startCenterY: layer.centerY,
    startWidth: layer.width,
    startHeight: layer.height,
    startRotation: layer.rotation,
    startCenterAngle: centerAngle,
  };
  event.preventDefault();
  event.stopPropagation();
}

function updateReferenceTransform(clientX, clientY) {
  const transform = state.referenceTransform;
  if (!transform) return;
  const layer = getReferenceLayer(transform.layerId);
  if (!layer) {
    state.referenceTransform = null;
    return;
  }
  const [mapX, mapY] = screenToMapPoint(clientX, clientY);
  const dx = mapX - transform.startMapX;
  const dy = mapY - transform.startMapY;

  if (transform.handle === 'move') {
    layer.centerX = transform.startCenterX + dx;
    layer.centerY = transform.startCenterY + dy;
  } else if (transform.handle === 'rotate') {
    const angle = Math.atan2(
      mapY - transform.startCenterY,
      mapX - transform.startCenterX,
    );
    layer.rotation = transform.startRotation +
      (angle - transform.startCenterAngle) * 180 / Math.PI;
  } else {
    const radians = transform.startRotation * Math.PI / 180;
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    const localDx = dx * cos + dy * sin;
    const localDy = -dx * sin + dy * cos;
    const handle = transform.handle;
    const minimumSize = Math.max(2, 6 / state.zoom);
    let width = transform.startWidth;
    let height = transform.startHeight;
    let centerShiftX = 0;
    let centerShiftY = 0;

    if (handle.includes('e')) {
      width = Math.max(minimumSize, transform.startWidth + localDx);
      centerShiftX = (width - transform.startWidth) / 2;
    } else if (handle.includes('w')) {
      width = Math.max(minimumSize, transform.startWidth - localDx);
      centerShiftX = -(width - transform.startWidth) / 2;
    }
    if (handle.includes('s')) {
      height = Math.max(minimumSize, transform.startHeight + localDy);
      centerShiftY = (height - transform.startHeight) / 2;
    } else if (handle.includes('n')) {
      height = Math.max(minimumSize, transform.startHeight - localDy);
      centerShiftY = -(height - transform.startHeight) / 2;
    }

    layer.width = width;
    layer.height = height;
    layer.centerX = transform.startCenterX +
      centerShiftX * cos - centerShiftY * sin;
    layer.centerY = transform.startCenterY +
      centerShiftX * sin + centerShiftY * cos;
  }

  updateReferenceLayerElement(layer);
}

// ---------- 도구 전환 ----------
function syncPaintToolButtons() {
  $('#btn-tool-brush').classList.toggle('active', state.tool === 'brush');
  $('#btn-tool-fill').classList.toggle('active', state.tool === 'fill');
  $('#btn-tool-lasso').classList.toggle('active', state.tool === 'lasso');
  const coastButton = $('#btn-height-coast-smooth');
  if (coastButton) coastButton.classList.toggle('active', state.tool === 'coast');
}

function setTool(name) {
  if (!['brush', 'fill', 'lasso', 'coast'].includes(name)) return;
  if (name === 'coast' && state.mode !== 'heightmap') return;
  if (name === 'lasso' && !['terrain', 'heightmap', 'rivers'].includes(state.mode)) return;
  if (name !== 'lasso') clearSupportLasso();
  state.tool = name;
  syncPaintToolButtons();
  canvas.style.cursor = name === 'fill'
    ? 'cell' : (name === 'coast' ? 'pointer' : (name === 'lasso' ? 'crosshair' : 'crosshair'));
  if (name !== 'brush') {
    const preview = $('#support-brush-preview');
    if (preview) preview.style.display = 'none';
  }
  const target = {
    terrain: '지형 ',
    heightmap: '높이맵 ',
    rivers: '강 ',
  }[state.mode] || '';
  if (name === 'coast') {
    setStatus('높이맵 도구: 수변 다듬기 · 바다 또는 호수 프로빈스를 클릭하세요.');
  } else if (name === 'lasso') {
    setStatus(`${target}도구: 올가미 (L) · 드래그로 선택한 뒤 내부를 드래그해 이동`);
  } else {
    setStatus(name === 'fill' ? `${target}도구: 페인트통 (G)` : `${target}도구: 브러시 (B)`);
  }
}

function setSupportEditorMenuOpen(open) {
  const trigger = $('#btn-support-editors');
  const menu = $('#support-editor-menu');
  if (!trigger || !menu) return;
  if (open) {
    menu.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - menu.offsetWidth - 8),
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${rect.bottom + 5}px`;
  } else {
    menu.hidden = true;
  }
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setProvinceToolMenuOpen(open) {
  const trigger = $('#btn-province-tools');
  const menu = $('#province-tool-menu');
  if (!trigger || !menu) return;
  if (open) {
    menu.hidden = false;
    const rect = trigger.getBoundingClientRect();
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - menu.offsetWidth - 8),
    );
    menu.style.left = `${left}px`;
    menu.style.top = `${rect.bottom + 5}px`;
  } else {
    menu.hidden = true;
  }
  trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function applyProvinceMoveCanvasTransform() {
  if (!provinceMoveCanvas) return;
  const drag = state.provinceMoveDrag;
  const dx = drag ? drag.dx : 0;
  const dy = drag ? drag.dy : 0;
  provinceMoveCanvas.style.transformOrigin = '0 0';
  provinceMoveCanvas.style.transform =
    `translate(${state.panX + dx * state.zoom}px, ${state.panY + dy * state.zoom}px) scale(${state.zoom})`;
  scheduleSelectionOverlayRender();
}

function updateProvinceMoveReadout() {
  const readout = $('#province-move-readout');
  if (!readout) return;
  const pixels = state.provinceMoveSelectedPixels.length;
  readout.textContent = `선택 ${state.provinceMoveSelectedIds.size}개 · ${pixels.toLocaleString()}픽셀`;
}

function selectedProvincePackedColors() {
  const colors = new Set();
  for (const provinceId of state.provinceMoveSelectedIds) {
    const rgb = state.provinceRgbById.get(provinceId);
    if (rgb) colors.add((rgb[0] << 16) | (rgb[1] << 8) | rgb[2]);
  }
  return colors;
}

function clearProvinceMoveCanvases() {
  provinceMoveCtx.clearRect(0, 0, provinceMoveCanvas.width, provinceMoveCanvas.height);
  provinceMoveHoleCtx.clearRect(
    0, 0, provinceMoveHoleCanvas.width, provinceMoveHoleCanvas.height,
  );
}

function renderProvinceMoveSelection() {
  clearProvinceMoveCanvases();
  state.provinceMoveDrag = null;
  applyProvinceMoveCanvasTransform();
  if (!state.loaded || state.provinceMoveSelectedIds.size === 0) {
    state.provinceMoveSelectedPixels = new Uint32Array(0);
    state.provinceMoveBounds = null;
    updateProvinceMoveReadout();
    markSelectionOverlayMaskDirty();
    return;
  }

  const { pids, maxPid } = ensurePixelProvinceIdBuffer();
  const boundsData = ensureProvincePixelBounds();
  const selectedFlags = new Uint8Array(maxPid + 1);
  const w = state.width;
  const h = state.height;
  let uMinX = w;
  let uMinY = h;
  let uMaxX = -1;
  let uMaxY = -1;

  for (const provinceId of state.provinceMoveSelectedIds) {
    if (provinceId > 0 && provinceId <= maxPid) {
      selectedFlags[provinceId] = 1;
      const bOff = provinceId * 4;
      const pMaxX = boundsData[bOff + 2];
      if (pMaxX >= 0) {
        if (boundsData[bOff] < uMinX) uMinX = boundsData[bOff];
        if (boundsData[bOff + 1] < uMinY) uMinY = boundsData[bOff + 1];
        if (pMaxX > uMaxX) uMaxX = pMaxX;
        if (boundsData[bOff + 3] > uMaxY) uMaxY = boundsData[bOff + 3];
      }
    }
  }

  if (uMaxX < 0) {
    state.provinceMoveSelectedPixels = new Uint32Array(0);
    state.provinceMoveBounds = null;
    updateProvinceMoveReadout();
    markSelectionOverlayMaskDirty();
    return;
  }

  const maxCap = (uMaxX - uMinX + 1) * (uMaxY - uMinY + 1);
  const scratch = new Uint32Array(maxCap);
  let count = 0;
  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = uMinY; y <= uMaxY; y++) {
    const rowBase = y * w;
    for (let x = uMinX; x <= uMaxX; x++) {
      const pixel = rowBase + x;
      if (!selectedFlags[pids[pixel]]) continue;
      scratch[count++] = pixel;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }

  if (!count) {
    state.provinceMoveSelectedPixels = new Uint32Array(0);
    state.provinceMoveBounds = null;
    updateProvinceMoveReadout();
    markSelectionOverlayMaskDirty();
    return;
  }

  state.provinceMoveSelectedPixels = count === maxCap
    ? scratch
    : scratch.slice(0, count);
  state.provinceMoveBounds = { minX, minY, maxX, maxY };
  updateProvinceMoveReadout();
  markSelectionOverlayMaskDirty();
}

function renderProvinceMoveDragPreview() {
  const bounds = state.provinceMoveBounds;
  const selected = state.provinceMoveSelectedPixels;
  if (!bounds || !selected.length) return;
  ensureCanvasSize(provinceMoveCanvas);
  ensureCanvasSize(provinceMoveHoleCanvas);
  clearProvinceMoveCanvases();
  const w = state.width;
  const minX = bounds.minX;
  const minY = bounds.minY;
  const cropWidth = bounds.maxX - minX + 1;
  const cropHeight = bounds.maxY - minY + 1;
  const moved = provinceMoveCtx.createImageData(cropWidth, cropHeight);
  const holes = provinceMoveHoleCtx.createImageData(cropWidth, cropHeight);
  const movedData = moved.data;
  const holesData = holes.data;
  const src = state.pixelBuf;
  for (let i = 0; i < selected.length; i++) {
    const pixel = selected[i];
    const y = (pixel / w) | 0;
    const x = pixel - y * w;
    const sourceOffset = pixel * 4;
    const cropOffset = ((y - minY) * cropWidth + x - minX) * 4;
    movedData[cropOffset] = src[sourceOffset];
    movedData[cropOffset + 1] = src[sourceOffset + 1];
    movedData[cropOffset + 2] = src[sourceOffset + 2];
    movedData[cropOffset + 3] = 255;
    holesData[cropOffset + 3] = 255;
  }
  provinceMoveCtx.putImageData(moved, minX, minY);
  provinceMoveHoleCtx.putImageData(holes, minX, minY);
  applyProvinceMoveCanvasTransform();
  scheduleSelectionOverlayRender();
}

function clearProvinceMoveSelection() {
  state.provinceMoveSelectedIds.clear();
  renderProvinceMoveSelection();
  setStatus('프로빈스 이동: 선택을 모두 해제했습니다.');
}

function supportLassoModeLabel(mode) {
  return { terrain: '지형', heightmap: '높이맵', rivers: '강' }[mode] || '지원 맵';
}

function applySupportLassoCanvasTransform() {
  if (!supportLassoCanvas) return;
  const drag = state.supportLassoDrag;
  const dx = drag ? drag.dx : 0;
  const dy = drag ? drag.dy : 0;
  supportLassoCanvas.style.transformOrigin = '0 0';
  supportLassoCanvas.style.transform =
    `translate(${state.panX + dx * state.zoom}px, ${state.panY + dy * state.zoom}px) scale(${state.zoom})`;
  supportLassoCanvas.style.opacity = (
    state.tool === 'lasso' &&
    ['terrain', 'heightmap', 'rivers'].includes(state.mode) &&
    state.supportLassoMode === state.mode
  ) ? '1' : '0';
  scheduleSelectionOverlayRender();
}

function clearSupportLasso(announce = false) {
  state.supportLassoMode = null;
  state.supportLassoPoints = [];
  state.supportLassoSelectedPixels = new Uint32Array(0);
  state.supportLassoBounds = null;
  state.supportLassoDrawing = false;
  state.supportLassoDrag = null;
  releaseCanvasSurface(supportLassoCanvas);
  applySupportLassoCanvasTransform();
  scheduleSelectionOverlayRender();
  if (announce) setStatus('올가미 선택 해제');
}

function renderSupportLassoOverlay() {
  const points = state.supportLassoPoints;
  if (!points.length || state.supportLassoMode !== state.mode) {
    releaseCanvasSurface(supportLassoCanvas);
    applySupportLassoCanvasTransform();
    return;
  }

  const bounds = state.supportLassoBounds;
  const selectedPixels = state.supportLassoSelectedPixels;
  if (state.supportLassoDrag && bounds && selectedPixels.length) {
    ensureCanvasSize(supportLassoCanvas);
    supportLassoCtx.clearRect(0, 0, supportLassoCanvas.width, supportLassoCanvas.height);
    const cropWidth = bounds.maxX - bounds.minX + 1;
    const cropHeight = bounds.maxY - bounds.minY + 1;
    const preview = supportLassoCtx.createImageData(cropWidth, cropHeight);
    if (state.supportLassoMode === 'heightmap') ensureHeightmapLayerSurface();
    else if (state.supportLassoMode === 'rivers') ensureRiversFullImageData();
    const source = state.supportLassoMode === 'terrain'
      ? state.terrainPixelBuf
      : (state.supportLassoMode === 'heightmap'
        ? state.heightmapPixelBuf
        : state.riversFullPixelBuf);
    if (!source) {
      applySupportLassoCanvasTransform();
      return;
    }
    for (const pixel of selectedPixels) {
      const x = pixel % state.width;
      const y = Math.floor(pixel / state.width);
      const sourceOffset = pixel * 4;
      const cropOffset = ((y - bounds.minY) * cropWidth + x - bounds.minX) * 4;
      preview.data[cropOffset] = source[sourceOffset];
      preview.data[cropOffset + 1] = source[sourceOffset + 1];
      preview.data[cropOffset + 2] = source[sourceOffset + 2];
      preview.data[cropOffset + 3] = 255;
    }
    supportLassoCtx.putImageData(preview, bounds.minX, bounds.minY);
  } else {
    releaseCanvasSurface(supportLassoCanvas);
  }

  applySupportLassoCanvasTransform();
  scheduleSelectionOverlayRender();
}

function beginSupportLassoDrawing(x, y) {
  clearSupportLasso();
  const pointX = Math.max(0.5, Math.min(state.width - 0.5, x + 0.5));
  const pointY = Math.max(0.5, Math.min(state.height - 0.5, y + 0.5));
  state.supportLassoMode = state.mode;
  state.supportLassoPoints = [[pointX, pointY]];
  state.supportLassoDrawing = true;
  renderSupportLassoOverlay();
  canvas.style.cursor = 'crosshair';
}

function appendSupportLassoPoint(x, y) {
  if (!state.supportLassoDrawing) return;
  const pointX = Math.max(0.5, Math.min(state.width - 0.5, x + 0.5));
  const pointY = Math.max(0.5, Math.min(state.height - 0.5, y + 0.5));
  const previous = state.supportLassoPoints[state.supportLassoPoints.length - 1];
  if (previous && Math.hypot(pointX - previous[0], pointY - previous[1]) < 1) return;
  state.supportLassoPoints.push([pointX, pointY]);
  renderSupportLassoOverlay();
}

function rasterizeSupportLasso(points) {
  if (points.length < 3) return { pixels: new Uint32Array(0), bounds: null };
  let polygonMinY = state.height;
  let polygonMaxY = 0;
  for (const point of points) {
    polygonMinY = Math.min(polygonMinY, point[1]);
    polygonMaxY = Math.max(polygonMaxY, point[1]);
  }
  const minY = Math.max(0, Math.floor(polygonMinY));
  const maxY = Math.min(state.height - 1, Math.ceil(polygonMaxY));
  const pixels = [];
  let minX = state.width;
  let selectedMinY = state.height;
  let maxX = -1;
  let selectedMaxY = -1;
  for (let y = minY; y <= maxY; y++) {
    const scanY = y + 0.5;
    const intersections = [];
    for (let index = 0, previousIndex = points.length - 1;
         index < points.length; previousIndex = index++) {
      const first = points[previousIndex];
      const second = points[index];
      if ((first[1] > scanY) === (second[1] > scanY)) continue;
      intersections.push(
        first[0] + (scanY - first[1]) *
        (second[0] - first[0]) / (second[1] - first[1]),
      );
    }
    intersections.sort((first, second) => first - second);
    for (let index = 0; index + 1 < intersections.length; index += 2) {
      const startX = Math.max(0, Math.ceil(intersections[index] - 0.5));
      const endX = Math.min(
        state.width - 1, Math.floor(intersections[index + 1] - 0.5),
      );
      for (let x = startX; x <= endX; x++) pixels.push(y * state.width + x);
      if (startX <= endX) {
        minX = Math.min(minX, startX);
        maxX = Math.max(maxX, endX);
        selectedMinY = Math.min(selectedMinY, y);
        selectedMaxY = Math.max(selectedMaxY, y);
      }
    }
  }
  return {
    pixels: Uint32Array.from(pixels),
    bounds: pixels.length
      ? { minX, minY: selectedMinY, maxX, maxY: selectedMaxY }
      : null,
  };
}

function finishSupportLassoDrawing() {
  if (!state.supportLassoDrawing) return;
  state.supportLassoDrawing = false;
  const selection = rasterizeSupportLasso(state.supportLassoPoints);
  state.supportLassoSelectedPixels = selection.pixels;
  state.supportLassoBounds = selection.bounds;
  if (!selection.pixels.length) {
    clearSupportLasso();
    setStatus('올가미 선택 영역이 너무 작습니다.');
    return;
  }
  renderSupportLassoOverlay();
  canvas.style.cursor = 'grab';
  setStatus(
    `${supportLassoModeLabel(state.mode)} 올가미: ` +
    `${selection.pixels.length.toLocaleString()}픽셀 선택 · 내부를 드래그해 이동`,
  );
}

function supportLassoContainsPixel(x, y) {
  const target = y * state.width + x;
  const pixels = state.supportLassoSelectedPixels;
  let low = 0;
  let high = pixels.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const value = pixels[middle];
    if (value === target) return true;
    if (value < target) low = middle + 1;
    else high = middle - 1;
  }
  return false;
}

function beginSupportLassoDrag(x, y) {
  if (!state.supportLassoBounds || !supportLassoContainsPixel(x, y)) return false;
  state.supportLassoDrag = { startX: x, startY: y, dx: 0, dy: 0 };
  canvas.style.cursor = 'grabbing';
  renderSupportLassoOverlay();
  return true;
}

function updateSupportLassoDrag(x, y) {
  const drag = state.supportLassoDrag;
  const bounds = state.supportLassoBounds;
  if (!drag || !bounds) return;
  drag.dx = Math.max(
    -bounds.minX,
    Math.min(state.width - 1 - bounds.maxX, x - drag.startX),
  );
  drag.dy = Math.max(
    -bounds.minY,
    Math.min(state.height - 1 - bounds.maxY, y - drag.startY),
  );
  applySupportLassoCanvasTransform();
  scheduleSelectionOverlayRender();
  setStatus(
    `${supportLassoModeLabel(state.supportLassoMode)} 올가미 이동 ` +
    `(${drag.dx}, ${drag.dy})`,
  );
}

async function finishSupportLassoDrag() {
  const drag = state.supportLassoDrag;
  const mode = state.supportLassoMode;
  const bounds = state.supportLassoBounds;
  state.supportLassoDrag = null;
  applySupportLassoCanvasTransform();
  if (!drag || !bounds || (!drag.dx && !drag.dy)) {
    renderSupportLassoOverlay();
    canvas.style.cursor = 'grab';
    return;
  }

  const sourcePixels = state.supportLassoSelectedPixels;
  state.historyBusy = true;
  updateUndoButtons();
  let result;
  try {
    if (mode === 'terrain') {
      result = await window.pywebview.api.move_terrain_selection(
        Array.from(sourcePixels), drag.dx, drag.dy,
      );
    } else if (mode === 'heightmap') {
      result = await window.pywebview.api.move_heightmap_selection(
        Array.from(sourcePixels), drag.dx, drag.dy,
      );
    } else {
      result = await window.pywebview.api.move_rivers_selection(
        Array.from(sourcePixels), drag.dx, drag.dy,
      );
    }
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  if (!result || !result.ok) {
    state.historyBusy = false;
    updateUndoButtons();
    renderSupportLassoOverlay();
    canvas.style.cursor = 'grab';
    setStatus(`올가미 이동 실패: ${result?.error || 'unknown'}`);
    return;
  }

  const changedPixels = result.changedPixels || [];
  const oldChanges = changedPixels.map(
    ([x, y, oldValue]) => [x, y, oldValue],
  );
  for (const [x, y, , newValue] of changedPixels) {
    if (mode === 'terrain') setTerrainPixelRaw(x, y, newValue);
    else if (mode === 'heightmap') setHeightmapPixelRaw(x, y, newValue);
    else setRiverPixelRaw(x, y, newValue);
  }
  if (mode === 'terrain') flushTerrainCanvasDirty();
  else if (mode === 'heightmap') flushHeightmapCanvasDirty();
  else flushRiversCanvasDirty();
  if (oldChanges.length) {
    state.undoStack.push({ kind: mode, changes: oldChanges });
    state.redoStack = [];
  }
  state.supportLassoSelectedPixels = Uint32Array.from(result.selectedPixels || []);
  state.supportLassoPoints = state.supportLassoPoints.map(
    point => [point[0] + drag.dx, point[1] + drag.dy],
  );
  state.supportLassoBounds = {
    minX: bounds.minX + drag.dx,
    minY: bounds.minY + drag.dy,
    maxX: bounds.maxX + drag.dx,
    maxY: bounds.maxY + drag.dy,
  };
  if (mode === 'heightmap') markWorldNormalStale();
  state.historyBusy = false;
  updateUndoButtons();
  renderSupportLassoOverlay();
  canvas.style.cursor = 'grab';
  setStatus(
    `${supportLassoModeLabel(mode)} 올가미 이동 완료 · ` +
    `(${drag.dx}, ${drag.dy}) · ${changedPixels.length.toLocaleString()}픽셀 변경`,
  );
}

// ---------- 탭/모드 전환 ----------
function setMode(name) {
  if (!['province', 'move', 'state', 'region', 'split', 'adjacency', 'terrain', 'heightmap', 'rivers', 'supply', 'reference', 'buildings'].includes(name)) return;
  if (buildingEditor.busy) return;
  if (name === 'buildings' && !state.loaded) { setStatus('먼저 맵을 불러오세요.'); return; }
  if (name === 'terrain' && !state.terrainEditable) {
    setStatus('8비트 인덱스 terrain.bmp를 로드해야 지형 편집을 사용할 수 있습니다.');
    return;
  }
  if (name === 'heightmap' && !state.heightmapEditable) {
    setStatus('같은 크기의 8비트 그레이스케일 heightmap.bmp가 필요합니다.');
    return;
  }
  if (name === 'rivers' && !state.riversEditable) {
    setStatus('같은 크기의 8비트 인덱스 rivers.bmp가 필요합니다.');
    return;
  }
  if (name === 'supply' && !state.supplyEditable) {
    setStatus('supply_nodes.txt와 railways.txt가 모두 필요합니다.');
    return;
  }
  if (name !== state.mode) clearSupportLasso();
  if (name !== 'heightmap' && state.tool === 'coast') state.tool = 'brush';
  if (!['terrain', 'heightmap', 'rivers'].includes(name) && state.tool === 'lasso') {
    state.tool = 'brush';
  }
  state.mode = name;
  victoryPointOverlay.schedule();
  $('#tab-buildings').classList.toggle('active', name === 'buildings');
  buildingEditor.setActive(name === 'buildings');
  syncPaintToolButtons();
  $('#tab-province').classList.toggle('active', name === 'province');
  $('#tab-state').classList.toggle('active', name === 'state');
  $('#tab-region').classList.toggle('active', name === 'region');
  $('#tab-split').classList.toggle('active', name === 'split');
  $('#tab-province-move').classList.toggle('active', name === 'move');
  $('#btn-province-tools').classList.toggle('active', ['split', 'move'].includes(name));
  $('#tab-terrain').classList.toggle('active', name === 'terrain');
  $('#tab-heightmap').classList.toggle('active', name === 'heightmap');
  $('#tab-rivers').classList.toggle('active', name === 'rivers');
  $('#tab-supply').classList.toggle('active', name === 'supply');
  $('#tab-reference').classList.toggle('active', name === 'reference');
  $('#btn-support-editors').classList.toggle(
    'active', ['adjacency', 'terrain', 'heightmap', 'rivers', 'supply'].includes(name),
  );
  setSupportEditorMenuOpen(false);
  setProvinceToolMenuOpen(false);
  const tabAdj = $('#tab-adjacency');
  if (tabAdj) tabAdj.classList.toggle('active', name === 'adjacency');

  // 모드별 UI 가시성 (hidden 속성으로 통일)
  document.querySelectorAll('.paint-only').forEach(el => {
    el.hidden = !['province', 'terrain', 'heightmap', 'rivers'].includes(name);
  });
  document.querySelectorAll('.province-only').forEach(el => {
    el.hidden = (name !== 'province');
  });
  document.querySelectorAll('.terrain-only').forEach(el => {
    el.hidden = (name !== 'terrain');
  });
  document.querySelectorAll('.heightmap-only').forEach(el => {
    el.hidden = (name !== 'heightmap');
  });
  document.querySelectorAll('.support-lasso-only').forEach(el => {
    el.hidden = !['terrain', 'heightmap', 'rivers'].includes(name);
  });
  document.querySelectorAll('.rivers-only').forEach(el => {
    el.hidden = (name !== 'rivers');
  });
  document.querySelectorAll('.supply-only').forEach(el => {
    el.hidden = (name !== 'supply');
  });
  $('#btn-tool-fill').hidden = false;
  document.querySelectorAll('.reference-only').forEach(el => {
    el.hidden = (name !== 'reference');
  });
  document.querySelectorAll('.state-only').forEach(el => {
    el.hidden = (name !== 'state');
  });
  document.querySelectorAll('.region-only').forEach(el => {
    el.hidden = (name !== 'region');
  });
  document.querySelectorAll('.split-only').forEach(el => {
    el.hidden = (name !== 'split');
  });

  // 인접 모드: 하단 입력바 + 목록 패널 노출/숨김
  const adjBar = document.getElementById('adjacency-bar');
  const adjListPanel = document.getElementById('adjacency-list-panel');
  const terrainPaletteBar = document.getElementById('terrain-palette-bar');
  const supplyEditorBar = document.getElementById('supply-editor-bar');
  const provinceMoveBar = document.getElementById('province-move-bar');
  const stateEditorBar = document.getElementById('state-editor-bar');
  if (adjBar) {
    adjBar.classList.toggle('hidden', name !== 'adjacency');
    adjBar.setAttribute('aria-hidden', name !== 'adjacency' ? 'true' : 'false');
  }
  if (adjListPanel) {
    adjListPanel.classList.toggle('hidden', name !== 'adjacency');
  }
  if (terrainPaletteBar) {
    terrainPaletteBar.classList.toggle('hidden', name !== 'terrain');
    terrainPaletteBar.setAttribute('aria-hidden', name !== 'terrain' ? 'true' : 'false');
  }
  if (supplyEditorBar) {
    supplyEditorBar.classList.toggle('hidden', name !== 'supply');
    supplyEditorBar.setAttribute('aria-hidden', name !== 'supply' ? 'true' : 'false');
  }
  if (provinceMoveBar) {
    provinceMoveBar.classList.toggle('hidden', name !== 'move');
    provinceMoveBar.setAttribute('aria-hidden', name !== 'move' ? 'true' : 'false');
  }
  if (stateEditorBar) {
    stateEditorBar.classList.toggle('hidden', name !== 'state');
    stateEditorBar.setAttribute('aria-hidden', name !== 'state' ? 'true' : 'false');
  }
  invalidateCanvasAreaRect();
  // 인접 모드 진입 시 영구 선/목록 자동 로드
  if (name === 'adjacency' && window.AdjMode && typeof window.AdjMode.enter === 'function') {
    window.AdjMode.enter();
  }
  // 인접 모드 이탈 시 임시 마커/선 + 오버레이 정리
  if (name !== 'adjacency' && window.AdjMode && typeof window.AdjMode.cancel === 'function') {
    window.AdjMode.cancel();
  }

  if (state.loaded) {
    if (name === 'state') {
      ensureStateImageData();
      ctx.putImageData(state.stateImageData, 0, 0);
      state.mapCanvasBase.kind = 'state';
      canvas.style.cursor = 'pointer';
      updateSelectedStateLabel();
      loadSelectedStateProperties();
    } else if (name === 'region') {
      ensureRegionImageData();
      ctx.putImageData(state.regionImageData, 0, 0);
      state.mapCanvasBase.kind = 'region';
      canvas.style.cursor = 'pointer';
      updateSelectedRegionLabel();
    } else if (name === 'move') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = 'pointer';
      renderProvinceMoveSelection();
    } else if (name === 'split') {
      // 분할 모드는 프로빈스 BMP를 그대로 보여줌 (편집은 브러시 안 함)
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = 'crosshair';
    } else if (name === 'adjacency') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = 'crosshair';
    } else if (name === 'terrain') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = state.tool === 'fill'
        ? 'cell' : (state.tool === 'lasso' ? 'crosshair' : 'crosshair');
      updateTerrainPaletteLabel();
    } else if (name === 'heightmap') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = state.tool === 'fill'
        ? 'cell' : (state.tool === 'coast' ? 'pointer' : 'crosshair');
      updateHeightmapBrushReadout();
    } else if (name === 'rivers') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = state.tool === 'fill' ? 'cell' : 'crosshair';
    } else if (name === 'supply') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = 'pointer';
      enterSupplyMode();
    } else if (name === 'reference') {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = 'default';
    } else {
      ensureProvinceBaseOnCanvas();
      canvas.style.cursor = state.tool === 'fill' ? 'cell' : 'crosshair';
    }
  }
  state.referenceTransform = null;
  $('#canvas-area').classList.toggle('reference-transform-mode', name === 'reference');
  for (const layer of state.referenceLayers) updateReferenceLayerElement(layer);
  refreshTerrainLayerVisibility();
  refreshSupportEditorLayers();
  applySupportLassoCanvasTransform();
  const moveVisible = name === 'move';
  provinceMoveCanvas.style.opacity = moveVisible ? '1' : '0';
  provinceMoveHoleCanvas.style.opacity = moveVisible ? '1' : '0';
  if (!moveVisible) {
    state.provinceMoveDrag = null;
    releaseCanvasSurface(provinceMoveCanvas);
    releaseCanvasSurface(provinceMoveHoleCanvas);
    applyProvinceMoveCanvasTransform();
  }
  if (name !== 'region' && state.regionImageData) {
    state.regionImageData = null;
    state.regionImageDirty = true;
  }
  if (name !== 'heightmap' && name !== 'rivers') {
    releaseStrokeOrigBuffer();
  }
  scheduleSelectionOverlayRender();
  const hideProtect = ['move', 'terrain', 'rivers', 'supply'].includes(name);
  protectCanvas.style.display = hideProtect ? 'none' : 'block';
  const labels = {
    province: '프로빈스 편집',
    move: '프로빈스 이동',
    state: '스테이트 할당',
    region: '전략구역 할당',
    split: '자동 분할',
    adjacency: '인접 연결',
    terrain: '지형 편집',
    heightmap: '높이맵 편집',
    rivers: '강 편집',
    supply: '보급허브와 철도 편집',
    reference: '이미지 레이어 선택·자유 변형',
    buildings: '건물 배치 편집',
  };
  setStatus(`모드: ${labels[name]}`);
}

// ---------- X-crossing 마커 ----------
// 머티리얼 핀 SVG 마커 (줌과 무관한 화면 픽셀 크기)
// 핀 사이즈 32×42 (헤드 직경 22, 끝점이 마커 위치)
const PIN_VIEWBOX_W = 32;
const PIN_VIEWBOX_H = 42;
// SVG path: 위가 둥근 핀, 끝이 뾰족하게 (0, 42)에서 만남
// (16, 42)가 핀의 끝점 (마커 위치)
const PIN_BODY_PATH =
  'M16 0 C 7 0, 0 7, 0 16 C 0 23, 7 30, 16 42 C 25 30, 32 23, 32 16 C 32 7, 25 0, 16 0 Z';

const PIN_GLYPHS = {
  // X-crossing: 큰 X 모양
  xcross: '<path class="pin-glyph" d="M11 11 L21 21 M21 11 L11 21" stroke="#fff" stroke-width="2.4" stroke-linecap="round" fill="none"/>',
  // One-pixel: 느낌표
  onepx: '<path class="pin-glyph" d="M16 8 L16 18 M16 22 L16 23.6" stroke="#fff" stroke-width="2.6" stroke-linecap="round" fill="none"/>',
  // Exclave: 분리된 두 점 (월경지 아이콘)
  exclave: '<path class="pin-glyph" d="M11 13 a3 3 0 1 1 0 0.01 Z M21 19 a3 3 0 1 1 0 0.01 Z" fill="#fff"/>',
};

function _pinSvg(kind) {
  const glyph = PIN_GLYPHS[kind] || '';
  return `<g class="marker-pin kind-${kind}">
    <path class="pin-body" d="${PIN_BODY_PATH}"/>
    ${glyph}
  </g>`;
}

const markerSvg = $('#marker-svg');
let markerDataRevision = 0;
let markerRenderedRev = -1;
let markerAnchorZoom = -1;
let markerAnchorPanX = 0;
let markerAnchorPanY = 0;
let markerPanGroupEl = null;
let markerRenderedEmpty = false;

function renderMarkers() {
  // 모든 마커를 SVG로 다시 그림. 화면 좌표 = (이미지 좌표 × zoom + pan).
  if (!markerSvg) return;

  const hasMarkers = Boolean(
    (state.xcrossings && state.xcrossings.length > 0) ||
    (state.onePxCoords && state.onePxCoords.length > 0) ||
    (state.exclaveGroups && state.exclaveGroups.length > 0)
  );

  if (!hasMarkers) {
    if (!markerRenderedEmpty) {
      markerSvg.innerHTML = '';
      markerPanGroupEl = null;
      markerRenderedEmpty = true;
      markerRenderedRev = markerDataRevision;
    }
    if (state.mode === 'adjacency' && window.AdjMode && typeof window.AdjMode.render === 'function') {
      window.AdjMode.render();
    }
    return;
  }

  const z = state.zoom;
  const px0 = state.panX;
  const py0 = state.panY;

  // 순수 팬(Pan) 중 앵커 여백(260px) 이내면 SVG DOM 재구축 없이 그룹 translate만 갱신
  if (!markerRenderedEmpty &&
      markerPanGroupEl &&
      markerRenderedRev === markerDataRevision &&
      markerAnchorZoom === z &&
      Math.abs(px0 - markerAnchorPanX) <= 260 &&
      Math.abs(py0 - markerAnchorPanY) <= 260) {
    const dx = px0 - markerAnchorPanX;
    const dy = py0 - markerAnchorPanY;
    markerPanGroupEl.setAttribute('transform', `translate(${dx.toFixed(1)}, ${dy.toFixed(1)})`);
    if (state.mode === 'adjacency' && window.AdjMode && typeof window.AdjMode.render === 'function') {
      window.AdjMode.render();
    }
    return;
  }

  // 핀 끝점이 마커 위치에 오도록 translate 보정
  const PIN_W = 28;
  const PIN_H = 38;
  const offsetX = -PIN_W / 2;
  const offsetY = -PIN_H;
  const areaRect = getCanvasAreaRect();
  const viewW = areaRect.width || 1440;
  const viewH = areaRect.height || 1000;
  const cullMargin = 320;

  const parts = [];

  function pushPin(imgX, imgY, kind) {
    const sx = imgX * z + px0;
    const sy = imgY * z + py0;
    if (sx < -cullMargin || sy < -cullMargin || sx > viewW + cullMargin || sy > viewH + cullMargin) return;
    parts.push(
      `<svg x="${(sx + offsetX).toFixed(1)}" y="${(sy + offsetY).toFixed(1)}" ` +
      `width="${PIN_W}" height="${PIN_H}" viewBox="0 0 ${PIN_VIEWBOX_W} ${PIN_VIEWBOX_H}" ` +
      `style="overflow:visible">${_pinSvg(kind)}</svg>`
    );
  }

  if (state.xcrossings) {
    for (const [x, y] of state.xcrossings) {
      pushPin(x + 1, y + 1, 'xcross');
    }
  }
  if (state.onePxCoords) {
    for (const [x, y] of state.onePxCoords) {
      pushPin(x + 0.5, y + 0.5, 'onepx');
    }
  }
  if (state.exclaveGroups && state.exclaveGroups.length > 0) {
    for (const grp of state.exclaveGroups) {
      if (grp.pixels && grp.pixels.length > 0) {
        const [px, py] = grp.pixels[0];
        pushPin(px + 0.5, py + 0.5, 'exclave');
      }
    }
  }

  markerSvg.innerHTML = `<g id="marker-pan-group">${parts.join('')}</g>`;
  markerPanGroupEl = markerSvg.firstElementChild;
  markerRenderedEmpty = false;
  markerRenderedRev = markerDataRevision;
  markerAnchorZoom = z;
  markerAnchorPanX = px0;
  markerAnchorPanY = py0;

  if (state.mode === 'adjacency' && window.AdjMode && typeof window.AdjMode.render === 'function') {
    window.AdjMode.render();
  }
}

// 호환성: 기존 호출처가 drawXcrossingOverlay 사용 중이면 SVG 렌더로 위임
function drawXcrossingOverlay() {
  // 인접 모드가 아니면 overlay-canvas 서피스를 1x1로 반환해 VRAM을 절약
  if (overlayCanvas && state.mode !== 'adjacency') {
    releaseCanvasSurface(overlayCanvas);
  }
  renderMarkers();
}

// ---------- 호수/바다 보호 검정 오버레이 ----------
function refreshProtectOverlay() {
  if (!state.loaded || (!state.protectLakes && !state.protectSea)) {
    if (protectCanvas.width !== 1 || protectCanvas.height !== 1) {
      protectCanvas.width = 1;
      protectCanvas.height = 1;
    } else {
      protectCtx.clearRect(0, 0, 1, 1);
    }
    return;
  }

  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  // 24비트 RGB 비트셋 (2MB) — 엔디언 정렬 키로 픽셀당 비트시프트 0회
  const bits = new Uint8Array(1 << 21);
  let hasProtected = false;
  function addKeySet(keySet) {
    for (const k of keySet) {
      const c1 = k.indexOf(',');
      const c2 = k.indexOf(',', c1 + 1);
      if (c1 < 0 || c2 < 0) continue;
      const r = Number(k.slice(0, c1)) & 0xff;
      const g = Number(k.slice(c1 + 1, c2)) & 0xff;
      const b = Number(k.slice(c2 + 1)) & 0xff;
      const packed = isLE ? ((b << 16) | (g << 8) | r) : ((r << 16) | (g << 8) | b);
      bits[packed >>> 3] |= 1 << (packed & 7);
      hasProtected = true;
    }
  }
  if (state.protectLakes) addKeySet(state.lakeRgbSet);
  if (state.protectSea) addKeySet(state.seaRgbSet);
  if (!hasProtected) {
    if (protectCanvas.width !== 1 || protectCanvas.height !== 1) {
      protectCanvas.width = 1;
      protectCanvas.height = 1;
    } else {
      protectCtx.clearRect(0, 0, 1, 1);
    }
    return;
  }

  const w = state.width, h = state.height;
  if (protectCanvas.width !== w) protectCanvas.width = w;
  if (protectCanvas.height !== h) protectCanvas.height = h;
  const total = w * h;
  const out = protectCtx.createImageData(w, h);
  const dst = out.data;
  const src = state.pixelBuf;
  if (isLE && src.byteOffset % 4 === 0 && dst.byteOffset % 4 === 0) {
    const src32 = new Uint32Array(src.buffer, src.byteOffset, total);
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, total);
    let lastKey = -1;
    let lastProt = false;
    for (let i = 0; i < total; i++) {
      const key = src32[i] & 0x00ffffff;
      if (key === lastKey) {
        if (lastProt) dst32[i] = 0xff000000;
        continue;
      }
      lastKey = key;
      lastProt = (bits[key >>> 3] & (1 << (key & 7))) !== 0;
      if (lastProt) dst32[i] = 0xff000000;
    }
  } else {
    const byteLen = total * 4;
    for (let si = 0; si < byteLen; si += 4) {
      const packed = isLE
        ? ((src[si + 2] << 16) | (src[si + 1] << 8) | src[si])
        : ((src[si] << 16) | (src[si + 1] << 8) | src[si + 2]);
      if (bits[packed >>> 3] & (1 << (packed & 7))) {
        dst[si + 3] = 255;
      }
    }
  }
  protectCtx.putImageData(out, 0, 0);
  state.protectOverlayDirty = false;
}

function setXcrossings(coords) {
  state.xcrossings = coords || [];
  markerDataRevision++;
  const badge = $('#xcount-badge');
  const clearBtn = $('#btn-check-xcross-clear');
  if (badge) {
    if (state.xcrossings.length > 0) {
      badge.hidden = false;
      badge.textContent = state.xcrossings.length.toString();
      badge.classList.add('warn');
      badge.classList.remove('ok');
    } else {
      badge.hidden = true;
    }
  }
  if (clearBtn) clearBtn.hidden = state.xcrossings.length === 0;
  drawXcrossingOverlay();
}

function clearXcrossings() {
  setXcrossings([]);
  setStatus('X-crossing 마커 제거');
}

// ---------- One-pixel province 검사 ----------
state.onePxCoords = [];

function setOnePxMarkers(coords) {
  state.onePxCoords = coords || [];
  markerDataRevision++;
  const badge = $('#onepx-badge');
  const clearBtn = $('#btn-check-onepx-clear');
  if (badge) {
    if (state.onePxCoords.length > 0) {
      badge.hidden = false;
      badge.textContent = state.onePxCoords.length.toString();
      badge.classList.add('warn');
      badge.classList.remove('ok');
    } else {
      badge.hidden = true;
    }
  }
  if (clearBtn) clearBtn.hidden = state.onePxCoords.length === 0;
  drawXcrossingOverlay();  // 통합 오버레이로 X-crossing+OnePx 함께 갱신
}

function drawOnePxOverlay() {
  // 통합 drawXcrossingOverlay에서 함께 처리하므로 여기선 위임
  drawXcrossingOverlay();
}

async function scanOnePxProvinces() {
  if (!state.loaded) return;
  setStatus('One-pixel 프로빈스 스캔 중...');
  const r = await window.pywebview.api.scan_one_pixel_provinces(1000);
  if (!r || !r.ok) {
    setStatus(`스캔 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  setOnePxMarkers(r.coords);
  if (r.count === 0) {
    setStatus('One-pixel 프로빈스 0건. 깨끗합니다 ✓');
  } else {
    setStatus(`One-pixel 프로빈스 ${r.count}건 발견 (노란 마커). 첫 좌표: ${r.coords[0][0]},${r.coords[0][1]}`);
  }
}

function clearOnePxMarkers() {
  setOnePxMarkers([]);
  setStatus('One-pixel 마커 제거');
}

// ---------- Exclave (월경지) 검사 ----------
state.exclaveGroups = [];   // [{rgb, size, pixels: [[x,y],...]}, ...]

function setExclaveMarkers(exclaves) {
  // exclaves: [{rgb, size, pixels: [[x,y],...]}, ...]
  state.exclaveGroups = exclaves || [];
  markerDataRevision++;
  const badge = $('#exclave-badge');
  if (badge) {
    if (state.exclaveGroups.length > 0) {
      badge.hidden = false;
      badge.textContent = String(state.exclaveGroups.length);
      badge.classList.add('warn');
      badge.classList.remove('ok');
    } else {
      badge.hidden = true;
    }
  }
  renderMarkers();
}

function clearExclaveMarkers() {
  state.exclaveGroups = [];
  markerDataRevision++;
  const badge = $('#exclave-badge');
  if (badge) badge.hidden = true;
  renderMarkers();
}

async function scanExclaves() {
  if (!state.loaded) return;
  setStatus('월경지 스캔 중... (전체 BMP BFS, 5~15초 소요 가능)');
  const r = await window.pywebview.api.scan_exclaves(2000);
  if (!r || !r.ok) {
    setStatus(`월경지 스캔 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  setExclaveMarkers(r.exclaves);
  if (r.count === 0) {
    setStatus('월경지 0건. 깨끗합니다 ✓');
  } else {
    setStatus(`월경지 ${r.count}건 (총 ${r.totalPixelMarkers} 픽셀). 빨강 빗금 표시. 캔버스 클릭으로 제거.`);
  }
}

// ---------- rivers.bmp 팔레트 검증/교정 ----------
async function checkRiversPalette() {
  if (!state.loaded) return;
  setStatus('rivers.bmp 팔레트 검사 중...');
  const r = await window.pywebview.api.validate_rivers();
  if (!r || !r.ok) {
    setStatus(`rivers 검사 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  const badge = $('#rivers-status-badge');
  const fixBtn = $('#btn-fix-rivers');
  if (badge) {
    badge.hidden = false;
    if (r.paletteMatches && r.isPalettedBmp) {
      badge.textContent = 'OK';
      badge.classList.remove('warn');
      badge.classList.add('ok');
    } else {
      const issues = (r.invalidIndices ? r.invalidIndices.length : 0)
                   + (r.isPalettedBmp ? 0 : 1);
      badge.textContent = issues > 0 ? `!${issues}` : '!';
      badge.classList.remove('ok');
      badge.classList.add('warn');
    }
  }
  if (fixBtn) fixBtn.hidden = (r.paletteMatches && r.isPalettedBmp);

  // 진단 메시지: 가장 우선 순위 높은 문제부터
  const issues = [];
  if (!r.isPalettedBmp) {
    issues.push(`인덱스 BMP 아님 (mode=${r.mode})`);
  }
  if (r.sizeMatch === false) {
    issues.push(`provinces.bmp와 크기 불일치 (${r.size?.[0]}×${r.size?.[1]} vs ${r.provincesSize?.[0]}×${r.provincesSize?.[1]})`);
  }
  if (r.invalidIndices && r.invalidIndices.length > 0) {
    issues.push(`표준 외 인덱스 ${r.invalidIndices.length}개 (${r.invalidIndices.slice(0,5).join(',')}${r.invalidIndices.length>5?'...':''})`);
  }
  if (r.standardPaletteCheck && r.standardPaletteComplete === false) {
    const missing = r.standardPaletteCheck.filter(e => !e.ok).map(e => e.index);
    issues.push(`표준 팔레트 엔트리 ${missing.length}개 누락/불일치 (idx ${missing.slice(0,8).join(',')}${missing.length>8?'...':''})`);
  }

  if (issues.length === 0) {
    setStatus('rivers.bmp: 모든 검사 통과 ✓ (팔레트, 크기, 표준 엔트리)');
  } else {
    setStatus(`rivers.bmp 문제 ${issues.length}건: ${issues.join(' / ')}. '교정' 버튼으로 자동 수정`);
  }
}

async function fixRiversPalette() {
  if (!state.loaded) return;
  if (!confirm('rivers.bmp 팔레트를 HOI4 표준으로 교정합니다.\n원본은 rivers.bmp.bak로 백업됩니다.\n계속할까요?')) return;
  setStatus('rivers.bmp 교정 중...');
  const r = await window.pywebview.api.fix_rivers();
  if (!r || !r.ok) {
    setStatus(`교정 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  setStatus(`교정 완료: ${r.replacedPixels} 픽셀이 표준 팔레트로 매핑됨${r.backupPath ? ' (백업: ' + r.backupPath + ')' : ''}`);
  // 다시 검사해서 OK 배지로
  await checkRiversPalette();
}

async function scanXcrossingsAll() {
  if (!state.loaded) return;
  setStatus('X-crossing 전체 스캔 중...');
  const r = await window.pywebview.api.scan_xcrossings_all(2000);
  if (!r || !r.ok) {
    setStatus(`스캔 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  setXcrossings(r.coords);
  if (r.count === 0) {
    setStatus('X-crossing 0건. 깨끗합니다 ✓');
  } else if (r.truncated) {
    setStatus(`X-crossing ${r.count}건 (상한 도달 — 더 있을 수 있음). 첫 좌표: ${r.coords[0][0]},${r.coords[0][1]}`);
  } else {
    setStatus(`X-crossing ${r.count}건 발견. 첫 좌표: ${r.coords[0][0]},${r.coords[0][1]}`);
  }
}

async function scanXcrossingsNear(pixels) {
  if (!state.loaded || !pixels || pixels.length === 0) return;
  const r = await window.pywebview.api.scan_xcrossings_near(pixels);
  if (!r || !r.ok) return;
  const coords = r.coords || [];
  if (state.xcrossings.length === 0 && coords.length === 0) {
    return;
  }
  const packXY = (x, y) => x * 65536 + y;
  const existing = new Set();
  for (let i = 0; i < state.xcrossings.length; i++) {
    const pt = state.xcrossings[i];
    existing.add(packXY(pt[0], pt[1]));
  }
  const merged = state.xcrossings.slice();
  const stillValid = new Set();
  for (let i = 0; i < coords.length; i++) {
    const [x, y] = coords[i];
    const key = packXY(x, y);
    stillValid.add(key);
    if (!existing.has(key)) {
      merged.push([x, y]);
      existing.add(key);
    }
  }
  const candidateKeys = new Set();
  for (let i = 0; i < pixels.length; i++) {
    const px = pixels[i][0];
    const py = pixels[i][1];
    candidateKeys.add(packXY(px - 1, py - 1));
    candidateKeys.add(packXY(px - 1, py));
    candidateKeys.add(packXY(px, py - 1));
    candidateKeys.add(packXY(px, py));
  }
  const filtered = merged.filter(([x, y]) => {
    const key = packXY(x, y);
    return candidateKeys.has(key) ? stillValid.has(key) : true;
  });
  setXcrossings(filtered);
  if (r.count > 0) {
    setStatus(`X-crossing ${state.xcrossings.length}건 (이번 스트로크에서 ${r.count}건 검출)`);
  }
}

// ---------- 스테이트/전략구역 맵 렌더링 ----------
function invalidatePixelProvinceIdBuffer() {
  state.pixelProvinceIds = null;
  state.pixelProvinceIdsDirty = true;
  provinceBoundsData = null;
  provinceBoundsRevision = -1;
  provinceBoundsMaxPid = -1;
}

function ensurePixelProvinceIdBuffer() {
  const total = state.width * state.height;
  if (!state.pixelProvinceIdsDirty && state.pixelProvinceIds &&
      state.pixelProvinceIds.length === total) {
    return { pids: state.pixelProvinceIds, maxPid: state.maxProvinceId || 0 };
  }

  const rgbToPid = state.rgbToProvinceId;
  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  let tableSize = 65536;
  const needed = Math.max(64, rgbToPid.size * 2);
  while (tableSize < needed) tableSize <<= 1;
  const mask = tableSize - 1;
  const shift = 32 - Math.round(Math.log2(tableSize));
  const tableKeys = new Int32Array(tableSize).fill(-1);
  const tableVals = new Uint32Array(tableSize);

  let maxPid = 0;
  for (const [rgbStr, pid] of rgbToPid) {
    if (pid <= 0) continue;
    const c1 = rgbStr.indexOf(',');
    const c2 = rgbStr.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const r = Number(rgbStr.slice(0, c1)) & 0xff;
    const g = Number(rgbStr.slice(c1 + 1, c2)) & 0xff;
    const b = Number(rgbStr.slice(c2 + 1)) & 0xff;
    if (r === 0 && g === 0 && b === 0) continue;
    const key = isLE ? ((b << 16) | (g << 8) | r) : ((r << 16) | (g << 8) | b);
    let slot = ((key * 2654435761) >>> shift) & mask;
    while (tableKeys[slot] !== -1 && tableKeys[slot] !== key) {
      slot = (slot + 1) & mask;
    }
    tableKeys[slot] = key;
    tableVals[slot] = pid;
    if (pid > maxPid) maxPid = pid;
  }

  const pids = maxPid <= 65535 ? new Uint16Array(total) : new Uint32Array(total);
  const src = state.pixelBuf;
  if (isLE && src.byteOffset % 4 === 0) {
    const src32 = new Uint32Array(src.buffer, src.byteOffset, total);
    let lastKey = -1;
    let lastPid = 0;
    for (let i = 0; i < total; i++) {
      const key = src32[i] & 0x00ffffff;
      if (key === lastKey) {
        pids[i] = lastPid;
        continue;
      }
      lastKey = key;
      if (key === 0) {
        lastPid = 0;
        continue;
      }
      let slot = ((key * 2654435761) >>> shift) & mask;
      let found = 0;
      while (true) {
        const tk = tableKeys[slot];
        if (tk === key) {
          found = tableVals[slot];
          break;
        }
        if (tk === -1) break;
        slot = (slot + 1) & mask;
      }
      lastPid = found;
      pids[i] = found;
    }
  } else {
    let lastKey = -1;
    let lastPid = 0;
    for (let i = 0; i < total; i++) {
      const si = i * 4;
      const key = isLE
        ? ((src[si + 2] << 16) | (src[si + 1] << 8) | src[si])
        : ((src[si] << 16) | (src[si + 1] << 8) | src[si + 2]);
      if (key === lastKey) {
        pids[i] = lastPid;
        continue;
      }
      lastKey = key;
      if (key === 0) {
        lastPid = 0;
        continue;
      }
      let slot = ((key * 2654435761) >>> shift) & mask;
      let found = 0;
      while (true) {
        const tk = tableKeys[slot];
        if (tk === key) {
          found = tableVals[slot];
          break;
        }
        if (tk === -1) break;
        slot = (slot + 1) & mask;
      }
      lastPid = found;
      pids[i] = found;
    }
  }

  state.pixelProvinceIds = pids;
  state.pixelProvinceIdsDirty = false;
  state.maxProvinceId = maxPid;
  return { pids, maxPid };
}

function buildAreaImageData(assignments, areaById, selectedAreaId, reuseImageData = null) {
  const w = state.width, h = state.height;
  const total = w * h;
  const out = (reuseImageData && reuseImageData.width === w && reuseImageData.height === h)
    ? reuseImageData
    : ctx.createImageData(w, h);
  const dst = out.data;
  const { pids, maxPid } = ensurePixelProvinceIdBuffer();

  const DIM_ALPHA = 0.65;
  const dimFactor = 1 - DIM_ALPHA;
  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const pack32 = isLE
    ? (r, g, b) => ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
    : (r, g, b) => (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);

  const black32 = pack32(0, 0, 0);
  const color32ByPid = new Uint32Array(maxPid + 1);
  color32ByPid.fill(black32);

  for (const [pid, areaId] of assignments) {
    if (pid <= 0 || pid > maxPid || areaId === undefined || areaId === null) continue;
    const area = areaById.get(areaId);
    const base = area ? area.color : [128, 128, 128];
    if (selectedAreaId !== null && areaId !== selectedAreaId) {
      color32ByPid[pid] = pack32(
        Math.round(base[0] * dimFactor),
        Math.round(base[1] * dimFactor),
        Math.round(base[2] * dimFactor),
      );
    } else {
      color32ByPid[pid] = pack32(base[0], base[1], base[2]);
    }
  }

  if (dst.byteOffset % 4 === 0) {
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, total);
    for (let i = 0; i < total; i++) {
      dst32[i] = color32ByPid[pids[i]];
    }
  } else {
    for (let i = 0; i < total; i++) {
      const c32 = color32ByPid[pids[i]];
      const si = i * 4;
      if (isLE) {
        dst[si] = c32 & 0xff;
        dst[si + 1] = (c32 >>> 8) & 0xff;
        dst[si + 2] = (c32 >>> 16) & 0xff;
        dst[si + 3] = 255;
      } else {
        dst[si] = (c32 >>> 24) & 0xff;
        dst[si + 1] = (c32 >>> 16) & 0xff;
        dst[si + 2] = (c32 >>> 8) & 0xff;
        dst[si + 3] = 255;
      }
    }
  }
  return out;
}

function ensureStateImageData() {
  if (!state.stateImageDirty && state.stateImageData) return;
  state.stateImageData = buildAreaImageData(
    state.assignments, state.stateById, state.selectedStateId, state.stateImageData,
  );
  state.stateImageDirty = false;
}

function ensureRegionImageData() {
  if (!state.regionImageDirty && state.regionImageData) return;
  state.regionImageData = buildAreaImageData(
    state.regionAssignments, state.regionById, state.selectedRegionId, state.regionImageData,
  );
  state.regionImageDirty = false;
}

function refreshStateImageIfActive() {
  state.stateImageDirty = true;
  if (state.mode === 'state') {
    ensureStateImageData();
    ctx.putImageData(state.stateImageData, 0, 0);
    state.mapCanvasBase.kind = 'state';
  }
}

let provinceBoundsData = null;
let provinceBoundsRevision = -1;
let provinceBoundsMaxPid = -1;

function ensureProvincePixelBounds() {
  const { pids, maxPid } = ensurePixelProvinceIdBuffer();
  if (provinceBoundsData &&
      provinceBoundsRevision === state.provincePixelsRevision &&
      provinceBoundsMaxPid >= maxPid) {
    return provinceBoundsData;
  }
  const w = state.width;
  const h = state.height;
  const data = new Int32Array((maxPid + 1) * 4);
  for (let p = 0; p <= maxPid; p++) {
    const off = p * 4;
    data[off] = w;
    data[off + 1] = h;
    data[off + 2] = -1;
    data[off + 3] = -1;
  }
  for (let y = 0; y < h; y++) {
    const rowBase = y * w;
    let x = 0;
    while (x < w) {
      const pid = pids[rowBase + x];
      const startX = x;
      x++;
      while (x < w && pids[rowBase + x] === pid) x++;
      if (pid > 0) {
        const endX = x - 1;
        const off = pid * 4;
        if (startX < data[off]) data[off] = startX;
        if (y < data[off + 1]) data[off + 1] = y;
        if (endX > data[off + 2]) data[off + 2] = endX;
        if (y > data[off + 3]) data[off + 3] = y;
      }
    }
  }
  provinceBoundsData = data;
  provinceBoundsRevision = state.provincePixelsRevision;
  provinceBoundsMaxPid = maxPid;
  return data;
}

function getProvincePixelBounds(pid) {
  if (!pid || pid <= 0) return null;
  const data = ensureProvincePixelBounds();
  const off = pid * 4;
  if (off + 3 >= data.length || data[off + 2] < 0) return null;
  return {
    minX: data[off],
    minY: data[off + 1],
    maxX: data[off + 2],
    maxY: data[off + 3],
  };
}

function recolorProvinceInAreaImage(areaKind, pid) {
  const isState = areaKind === 'state';
  const img = isState ? state.stateImageData : state.regionImageData;
  const isDirty = isState ? state.stateImageDirty : state.regionImageDirty;
  if (isDirty || !img) {
    if (isState) refreshStateImageIfActive();
    else refreshRegionImageIfActive();
    return;
  }
  const pBounds = getProvincePixelBounds(pid);
  if (!pBounds) return;

  const assignments = isState ? state.assignments : state.regionAssignments;
  const areaById = isState ? state.stateById : state.regionById;
  const selectedAreaId = isState ? state.selectedStateId : state.selectedRegionId;
  const areaId = assignments.get(pid);

  const DIM_ALPHA = 0.65;
  const dimFactor = 1 - DIM_ALPHA;
  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const pack32 = isLE
    ? (r, g, b) => ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
    : (r, g, b) => (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);

  let color32 = pack32(0, 0, 0);
  if (areaId !== undefined && areaId !== null) {
    const area = areaById.get(areaId);
    const base = area ? area.color : [128, 128, 128];
    if (selectedAreaId !== null && areaId !== selectedAreaId) {
      color32 = pack32(
        Math.round(base[0] * dimFactor),
        Math.round(base[1] * dimFactor),
        Math.round(base[2] * dimFactor),
      );
    } else {
      color32 = pack32(base[0], base[1], base[2]);
    }
  }

  const { pids } = ensurePixelProvinceIdBuffer();
  const w = state.width;
  const dst = img.data;
  if (dst.byteOffset % 4 === 0) {
    const dst32 = new Uint32Array(dst.buffer, dst.byteOffset, w * state.height);
    for (let y = pBounds.minY; y <= pBounds.maxY; y++) {
      const rowBase = y * w;
      for (let x = pBounds.minX; x <= pBounds.maxX; x++) {
        const idx = rowBase + x;
        if (pids[idx] === pid) dst32[idx] = color32;
      }
    }
  } else {
    for (let y = pBounds.minY; y <= pBounds.maxY; y++) {
      const rowBase = y * w;
      for (let x = pBounds.minX; x <= pBounds.maxX; x++) {
        const idx = rowBase + x;
        if (pids[idx] !== pid) continue;
        const si = idx * 4;
        if (isLE) {
          dst[si] = color32 & 0xff;
          dst[si + 1] = (color32 >>> 8) & 0xff;
          dst[si + 2] = (color32 >>> 16) & 0xff;
          dst[si + 3] = 255;
        } else {
          dst[si] = (color32 >>> 24) & 0xff;
          dst[si + 1] = (color32 >>> 16) & 0xff;
          dst[si + 2] = (color32 >>> 8) & 0xff;
          dst[si + 3] = 255;
        }
      }
    }
  }

  if (state.mode === areaKind) {
    if (state.mapCanvasBase.kind === areaKind) {
      ctx.putImageData(
        img,
        0,
        0,
        pBounds.minX,
        pBounds.minY,
        pBounds.maxX - pBounds.minX + 1,
        pBounds.maxY - pBounds.minY + 1,
      );
    } else {
      ctx.putImageData(img, 0, 0);
      state.mapCanvasBase.kind = areaKind;
    }
  }
}

function markProvinceStateAssignmentDirty(pid) {
  if (stateBorderColor32Cache && pid > 0 && pid < stateBorderColor32Cache.length) {
    const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
    const pack32 = isLE
      ? (r, g, b) => ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
      : (r, g, b) => (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);
    const areaId = state.assignments.get(pid);
    if (areaId === undefined || areaId === null) {
      stateBorderColor32Cache[pid] = pack32(0, 0, 0);
    } else {
      const area = state.stateById.get(areaId);
      const base = area ? area.color : [128, 128, 128];
      stateBorderColor32Cache[pid] = pack32(base[0], base[1], base[2]);
    }
  } else {
    invalidateStateBorderColorCache();
  }
  const pBounds = getProvincePixelBounds(pid);
  if (pBounds) {
    impassableOverlay.patchBounds(pBounds);
  } else {
    impassableOverlay.invalidate();
  }
  countryOverlay.invalidate();
  state.stateBordersDirty = true;
  state.stateBorderImageData = null;
  if (!pBounds) {
    state.stateBorderFullDirty = true;
    state.stateBorderDirtyBounds = null;
  } else if (!state.stateBorderFullDirty) {
    state.stateBorderDirtyBounds = mergeBoundsInto(
      state.stateBorderDirtyBounds, pBounds,
    );
  }
  scheduleProvinceBorderRender();
}

function refreshRegionImageIfActive() {
  state.regionImageDirty = true;
  if (state.mode === 'region') {
    ensureRegionImageData();
    ctx.putImageData(state.regionImageData, 0, 0);
    state.mapCanvasBase.kind = 'region';
  }
}

function updateSelectedStateLabel() {
  const sid = state.selectedStateId;
  const swatch = $('#selected-state-swatch');
  const label = $('#selected-state-label');
  if (sid === null) {
    swatch.style.background = 'transparent';
    label.textContent = '없음 (클릭하여 선택)';
    return;
  }
  const s = state.stateById.get(sid);
  if (!s) {
    swatch.style.background = '#000';
    label.textContent = `(알 수 없는 ID ${sid})`;
    return;
  }
  swatch.style.background = rgbToHex(s.color);
  // 이 스테이트에 속한 프로빈스 수 카운트
  let count = 0;
  for (const v of state.assignments.values()) if (v === sid) count++;
  label.textContent = `${s.name} (id ${sid}, ${count}개 프로빈스)`;
}

const BASE_STATE_RESOURCES = [
  'oil', 'aluminium', 'rubber', 'tungsten', 'steel', 'chromium',
];

function setStatePropertiesEnabled(enabled) {
  for (const selector of [
    '#state-manpower', '#state-category', '#state-local-supplies', '#state-impassable',
    '#btn-state-properties-save', '#btn-state-history-open',
  ]) {
    const element = $(selector);
    if (element) element.disabled = !enabled;
  }
  document.querySelectorAll('#state-resource-grid input').forEach(input => {
    input.disabled = !enabled;
  });
}

function renderStateResourceFields(resources = {}) {
  const grid = $('#state-resource-grid');
  if (!grid) return;
  grid.innerHTML = '';
  const names = Array.from(new Set([
    ...(state.resourceNames.length ? state.resourceNames : BASE_STATE_RESOURCES),
    ...Object.keys(resources || {}),
  ])).sort((a, b) => {
    const ai = BASE_STATE_RESOURCES.indexOf(a);
    const bi = BASE_STATE_RESOURCES.indexOf(b);
    if (ai >= 0 || bi >= 0) return (ai < 0 ? 999 : ai) - (bi < 0 ? 999 : bi);
    return a.localeCompare(b);
  });
  for (const name of names) {
    const label = document.createElement('label');
    label.className = 'state-resource-field';
    const caption = document.createElement('span');
    caption.textContent = name;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = '0';
    input.step = '1';
    input.value = String(Number(resources[name]) || 0);
    input.dataset.resource = name;
    label.append(caption, input);
    grid.appendChild(label);
  }
}

function renderStateCategoryOptions(currentCategory = '') {
  const select = $('#state-category');
  if (!select) return;
  const names = Array.from(new Set([
    ...(state.stateCategoryNames || []),
    ...(currentCategory ? [currentCategory] : []),
  ])).sort();
  select.innerHTML = '';
  for (const name of names) {
    const option = document.createElement('option');
    option.value = name;
    option.textContent = name;
    select.appendChild(option);
  }
  select.value = currentCategory;
}

function clearStatePropertiesEditor(message = '캔버스에서 스테이트를 선택하세요.') {
  $('#state-impassable').checked = false;
  state.loadedStatePropertiesId = null;
  const selection = $('#state-editor-selection');
  if (selection) selection.textContent = message;
  const manpower = $('#state-manpower');
  const localSupplies = $('#state-local-supplies');
  if (manpower) manpower.value = '';
  if (localSupplies) localSupplies.value = '';
  renderStateCategoryOptions('');
  renderStateResourceFields({});
  setStatePropertiesEnabled(false);
}

async function loadSelectedStateProperties() {
  if (!state.loaded || state.mode !== 'state' || state.selectedStateId === null) {
    clearStatePropertiesEditor();
    return;
  }
  const requestedId = state.selectedStateId;
  const selected = state.stateById.get(requestedId);
  $('#state-editor-selection').textContent = `${selected ? selected.name : '스테이트'} (ID ${requestedId}) · 불러오는 중…`;
  setStatePropertiesEnabled(false);
  let result;
  try {
    result = await window.pywebview.api.get_state_properties(requestedId);
  } catch (error) {
    if (state.mode === 'state' && state.selectedStateId === requestedId) {
      clearStatePropertiesEditor(`ID ${requestedId} 속성 로드 실패`);
      setStatus(`스테이트 속성 로드 실패: ${error && error.message ? error.message : error}`);
    }
    return;
  }
  if (state.mode !== 'state' || state.selectedStateId !== requestedId) return;
  if (!result || !result.ok) {
    clearStatePropertiesEditor(`ID ${requestedId} 속성 로드 실패`);
    setStatus(`스테이트 속성 로드 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  state.loadedStatePropertiesId = requestedId;
  $('#state-editor-selection').textContent = `${selected ? selected.name : '스테이트'} (ID ${requestedId})`;
  $('#state-manpower').value = String(result.manpower ?? 0);
  $('#state-local-supplies').value = String(result.localSupplies ?? 0);
  $('#state-impassable').checked = Boolean(result.impassable);
  updateStateImpassable(requestedId, result.impassable);
  renderStateCategoryOptions(result.stateCategory || '');
  renderStateResourceFields(result.resources || {});
  setStatePropertiesEnabled(true);
}

function updateStateImpassable(stateId, impassable) {
  const selected = state.stateById.get(stateId);
  if (!selected || selected.impassable === Boolean(impassable)) return;
  selected.impassable = Boolean(impassable);
  impassableOverlay.invalidate();
  impassableOverlay.schedule();
}

async function saveSelectedStateProperties() {
  const stateId = state.loadedStatePropertiesId;
  if (stateId === null || stateId !== state.selectedStateId || state.statePropertiesBusy) return;
  const resources = {};
  document.querySelectorAll('#state-resource-grid input[data-resource]').forEach(input => {
    resources[input.dataset.resource] = Math.max(0, parseInt(input.value, 10) || 0);
  });
  state.statePropertiesBusy = true;
  setStatePropertiesEnabled(false);
  setStatus(`스테이트 ${stateId} 속성 저장 중…`);
  try {
    const result = await window.pywebview.api.update_state_properties(
      stateId,
      Math.max(0, parseInt($('#state-manpower').value, 10) || 0),
      $('#state-category').value,
      resources,
      Math.max(0, Number($('#state-local-supplies').value) || 0),
      $('#state-impassable').checked,
    );
    if (!result || !result.ok) {
      setStatus(`스테이트 속성 저장 실패: ${result ? result.error : 'unknown'}`);
      return;
    }
    setStatus(`스테이트 ${stateId} 속성 저장 완료 · history 블록은 그대로 보존됨`);
    updateStateImpassable(stateId, result.impassable);
    if (state.loadedStatePropertiesId === stateId) {
      $('#state-impassable').checked = Boolean(result.impassable);
      renderStateResourceFields(result.resources || {});
    }
  } catch (error) {
    setStatus(`스테이트 속성 저장 실패: ${error && error.message ? error.message : error}`);
  } finally {
    state.statePropertiesBusy = false;
    if (state.loadedStatePropertiesId === stateId) setStatePropertiesEnabled(true);
  }
}

async function copyTextToClipboard(value) {
  const textValue = String(value || '');
  try {
    await navigator.clipboard.writeText(textValue);
  } catch (_) {
    const temporary = document.createElement('textarea');
    temporary.value = textValue;
    temporary.style.position = 'fixed';
    temporary.style.opacity = '0';
    document.body.appendChild(temporary);
    temporary.select();
    document.execCommand('copy');
    temporary.remove();
  }
}

function renderStateHistoryReferences(neighbours) {
  const list = $('#state-history-reference-list');
  list.innerHTML = '';
  if (!neighbours || !neighbours.length) {
    const empty = document.createElement('div');
    empty.className = 'state-history-reference-empty';
    empty.textContent = '표시할 다른 스테이트가 없습니다.';
    list.appendChild(empty);
    return;
  }
  for (const neighbour of neighbours) {
    const card = document.createElement('article');
    card.className = 'state-history-reference-card';
    const header = document.createElement('div');
    header.className = 'state-history-reference-header';
    const heading = document.createElement('div');
    heading.className = 'state-history-reference-heading';
    const title = document.createElement('strong');
    title.textContent = `${neighbour.name} · ID ${neighbour.id}`;
    const meta = document.createElement('span');
    meta.className = 'state-history-reference-meta';
    meta.textContent = `${neighbour.fileName} · ${neighbour.relationDetail || '근접 예시'}`;
    heading.append(title, meta);
    header.appendChild(heading);

    const actions = document.createElement('div');
    actions.className = 'state-history-reference-actions';
    const useHistory = document.createElement('button');
    useHistory.type = 'button';
    useHistory.textContent = 'history 복사';
    useHistory.addEventListener('click', async () => {
      await copyTextToClipboard(neighbour.history || 'history = {\n}');
      setStatus(`인접 스테이트 ${neighbour.id}의 history를 복사했습니다.`);
    });
    const copyFull = document.createElement('button');
    copyFull.type = 'button';
    copyFull.textContent = '전체 코드 복사';
    copyFull.addEventListener('click', async () => {
      await copyTextToClipboard(neighbour.source || '');
      setStatus(`인접 스테이트 ${neighbour.id} 전체 코드를 복사했습니다.`);
    });
    actions.append(useHistory, copyFull);

    const code = document.createElement('textarea');
    code.className = 'state-history-reference-code';
    code.readOnly = true;
    code.spellcheck = false;
    code.wrap = 'off';
    code.value = neighbour.source || '';
    card.append(header, actions, code);
    list.appendChild(card);
  }
}

async function openStateHistoryEditor() {
  if (state.selectedStateId === null || state.stateHistoryBusy) return;
  const stateId = state.selectedStateId;
  state.stateHistoryBusy = true;
  $('#btn-state-history-open').disabled = true;
  setStatus(`스테이트 ${stateId} 원문과 인접 예시를 불러오는 중…`);
  try {
    const result = await window.pywebview.api.get_state_history_editor(stateId);
    if (!result || !result.ok) {
      setStatus(`스테이트 원문 편집기 로드 실패: ${result ? result.error : 'unknown'}`);
      return;
    }
    state.stateHistoryEditorId = stateId;
    $('#state-history-target-label').textContent = `${result.stateName} · ID ${stateId} · ${result.fileName}`;
    $('#state-history-editor').value = result.source || '';
    renderStateHistoryReferences(result.neighbours || []);
    $('#state-history-dialog').classList.remove('hidden');
    setTimeout(() => $('#state-history-editor').focus(), 0);
    setStatus(`스테이트 ${stateId} 원문 편집기 열림 · 인접 예시 ${(result.neighbours || []).length}개`);
  } catch (error) {
    setStatus(`스테이트 원문 편집기 로드 실패: ${error && error.message ? error.message : error}`);
  } finally {
    state.stateHistoryBusy = false;
    if (state.selectedStateId !== null) $('#btn-state-history-open').disabled = false;
  }
}

function closeStateHistoryEditor() {
  $('#state-history-dialog').classList.add('hidden');
  state.stateHistoryEditorId = null;
}

async function saveStateHistoryEditor() {
  const stateId = state.stateHistoryEditorId;
  if (stateId === null || state.stateHistoryBusy) return;
  state.stateHistoryBusy = true;
  $('#btn-state-history-save').disabled = true;
  setStatus(`스테이트 ${stateId} 전체 코드 저장 중…`);
  try {
    const result = await window.pywebview.api.update_state_source(
      stateId, $('#state-history-editor').value,
    );
    if (!result || !result.ok) {
      setStatus(`전체 코드 저장 실패: ${result ? result.error : 'unknown'}`);
      return;
    }
    $('#state-history-editor').value = result.source;
    const editedState = state.stateById.get(stateId);
    if (editedState) editedState.owner = result.owner;
    updateStateImpassable(stateId, result.impassable);
    await loadSelectedStateProperties();
    countryOverlay.invalidate();
    countryOverlay.schedule();
    victoryPointOverlay.reloadIfActive();
    setStatus(`스테이트 ${stateId} 전체 코드 저장 완료 · 소유권·통행 불가·승점 반영 · 기타 변경은 다시 로드 · UTF-8 BOM 없음`);
  } catch (error) {
    setStatus(`전체 코드 저장 실패: ${error && error.message ? error.message : error}`);
  } finally {
    state.stateHistoryBusy = false;
    $('#btn-state-history-save').disabled = false;
  }
}

function updateSelectedRegionLabel() {
  const regionId = state.selectedRegionId;
  const swatch = $('#selected-region-swatch');
  const label = $('#selected-region-label');
  if (regionId === null) {
    swatch.style.background = 'transparent';
    label.textContent = '없음 (클릭하여 선택)';
    return;
  }
  const region = state.regionById.get(regionId);
  if (!region) {
    swatch.style.background = '#000';
    label.textContent = `(알 수 없는 ID ${regionId})`;
    return;
  }
  swatch.style.background = rgbToHex(region.color);
  let count = 0;
  for (const value of state.regionAssignments.values()) {
    if (value === regionId) count++;
  }
  label.textContent = `${region.name} (id ${regionId}, ${count}개 프로빈스)`;
}

// ---------- 스테이트 모드 클릭 ----------
async function handleStateModeClick(x, y, shiftKey) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    setStatus('조회 실패: 범위 밖');
    return;
  }
  const pid = provinceIdAtPixel(x, y);
  const sid = pid !== null ? (state.assignments.get(pid) ?? null) : null;

  if (!shiftKey) {
    const prevSelected = state.selectedStateId;
    if (sid === null || sid === undefined) {
      state.selectedStateId = null;
      setStatus(pid === null ? '클릭한 위치는 정의되지 않은 프로빈스입니다.' : '미할당 프로빈스입니다.');
    } else {
      state.selectedStateId = sid;
      setStatus(`스테이트 선택: id ${sid}`);
    }
    updateSelectedStateLabel();
    if (state.selectedStateId !== prevSelected || state.stateImageDirty || state.mapCanvasBase.kind !== 'state') {
      refreshStateImageIfActive();
    }
    loadSelectedStateProperties();
    return;
  }

  // Shift+클릭: 현재 선택된 스테이트에 이 프로빈스 편입
  if (state.selectedStateId === null) {
    setStatus('먼저 스테이트를 선택해주세요 (좌클릭).');
    return;
  }
  if (pid === null || pid === undefined) {
    setStatus('아직 정의되지 않은 프로빈스입니다 (저장 시 새로 등록 후 다시 시도).');
    return;
  }
  if (sid === state.selectedStateId) {
    setStatus('이미 이 스테이트에 속해 있습니다.');
    return;
  }

  const protectedKind = protectedProvinceKindAt(x, y);
  if (protectedKind === 'lake') {
    setStatus('호수 보호 토글에 의해 차단됨 (해당 프로빈스는 호수)');
    return;
  }
  if (protectedKind === 'sea') {
    setStatus('바다 보호 토글에 의해 차단됨 (해당 프로빈스는 바다)');
    return;
  }

  const targetStateId = state.selectedStateId;
  const res = await window.pywebview.api.assign_province_to_state(pid, targetStateId);
  if (!res || !res.ok) {
    setStatus(`편입 실패: ${res ? res.error : 'unknown'}`);
    return;
  }
  state.assignments.set(pid, targetStateId);
  markProvinceStateAssignmentDirty(pid);
  setStatus(`프로빈스 ${pid} → 스테이트 ${targetStateId} 편입${res.previousStateId !== null && res.previousStateId !== undefined ? ` (이전: ${res.previousStateId})` : ''}`);
  updateSelectedStateLabel();
  recolorProvinceInAreaImage('state', pid);
}

async function handleStrategicRegionModeClick(x, y, shiftKey) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    setStatus('조회 실패: 범위 밖');
    return;
  }
  const provinceId = provinceIdAtPixel(x, y);
  const regionId = provinceId !== null ? (state.regionAssignments.get(provinceId) ?? null) : null;

  if (!shiftKey) {
    const prevSelected = state.selectedRegionId;
    if (regionId === null || regionId === undefined) {
      state.selectedRegionId = null;
      setStatus(provinceId === null
        ? '클릭한 위치는 정의되지 않은 프로빈스입니다.'
        : '전략구역 미할당 프로빈스입니다.');
    } else {
      state.selectedRegionId = regionId;
      setStatus(`전략구역 선택: id ${regionId}`);
    }
    updateSelectedRegionLabel();
    if (state.selectedRegionId !== prevSelected || state.regionImageDirty || state.mapCanvasBase.kind !== 'region') {
      refreshRegionImageIfActive();
    }
    return;
  }

  if (state.selectedRegionId === null) {
    setStatus('먼저 전략구역을 선택해주세요 (좌클릭).');
    return;
  }
  if (provinceId === null || provinceId === undefined) {
    setStatus('아직 정의되지 않은 프로빈스입니다 (저장 후 다시 시도).');
    return;
  }
  if (regionId === state.selectedRegionId) {
    setStatus('이미 이 전략구역에 속해 있습니다.');
    return;
  }

  const protectedKind = protectedProvinceKindAt(x, y);
  if (protectedKind === 'lake') {
    setStatus('호수 보호 토글에 의해 차단됨 (해당 프로빈스는 호수)');
    return;
  }
  if (protectedKind === 'sea') {
    setStatus('바다 보호 토글에 의해 차단됨 (해당 프로빈스는 바다)');
    return;
  }

  const targetRegionId = state.selectedRegionId;
  const response = await window.pywebview.api.assign_province_to_strategic_region(
    provinceId, targetRegionId,
  );
  if (!response || !response.ok) {
    setStatus(`전략구역 편입 실패: ${response ? response.error : 'unknown'}`);
    return;
  }
  state.regionAssignments.set(provinceId, targetRegionId);
  setStatus(`프로빈스 ${provinceId} → 전략구역 ${targetRegionId} 편입`);
  updateSelectedRegionLabel();
  recolorProvinceInAreaImage('region', provinceId);
}

async function unassignAreaAtPixel(x, y, areaKind) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    setStatus('조회 실패: 범위 밖');
    return;
  }
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null || provinceId === undefined) {
    setStatus('정의되지 않은 프로빈스는 할당을 해제할 수 없습니다.');
    return;
  }

  if (areaKind === 'state') {
    const prevStateId = state.assignments.get(provinceId);
    if (prevStateId === null || prevStateId === undefined) {
      setStatus(`프로빈스 ${provinceId}는 이미 스테이트 미할당 상태입니다.`);
      return;
    }
    const response = await window.pywebview.api.assign_province_to_state(
      provinceId, null,
    );
    if (!response || !response.ok) {
      setStatus(`스테이트 할당 해제 실패: ${response ? response.error : 'unknown'}`);
      return;
    }
    state.assignments.delete(provinceId);
    markProvinceStateAssignmentDirty(provinceId);
    updateSelectedStateLabel();
    recolorProvinceInAreaImage('state', provinceId);
    setStatus(`프로빈스 ${provinceId}: 스테이트 ${prevStateId} 할당 해제`);
    return;
  }

  const prevRegionId = state.regionAssignments.get(provinceId);
  if (prevRegionId === null || prevRegionId === undefined) {
    setStatus(`프로빈스 ${provinceId}는 이미 전략구역 미할당 상태입니다.`);
    return;
  }
  const response = await window.pywebview.api.assign_province_to_strategic_region(
    provinceId, null,
  );
  if (!response || !response.ok) {
    setStatus(`전략구역 할당 해제 실패: ${response ? response.error : 'unknown'}`);
    return;
  }
  state.regionAssignments.delete(provinceId);
  updateSelectedRegionLabel();
  recolorProvinceInAreaImage('region', provinceId);
  setStatus(`프로빈스 ${provinceId}: 전략구역 ${prevRegionId} 할당 해제`);
}

// ---------- 페인트통 ----------
async function performFloodFill(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  setStatus('페인트통 채우는 중...');
  const result = await window.pywebview.api.flood_fill(
    x, y, state.currentRgb,
    state.protectLakes, state.protectSea,
  );
  if (!result || !result.ok) {
    setStatus(`페인트통 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  if (result.blockedByProtection) {
    setStatus('보호 토글에 의해 차단됨 (시작 픽셀이 호수/바다)');
    return;
  }
  const changes = result.changedPixels || [];
  if (changes.length === 0) {
    setStatus('변경된 픽셀이 없습니다 (이미 같은 색)');
    return;
  }

  // 프론트엔드 캔버스에 동일 변경 적용
  // 백엔드는 이미 자기 ndarray를 갱신했으므로 픽셀 RGB 정보로 그대로 반영
  const [nr, ng, nb] = state.currentRgb;
  for (const [px, py /*, oldR, oldG, oldB*/] of changes) {
    setPixelRaw(px, py, nr, ng, nb);
  }
  flushCanvasDirty();
  markProvinceBordersDirty(changes);
  state.stateImageDirty = true;

  // Undo 스택 등록 (기존 브러시와 같은 포맷: [x, y, oldR, oldG, oldB])
  state.undoStack.push({ changes });
  state.redoStack = [];
  updateUndoButtons();

  setStatus(`페인트통 완료: ${changes.length} 픽셀 채움`);

  // 페인트통 결과로도 X-crossing이 생기거나 없어질 수 있음.
  // 변경된 좌표만 후보로 넘김 (changes 첫 두 요소가 x, y).
  const pixelsForScan = changes.map(c => [c[0], c[1]]);
  scanXcrossingsNear(pixelsForScan);
}

async function performTerrainFloodFill(x, y) {
  if (!state.terrainEditable ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  setStatus('지형 영역 채우는 중...');
  const result = await window.pywebview.api.flood_fill_terrain(
    x, y, state.currentTerrainIndex,
  );
  if (!result || !result.ok) {
    setStatus(`지형 채우기 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  const changes = result.changedPixels || [];
  if (!changes.length) {
    setStatus('변경된 지형 픽셀이 없습니다.');
    return;
  }

  for (const [px, py] of changes) {
    setTerrainPixelRaw(px, py, state.currentTerrainIndex);
  }
  flushTerrainCanvasDirty();
  state.undoStack.push({ kind: 'terrain', changes });
  state.redoStack = [];
  updateUndoButtons();
  setStatus(`지형 채우기 완료: ${changes.length} 픽셀`);
}

async function performHeightmapProvinceFill(x, y) {
  if (!state.heightmapEditable ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const protectedKind = protectedProvinceKindAt(x, y);
  if (protectedKind) {
    setStatus(protectedKind === 'lake'
      ? '호수 보호에 의해 높이맵 채우기가 차단되었습니다.'
      : '바다 보호에 의해 높이맵 채우기가 차단되었습니다.');
    return;
  }

  const target = heightmapBrushSettings().target;
  setStatus('프로빈스 경계까지 높이맵 채우는 중...');
  const result = await window.pywebview.api.fill_heightmap_province(
    x, y, target, state.protectLakes, state.protectSea,
  );
  if (!result || !result.ok) {
    setStatus(`높이맵 채우기 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  if (result.blockedByProtection) {
    setStatus('호수/바다 보호에 의해 높이맵 채우기가 차단되었습니다.');
    return;
  }
  const changes = result.changedPixels || [];
  if (!changes.length) {
    setStatus('변경된 높이맵 픽셀이 없습니다.');
    return;
  }
  for (const [px, py] of changes) setHeightmapPixelRaw(px, py, target);
  flushHeightmapCanvasDirty();
  markWorldNormalStale();
  state.undoStack.push({ kind: 'heightmap', changes });
  state.redoStack = [];
  updateUndoButtons();
  setStatus(`높이맵 채우기 완료: 프로빈스 내부 ${changes.length}픽셀`);
}

async function performHeightmapCoastSmooth(x, y) {
  if (!state.heightmapEditable || state.heightmapCoastBusy ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const input = $('#height-coast-width');
  const width = Math.max(1, Math.min(128, Number(input?.value) || 2));
  const opacityInput = $('#height-coast-opacity');
  const opacity = Math.max(
    1, Math.min(100, Number(opacityInput?.value) || 50),
  );
  if (input) input.value = String(Math.round(width));
  if (opacityInput) opacityInput.value = String(Math.round(opacity));
  state.heightmapCoastBusy = true;
  setStatus('선택한 바다 또는 호수와 맞닿은 육지 수변을 다듬는 중...');
  try {
    const result = await window.pywebview.api.smooth_heightmap_coast(
      x, y, Math.round(width), Math.round(opacity),
    );
    if (!result || !result.ok) {
      setStatus(`수변 다듬기 실패: ${result ? result.error : 'unknown'}`);
      return;
    }
    const changes = result.changedPixels || [];
    if (!changes.length) {
      setStatus(
        result.adjacentProvinceIds?.length
          ? '수변 고도가 이미 목표 경사와 같아 변경된 픽셀이 없습니다.'
          : '선택한 수역에 4방향으로 맞닿은 육지 프로빈스가 없습니다.',
      );
      return;
    }
    for (const [px, py, , newValue] of changes) {
      setHeightmapPixelRaw(px, py, newValue);
    }
    flushHeightmapCanvasDirty();
    markWorldNormalStale();
    state.undoStack.push({
      kind: 'heightmap',
      changes: changes.map(([px, py, oldValue]) => [px, py, oldValue]),
    });
    state.redoStack = [];
    updateUndoButtons();
    const waterLabel = result.waterType === 'lake' ? '호수' : '바다';
    setStatus(
      `수변 다듬기 완료: ${waterLabel} ${result.waterProvinceId ?? result.seaProvinceId} · ` +
      `인접 육지 ${result.adjacentProvinceIds.length}개 · ${changes.length}픽셀 · ` +
      `목표 94 · 투명도 ${Math.round(opacity)}%`,
    );
  } catch (error) {
    console.error('smooth_heightmap_coast failed', error);
    setStatus(`수변 다듬기 실패: ${String(error)}`);
  } finally {
    state.heightmapCoastBusy = false;
  }
}

async function performRiversProvinceFill(x, y) {
  if (!state.riversEditable ||
      x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const target = state.currentRiverIndex === 'erase'
    ? riverBackgroundIndex(x, y)
    : Number(state.currentRiverIndex);
  setStatus('프로빈스 경계까지 rivers.bmp 채우는 중...');
  const result = await window.pywebview.api.fill_rivers_province(x, y, target);
  if (!result || !result.ok) {
    setStatus(`강 채우기 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  const changes = result.changedPixels || [];
  if (!changes.length) {
    setStatus('변경된 rivers.bmp 픽셀이 없습니다.');
    return;
  }
  for (const [px, py] of changes) setRiverPixelRaw(px, py, target);
  flushRiversCanvasDirty();
  state.undoStack.push({ kind: 'rivers', changes });
  state.redoStack = [];
  updateUndoButtons();
  setStatus(`강 채우기 완료: 프로빈스 내부 ${changes.length}픽셀 · 규칙 검사를 권장합니다.`);
}

// ---------- 입력 처리 ----------
function selectProvinceForMove(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null) {
    setStatus('프로빈스 이동: definition.csv에 등록된 프로빈스만 선택할 수 있습니다.');
    return;
  }
  state.provinceMoveSelectedIds.add(provinceId);
  renderProvinceMoveSelection();
  setStatus(`프로빈스 ${provinceId} 선택 · 현재 ${state.provinceMoveSelectedIds.size}개`);
}

function deselectProvinceForMove(x, y) {
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null || !state.provinceMoveSelectedIds.has(provinceId)) {
    setStatus('프로빈스 이동: 이 위치에는 선택된 프로빈스가 없습니다.');
    return;
  }
  state.provinceMoveSelectedIds.delete(provinceId);
  renderProvinceMoveSelection();
  setStatus(`프로빈스 ${provinceId} 선택 해제 · 현재 ${state.provinceMoveSelectedIds.size}개`);
}

function beginProvinceMoveDrag(x, y) {
  const provinceId = provinceIdAtPixel(x, y);
  if (provinceId === null || !state.provinceMoveSelectedIds.has(provinceId)) {
    setStatus('Shift+좌클릭 드래그는 선택된 프로빈스 위에서 시작하세요.');
    return;
  }
  if (!state.provinceMoveBounds || !state.provinceMoveSelectedPixels.length) return;
  state.provinceMoveDrag = { startX: x, startY: y, dx: 0, dy: 0 };
  renderProvinceMoveDragPreview();
  canvas.style.cursor = 'grabbing';
}

function updateProvinceMoveDrag(x, y) {
  const drag = state.provinceMoveDrag;
  const bounds = state.provinceMoveBounds;
  if (!drag || !bounds) return;
  drag.dx = Math.max(
    -bounds.minX,
    Math.min(state.width - 1 - bounds.maxX, x - drag.startX),
  );
  drag.dy = Math.max(
    -bounds.minY,
    Math.min(state.height - 1 - bounds.maxY, y - drag.startY),
  );
  applyProvinceMoveCanvasTransform();
  $('#province-move-readout').textContent =
    `선택 ${state.provinceMoveSelectedIds.size}개 · 이동 (${drag.dx}, ${drag.dy})`;
}

async function finishProvinceMoveDrag() {
  const drag = state.provinceMoveDrag;
  state.provinceMoveDrag = null;
  canvas.style.cursor = 'pointer';
  applyProvinceMoveCanvasTransform();
  if (!drag || (!drag.dx && !drag.dy)) {
    renderProvinceMoveSelection();
    return;
  }

  state.historyBusy = true;
  updateUndoButtons();
  let result;
  try {
    result = await window.pywebview.api.move_provinces(
      Array.from(state.provinceMoveSelectedIds), drag.dx, drag.dy,
    );
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  if (!result || !result.ok) {
    renderProvinceMoveSelection();
    setStatus(`프로빈스 이동 실패: ${result?.error || 'unknown'}`);
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }

  const changes = result.changedPixels || [];
  for (const change of changes) {
    setPixelRaw(change[0], change[1], change[5], change[6], change[7]);
  }
  if (changes.length) {
    state.undoStack.push({
      kind: 'province_move',
      changes: changes.map(change => change.slice(0, 5)),
    });
    state.redoStack = [];
    state.stateImageDirty = true;
    state.regionImageDirty = true;
    state.protectOverlayDirty = true;
    invalidateSupplyCentroids();
    state.supplySelectionKey = '';
    flushCanvasDirty();
    markProvinceBordersDirty(changes);
    victoryPointOverlay.reloadIfActive();
  }
  renderProvinceMoveSelection();
  state.historyBusy = false;
  updateUndoButtons();
  setStatus(
    `프로빈스 ${state.provinceMoveSelectedIds.size}개 이동 완료 · ` +
    `(${drag.dx}, ${drag.dy}) · ${changes.length.toLocaleString()}픽셀 변경`,
  );
}

function onMouseDown(e) {
  if (!state.loaded) return;
  if (state.mode === 'buildings') return;
  const [x, y] = screenToPixel(e.clientX, e.clientY);

  // 월경지 마커가 표시 중이면, 어떤 클릭이든 (좌/우 모두) 마커만 지우고 끝.
  // 일회성 시각 알림이라 "다시 작업하려면 한 번 클릭"이 자연스럽다.
  if (state.exclaveGroups && state.exclaveGroups.length > 0) {
    state.exclaveGroups = [];
    markerDataRevision++;
    const badge = $('#exclave-badge');
    if (badge) badge.hidden = true;
    renderMarkers();
    setStatus('월경지 마커 제거');
    return;
  }

  if (e.button === 0) {
    if (state.mode === 'reference') {
      selectReferenceLayer(null);
      setStatus('이미지 레이어 선택 해제 — 이미지를 클릭하거나 레이어 목록에서 선택하세요.');
      return;
    }
    // 스테이트 할당 모드 우선 분기
    if (state.mode === 'state') {
      handleStateModeClick(x, y, e.shiftKey);
      return;
    }
    if (state.mode === 'region') {
      handleStrategicRegionModeClick(x, y, e.shiftKey);
      return;
    }
    if (state.mode === 'move') {
      if (e.shiftKey) beginProvinceMoveDrag(x, y);
      else selectProvinceForMove(x, y);
      return;
    }
    // 자동 분할 모드: 클릭한 픽셀 좌표만 기록 (실제 분할은 [분할] 버튼)
    if (state.mode === 'split') {
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
      state.splitClickedXY = [x, y];
      const [r, g, b] = getPixel(x, y);
      setStatus(`분할 대상 선택: (${x}, ${y}) RGB(${r}, ${g}, ${b}) — '분할' 버튼을 누르세요`);
      return;
    }
    // 인접 연결 모드: 두 번 클릭으로 From/To 선택
    if (state.mode === 'adjacency') {
      if (window.AdjMode && typeof window.AdjMode.handleClick === 'function') {
        window.AdjMode.handleClick(x, y);
      }
      return;
    }
    if (state.mode === 'heightmap') {
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
      if (state.tool === 'lasso') {
        if (!beginSupportLassoDrag(x, y)) beginSupportLassoDrawing(x, y);
        return;
      }
      if (state.tool === 'coast') {
        performHeightmapCoastSmooth(x, y);
        return;
      }
      if (e.shiftKey || state.tool === 'fill') {
        performHeightmapProvinceFill(x, y);
        return;
      }
      state.brushDown = true;
      state.activeStrokeKind = 'heightmap';
      ensureStrokeOrigBuffer();
      state.lastPaintX = x + 0.5;
      state.lastPaintY = y + 0.5;
      paintHeightmapBrush(x + 0.5, y + 0.5);
      flushHeightmapCanvasDirty();
      return;
    }
    if (state.mode === 'rivers') {
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
      if (state.tool === 'lasso') {
        if (!beginSupportLassoDrag(x, y)) beginSupportLassoDrawing(x, y);
        return;
      }
      if (e.shiftKey || state.tool === 'fill') {
        performRiversProvinceFill(x, y);
        return;
      }
      state.brushDown = true;
      state.activeStrokeKind = 'rivers';
      ensureStrokeOrigBuffer();
      state.lastPaintX = x;
      state.lastPaintY = y;
      paintRiverPixel(x, y);
      flushRiversCanvasDirty();
      return;
    }
    if (state.mode === 'supply') {
      if (e.shiftKey) {
        handleSupplyHubClick(x, y, true);
      } else {
        handleSupplyRailClick(x, y);
      }
      return;
    }
    if (state.mode === 'terrain') {
      if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
      if (state.tool === 'lasso') {
        if (!beginSupportLassoDrag(x, y)) beginSupportLassoDrawing(x, y);
        return;
      }
      const useFill = e.shiftKey || state.tool === 'fill';
      if (useFill) {
        performTerrainFloodFill(x, y);
        return;
      }
      state.brushDown = true;
      state.activeStrokeKind = 'terrain';
      state.strokeChanges = [];
      state.strokePixels = [];
      state.lastPaintX = x;
      state.lastPaintY = y;
      state.strokeLockTerrainIndex = (
        x >= 0 && y >= 0 && x < state.width && y < state.height
          ? getTerrainIndex(x, y) : null
      );
      paintTerrainPixel(x, y);
      flushTerrainCanvasDirty();
      return;
    }

    // 프로빈스 편집 모드: 도구 분기
    const useFill = e.shiftKey || state.tool === 'fill';
    if (useFill) {
      performFloodFill(x, y);
      return;
    }
    state.brushDown = true;
    state.activeStrokeKind = 'province';
    state.strokeChanges = [];
    state.strokePixels = [];
    state.lastPaintX = x;
    state.lastPaintY = y;

    // 시작 픽셀의 색을 스트로크 잠금색으로 설정.
    // 이후 드래그 동안 같은 색의 픽셀만 칠해진다 → 다른 프로빈스 침범 방지.
    if (x >= 0 && y >= 0 && x < state.width && y < state.height) {
      const start = getPixel(x, y);
      state.strokeLockRgb = [start[0], start[1], start[2]];
    } else {
      state.strokeLockRgb = null;
    }

    paintPixel(x, y);
    flushCanvasDirty();
  } else if (e.button === 2) {
    state.supplyRightRailIndex = null;
    // 우클릭: 시작 시점에는 아직 스포이드인지 팬인지 모른다.
    state.rightDown = true;
    state.rightDragMoved = false;
    state.rightStart = { x: e.clientX, y: e.clientY, panX: state.panX, panY: state.panY };
  }
}

let lastHoverPx = -2;
let lastHoverPy = -2;
let lastHoverMode = '';

function updateCursorReadout(px, py) {
  if (!state.brushDown &&
      px === lastHoverPx && py === lastHoverPy && state.mode === lastHoverMode) {
    return;
  }
  lastHoverPx = px;
  lastHoverPy = py;
  lastHoverMode = state.mode;

  if (px >= 0 && py >= 0 && px < state.width && py < state.height) {
    const off = (py * state.width + px) * 4;
    const buf = state.pixelBuf;
    const r = buf[off], g = buf[off + 1], b = buf[off + 2];
    if (state.mode === 'move') {
      const provinceId = provinceIdAtPixel(px, py);
      cursorInfoEl.textContent = provinceId === null
        ? `(${px}, ${py})  invalid (0,0,0)`
        : `(${px}, ${py})  프로빈스 ${provinceId}` +
          (state.provinceMoveSelectedIds.has(provinceId) ? ' · 선택됨' : '');
    } else if (state.mode === 'state' || state.mode === 'region') {
      const provinceId = provinceIdAtPixel(px, py) ?? undefined;
      const areaId = provinceId === undefined
        ? undefined
        : (state.mode === 'state'
          ? state.assignments.get(provinceId)
          : state.regionAssignments.get(provinceId));
      const areaLabel = state.mode === 'state' ? '스테이트' : '전략구역';
      cursorInfoEl.textContent = provinceId === undefined
        ? `(${px}, ${py})  등록되지 않은 프로빈스`
        : `(${px}, ${py})  프로빈스 ${provinceId} · ${areaLabel} ${areaId ?? '미할당'}`;
    } else if (state.mode === 'heightmap' && state.heightmapEditable) {
      const value = getHeightmapValue(px, py);
      cursorInfoEl.textContent =
        `(${px}, ${py})  높이 ${value} / ${(value / 10).toFixed(1)}`;
    } else if (state.mode === 'rivers' && state.riversEditable) {
      const index = getRiverIndex(px, py);
      cursorInfoEl.textContent = `(${px}, ${py})  rivers.bmp #${index}`;
    } else if (state.mode === 'terrain' && state.terrainEditable) {
      const terrainIndex = getTerrainIndex(px, py);
      cursorInfoEl.textContent =
        `(${px}, ${py})  지형 #${terrainIndex} / 맵 RGB(${r}, ${g}, ${b})`;
    } else if (state.mode === 'supply' && state.supplyEditable) {
      const provinceId = provinceIdAtPixel(px, py);
      cursorInfoEl.textContent = provinceId === null
        ? `(${px}, ${py})  등록되지 않은 프로빈스`
        : `(${px}, ${py})  프로빈스 ${provinceId} · 보급망 편집`;
    } else {
      cursorInfoEl.textContent = `(${px}, ${py})  RGB(${r}, ${g}, ${b})`;
    }
  } else if (cursorInfoEl.textContent !== '-') {
    cursorInfoEl.textContent = '-';
  }
}

function onMouseMove(e) {
  if (!state.loaded) return;

  if (state.referenceTransform) {
    updateReferenceTransform(e.clientX, e.clientY);
    return;
  }

  if (state.rightDown) {
    // 일정 거리 이상 움직이면 팬 모드로 전환
    const dx = e.clientX - state.rightStart.x;
    const dy = e.clientY - state.rightStart.y;
    if (state.rightDragMoved || dx * dx + dy * dy > 16) {
      state.rightDragMoved = true;
      state.panX = state.rightStart.panX + dx;
      state.panY = state.rightStart.panY + dy;
      applyTransform();
    }
    return;
  }

  // 커서 정보 + Delete 키 동작용 좌표 추적
  const [px, py] = screenToPixel(e.clientX, e.clientY);
  if (state.supportLassoDrawing) {
    appendSupportLassoPoint(px, py);
    return;
  }
  if (state.supportLassoDrag) {
    updateSupportLassoDrag(px, py);
    return;
  }
  if (state.provinceMoveDrag) {
    updateProvinceMoveDrag(px, py);
    return;
  }
  state.lastCursorXY = [px, py];
  if (state.mode === 'heightmap') {
    updateSupportBrushPreview(e.clientX, e.clientY);
  }

  if (state.brushDown && px >= 0 && py >= 0 && px < state.width && py < state.height) {
    if (state.activeStrokeKind === 'heightmap') {
      const tx = px + 0.5, ty = py + 0.5;
      if (tx !== state.lastPaintX || ty !== state.lastPaintY) {
        paintHeightmapLine(state.lastPaintX, state.lastPaintY, tx, ty);
        state.lastPaintX = tx;
        state.lastPaintY = ty;
        flushHeightmapCanvasDirty();
      }
    } else if (px !== state.lastPaintX || py !== state.lastPaintY) {
      if (state.activeStrokeKind === 'rivers') {
        if (state.currentRiverIndex === 'erase' || Number(state.currentRiverIndex) >= 3) {
          paintRiverOrthogonalLine(state.lastPaintX, state.lastPaintY, px, py);
          flushRiversCanvasDirty();
        }
      } else if (state.activeStrokeKind === 'terrain') {
        paintTerrainLine(state.lastPaintX, state.lastPaintY, px, py);
        flushTerrainCanvasDirty();
      } else {
        paintLine(state.lastPaintX, state.lastPaintY, px, py);
        flushCanvasDirty();
      }
      state.lastPaintX = px;
      state.lastPaintY = py;
    }
    lastHoverPx = -2;
  }
  updateCursorReadout(px, py);
}

async function onMouseUp(e) {
  if (!state.loaded) return;

  if (e.button === 0 && state.supportLassoDrawing) {
    finishSupportLassoDrawing();
    return;
  }

  if (e.button === 0 && state.supportLassoDrag) {
    await finishSupportLassoDrag();
    return;
  }

  if (e.button === 0 && state.provinceMoveDrag) {
    await finishProvinceMoveDrag();
    return;
  }

  if (e.button === 0 && state.referenceTransform) {
    const layer = getReferenceLayer(state.referenceTransform.layerId);
    state.referenceTransform = null;
    renderReferenceLayerList();
    if (layer) {
      setStatus(
        `이미지 변형: ${layer.name} / ${Math.round(layer.width)}×${Math.round(layer.height)}px / ${Math.round(layer.rotation)}°`,
      );
    }
    return;
  }

  if (e.button === 0 && state.brushDown) {
    state.brushDown = false;
    const strokeKind = state.activeStrokeKind || 'province';
    state.activeStrokeKind = null;
    if (strokeKind === 'heightmap' || strokeKind === 'rivers') {
      const count = strokeOrigIndices.length;
      if (count > 0 && strokeOrigValues) {
        const oldChanges = new Array(count);
        const newChanges = new Array(count);
        const w = state.width;
        const srcBuf = strokeKind === 'heightmap'
          ? state.heightmapValueBuf
          : state.riversIndexBuf;
        for (let i = 0; i < count; i++) {
          const offset = strokeOrigIndices[i];
          const oldValue = strokeOrigValues[offset];
          strokeOrigValues[offset] = -1;
          const x = offset % w;
          const y = (offset / w) | 0;
          const newValue = srcBuf[offset];
          oldChanges[i] = [x, y, oldValue];
          newChanges[i] = [x, y, newValue];
        }
        strokeOrigIndices.length = 0;
        state.undoStack.push({ kind: strokeKind, changes: oldChanges });
        state.redoStack = [];
        updateUndoButtons();
        if (strokeKind === 'heightmap') markWorldNormalStale();
        try {
          if (strokeKind === 'heightmap') {
            const result = await window.pywebview.api.apply_heightmap_changes(
              newChanges, state.protectLakes, state.protectSea,
            );
            if (!result || !result.ok) {
              throw new Error(result ? result.error : 'unknown');
            }
            setStatus(`높이맵 브러시: ${newChanges.length}픽셀 변경`);
          } else {
            await window.pywebview.api.apply_rivers_changes(newChanges);
            setStatus(`강 편집: ${newChanges.length}픽셀 변경 · 저장 전 규칙 검사를 권장합니다.`);
          }
        } catch (err) {
          console.error(`${strokeKind} backend sync failed`, err);
          setStatus(`${strokeKind} 변경을 백엔드에 반영하지 못했습니다.`);
        }
      } else {
        strokeOrigIndices.length = 0;
      }
      return;
    }
    const wasLocked = state.strokeLockRgb;
    // 스트로크 종료 → 잠금 해제 (다음 마우스 다운에서 새로 설정됨)
    state.strokeLockRgb = null;
    state.strokeLockTerrainIndex = null;

    if (state.strokeChanges.length > 0) {
      // Undo 스택에 한 스트로크로 push
      state.undoStack.push({ kind: strokeKind, changes: state.strokeChanges });
      state.redoStack = [];
      // 백엔드에도 반영
      try {
        if (strokeKind === 'terrain') {
          await window.pywebview.api.apply_terrain_stroke(
            state.strokePixels,
            state.currentTerrainIndex,
          );
        } else {
          const oldRgbs = state.strokeChanges.map(c => [c[2], c[3], c[4]]);
          await window.pywebview.api.apply_stroke(
            state.strokePixels,
            state.currentRgb,
            state.protectLakes,
            state.protectSea,
            oldRgbs,
          );
        }
      } catch (err) {
        console.error('stroke backend sync failed', err);
      }
      updateUndoButtons();
      if (strokeKind === 'province') {
        markProvinceBordersDirty(state.strokePixels);
        scanXcrossingsNear(state.strokePixels);
      } else {
        setStatus(`지형 브러시: ${state.strokeChanges.length} 픽셀 변경`);
      }
    } else if (wasLocked && strokeKind === 'province') {
      // 변경된 픽셀이 0이면서 잠금이 있었다 = 시작 픽셀이 보호 대상이었거나
      // 새 색이 잠금색과 같았던 경우. 사용자에게 알려준다.
      const key = rgbKey(wasLocked[0], wasLocked[1], wasLocked[2]);
      if (state.protectLakes && state.lakeRgbSet.has(key)) {
        setStatus('호수 보호 토글에 의해 차단됨 (시작 픽셀이 호수)');
      } else if (state.protectSea && state.seaRgbSet.has(key)) {
        setStatus('바다 보호 토글에 의해 차단됨 (시작 픽셀이 바다)');
      }
    }
  } else if (e.button === 2 && state.rightDown) {
    state.rightDown = false;
    const railwayIndex = state.supplyRightRailIndex;
    state.supplyRightRailIndex = null;
    if (!state.rightDragMoved) {
      // 인접 모드: 짧은 우클릭 = 선택 취소
      if (state.mode === 'adjacency') {
        if (window.AdjMode && typeof window.AdjMode.cancel === 'function') {
          window.AdjMode.cancel();
        }
        return;
      }
      // 짧은 우클릭 → 스포이드 (다른 모드)
      const [x, y] = screenToPixel(e.clientX, e.clientY);
      if (state.mode === 'supply') {
        if (railwayIndex !== null) await changeSupplyRailLevel(railwayIndex, -1);
        else await handleSupplyHubClick(x, y);
        return;
      }
      if (state.mode === 'move') {
        deselectProvinceForMove(x, y);
        return;
      }
      if (state.mode === 'state' || state.mode === 'region') {
        await unassignAreaAtPixel(x, y, state.mode);
        return;
      }
      if (state.mode === 'terrain' && state.terrainEditable &&
          x >= 0 && y >= 0 && x < state.width && y < state.height) {
        selectTerrainIndex(getTerrainIndex(x, y), false);
        const entry = terrainPaletteEntry();
        setStatus(`지형 스포이드: #${state.currentTerrainIndex}${entry && entry.name ? ` ${entry.name}` : ''}`);
        return;
      }
      if (state.mode === 'heightmap' && state.heightmapEditable &&
          x >= 0 && y >= 0 && x < state.width && y < state.height) {
        const value = getHeightmapValue(x, y);
        $('#height-brush-value').value = String(value);
        updateHeightmapBrushReadout();
        setStatus(`높이맵 스포이드: ${value} / ${(value / 10).toFixed(1)}`);
        return;
      }
      if (state.mode === 'rivers' && state.riversEditable &&
          x >= 0 && y >= 0 && x < state.width && y < state.height) {
        const index = getRiverIndex(x, y);
        state.currentRiverIndex = index <= 11 ? index : 'erase';
        $('#river-palette-select').value = String(state.currentRiverIndex);
        setStatus(index <= 11 ? `강 스포이드: 팔레트 #${index}` : `강 스포이드: 지우개`);
        return;
      }
      const result = await window.pywebview.api.pick_color_at(x, y);
      if (result && result.ok) {
        state.currentRgb = result.rgb;
        updateCurrentColorLabel();
        if (result.province) {
          const p = result.province;
          setStatus(`스포이드: ID ${p.id} / ${p.type} / ${p.terrain} / 대륙 ${p.continent}`);
        } else {
          setStatus(`스포이드: 등록되지 않은 색상`);
        }
      }
    }
  }
}

function onContextMenu(e) {
  e.preventDefault(); // 우클릭 메뉴 차단
}

function onWheel(e) {
  if (e.target.closest('.map-panels')) return;
  if (!state.loaded) return;
  e.preventDefault();
  // 커서 위치 기준 줌 (캐시된 #canvas-area 기준 레이아웃 리플로우 0회)
  const rect = getCanvasAreaRect();
  const cx = e.clientX - rect.left - state.panX;
  const cy = e.clientY - rect.top - state.panY;
  const oldZoom = state.zoom;
  const factor = e.deltaY < 0 ? 1.2 : 1 / 1.2;
  let newZoom = oldZoom * factor;
  newZoom = Math.max(0.05, Math.min(64, newZoom));
  // 줌 변경 후에도 커서 아래 픽셀이 같은 위치에 오게 panX/Y 조정
  state.panX -= (cx / oldZoom) * (newZoom - oldZoom);
  state.panY -= (cy / oldZoom) * (newZoom - oldZoom);
  state.zoom = newZoom;
  applyTransform();
}

function onKeyDown(e) {
  if (e.ctrlKey && e.key.toLowerCase() === 's' &&
      !$('#state-history-dialog')?.classList.contains('hidden')) {
    e.preventDefault();
    saveStateHistoryEditor();
    return;
  }
  if (e.key === 'Escape' && !$('#state-history-dialog')?.classList.contains('hidden')) {
    closeStateHistoryEditor();
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && !$('#state-create-dialog')?.classList.contains('hidden')) {
    closeStateCreateDialog();
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && !$('#province-tool-menu')?.hidden) {
    setProvinceToolMenuOpen(false);
    e.preventDefault();
    return;
  }
  if (e.key === 'Escape' && !$('#support-editor-menu')?.hidden) {
    setSupportEditorMenuOpen(false);
    e.preventDefault();
    return;
  }
  if (!state.loaded) return;
  if (e.key === 'Escape' && state.tool === 'lasso' &&
      (state.supportLassoDrawing || state.supportLassoDrag ||
       state.supportLassoSelectedPixels.length)) {
    e.preventDefault();
    clearSupportLasso(true);
    canvas.style.cursor = 'crosshair';
    return;
  }
  if (e.ctrlKey && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    undo();
  } else if (e.ctrlKey && (e.key.toLowerCase() === 'y' ||
            (e.shiftKey && e.key.toLowerCase() === 'z'))) {
    e.preventDefault();
    redo();
  } else if (e.ctrlKey && e.key.toLowerCase() === 's') {
    e.preventDefault();
    onSaveClick();
  } else if (!e.ctrlKey && !e.altKey && !e.metaKey) {
    // 입력 필드에 포커스 있을 때는 단축키 무시
    const t = e.target;
    const isTyping = t && (
      t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' ||
      (t.isContentEditable === true)
    );
    if (isTyping) return;

    // 도구 단축키 (Ctrl/Alt/Meta 안 눌렸을 때만, 입력 중 아닐 때만)
    // 모드 전환은 툴바 탭 버튼만 사용 (숫자키는 입력 충돌 위험으로 제거).
    const k = e.key.toLowerCase();
    if ((e.key === '[' || e.key === ']') && state.mode === 'heightmap') {
      e.preventDefault();
      const input = $('#height-brush-size');
      const current = Math.max(1, Math.min(256, Number(input.value) || 32));
      const step = Math.max(1, Math.round(current * 0.1));
      input.value = String(Math.max(1, Math.min(256,
        current + (e.key === '[' ? -step : step),
      )));
      updateHeightmapBrushReadout();
      setStatus(`높이맵 브러시 크기: ${input.value}px  ([ / ])`);
    } else if (k === 'b' && ['province', 'terrain', 'heightmap', 'rivers'].includes(state.mode)) {
      e.preventDefault();
      setTool('brush');
    } else if (k === 'g' && ['province', 'terrain', 'heightmap', 'rivers'].includes(state.mode)) {
      e.preventDefault();
      setTool('fill');
    } else if (k === 'l' && ['terrain', 'heightmap', 'rivers'].includes(state.mode)) {
      e.preventDefault();
      setTool('lasso');
    } else if ((e.key === 'Delete' || e.key === 'Backspace') &&
               state.mode === 'reference' && state.selectedReferenceLayerId !== null) {
      e.preventDefault();
      deleteReferenceLayer(state.selectedReferenceLayerId);
    } else if (e.key === 'Escape' && state.mode === 'reference') {
      e.preventDefault();
      selectReferenceLayer(null);
      setStatus('이미지 레이어 선택 해제');
    } else if (e.key === 'Delete' && state.mode === 'province') {
      // 커서 위치 프로빈스를 인접 흡수(=삭제). 19000개 한도 관리용.
      e.preventDefault();
      deleteProvinceUnderCursor();
    }
  }
}

// 커서 위치를 항상 추적해 두면 Delete 키 동작이 자연스럽다.
state.lastCursorXY = null;

async function deleteProvinceUnderCursor() {
  if (!state.loaded) return;
  const xy = state.lastCursorXY;
  if (!xy) {
    setStatus('마우스 커서를 맵 위에 둔 상태에서 Delete 키를 눌러주세요.');
    return;
  }
  const [x, y] = xy;
  if (x < 0 || y < 0 || x >= state.width || y >= state.height) {
    return;
  }
  setStatus('인접 프로빈스로 흡수 중...');
  let r;
  try {
    r = await window.pywebview.api.delete_province_at(
      x, y, state.protectLakes, state.protectSea,
    );
  } catch (err) {
    console.error('delete_province_at failed', err);
    setStatus('삭제 호출 실패');
    return;
  }
  if (!r || !r.ok) {
    setStatus(`삭제 실패: ${r ? r.error : 'unknown'}`);
    return;
  }
  const changes = r.changedPixels || [];
  if (changes.length === 0) {
    setStatus(r.message || '변경된 픽셀이 없습니다.');
    return;
  }
  // 프론트 ImageData에 적용
  for (const c of changes) {
    setPixelRaw(c[0], c[1], c[5], c[6], c[7]);
  }
  flushCanvasDirty();
  markProvinceBordersDirty(changes);
  // Undo 스택 등록 (changes = [x,y,oR,oG,oB,nR,nG,nB] → 표준 5-튜플로 압축)
  state.undoStack.push({
    changes: changes.map(c => [c[0], c[1], c[2], c[3], c[4]]),
  });
  state.redoStack = [];
  updateUndoButtons();
  // 국소 X-crossing 검사 (경계가 바뀌었으니)
  scanXcrossingsNear(changes.map(c => [c[0], c[1]]));
  // 카운터 갱신
  refreshProvinceCount();
  victoryPointOverlay.reloadIfActive();
  const into = r.absorbedIntoProvinceId ?? '미배정';
  setStatus(`프로빈스 ID ${r.deletedProvinceId ?? '?'} → ID ${into}에 흡수됨 (${r.pixelCount}px)`);
}

// ---------- 프로빈스 수 카운터 ----------
async function refreshProvinceCount() {
  if (!state.loaded) return;
  try {
    const r = await window.pywebview.api.get_live_province_count();
    if (r && r.ok) {
      updateProvinceCountLabel(r.liveCount);
    }
  } catch (err) {
    console.warn('province count refresh failed', err);
  }
}

function updateProvinceCountLabel(count) {
  const valEl = $('#province-count-value');
  const wrapEl = $('#province-count-label');
  if (!valEl || !wrapEl) return;
  valEl.textContent = String(count);
  wrapEl.classList.remove('warn', 'danger');
  if (count > 20000) {
    wrapEl.classList.add('danger');
  } else if (count > 19000) {
    wrapEl.classList.add('warn');
  }
}

// ---------- Undo/Redo ----------
async function undo() {
  if (state.historyBusy || state.supplyMutationBusy || buildingEditor.busy) return;
  if (state.supportLassoDrawing || state.supportLassoDrag ||
      state.supportLassoSelectedPixels.length) clearSupportLasso();
  const stroke = state.undoStack.pop();
  if (!stroke) return;
  if (stroke.kind === 'buildings') {
    state.historyBusy = true;
    try {
      const result = await buildingEditor.restore(stroke.before);
      if (!result.ok) throw new Error(result.error);
      state.redoStack.push(stroke);
    } catch (error) { state.undoStack.push(stroke); setStatus(`건물 실행 취소 실패: ${error.message}`); }
    finally { state.historyBusy = false; updateUndoButtons(); }
    return;
  }
  if (stroke.kind === 'supply_hub_add' || stroke.kind === 'supply_hub_delete') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = stroke.kind === 'supply_hub_add'
        ? await window.pywebview.api.delete_supply_node(stroke.node.province)
        : await window.pywebview.api.insert_supply_node(stroke.index, stroke.node);
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.undoStack.push(stroke);
      setStatus(`보급 허브 실행취소 실패: ${result?.error || 'unknown'}`);
    } else if (stroke.kind === 'supply_hub_add') {
      const index = state.supplyNodes.findIndex(
        node => node.province === stroke.node.province,
      );
      if (index >= 0) state.supplyNodes.splice(index, 1);
      state.supplyTemporaryPoints.delete(stroke.node.province);
      state.redoStack.push(stroke);
      renderSupplyHubsOnly();
      setStatus(`보급 허브 추가 실행취소: 프로빈스 ${stroke.node.province}`);
    } else {
      state.supplyNodes.splice(stroke.index, 0, { ...stroke.node });
      state.supplyTemporaryPoints.set(stroke.node.province, [stroke.x, stroke.y]);
      state.redoStack.push(stroke);
      renderSupplyHubsOnly();
      setStatus(`보급 허브 삭제 실행취소: 프로빈스 ${stroke.node.province}`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_create') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.delete_supply_railway(stroke.index);
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.undoStack.push(stroke);
      setStatus(`철도 생성 실행취소 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways.splice(stroke.index, 1);
      removeSupplyRailWarnings(stroke.index);
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      state.redoStack.push(stroke);
      renderSupplyOverlay();
      setStatus(`철도 ${stroke.index + 1} 생성 실행취소`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_edit') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.replace_supply_railway(
        stroke.index, stroke.before,
      );
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.undoStack.push(stroke);
      setStatus(`철도 수정 실행취소 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways[stroke.index] = {
        level: stroke.before.level,
        provinces: [...stroke.before.provinces],
      };
      setSupplyRailWarnings(stroke.index, stroke.beforeWarnings);
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      state.redoStack.push(stroke);
      if (stroke.before.provinces.length === stroke.after.provinces.length &&
          stroke.before.provinces.every((p, i) => p === stroke.after.provinces[i])) {
        renderSupplyDraftAndSelectionOnly();
        updateSupplyRailLevelInPlace(stroke.index, stroke.before.level);
      } else {
        renderSupplyOverlay();
      }
      setStatus(`철도 ${stroke.index + 1} 수정 실행취소`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_delete') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.insert_supply_railway(
        stroke.index, stroke.railway,
      );
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.undoStack.push(stroke);
      setStatus(`철도 삭제 실행취소 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways.splice(stroke.index, 0, {
        level: stroke.railway.level,
        provinces: [...stroke.railway.provinces],
      });
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      insertSupplyRailWarnings(stroke.index, stroke.warnings || []);
      state.redoStack.push(stroke);
      renderSupplyOverlay();
      setStatus(`철도 ${stroke.index + 1} 삭제 실행취소`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'heightmap' || stroke.kind === 'rivers') {
    const redoChanges = [];
    for (const [x, y, value] of stroke.changes) {
      const current = stroke.kind === 'heightmap'
        ? getHeightmapValue(x, y)
        : getRiverIndex(x, y);
      redoChanges.push([x, y, current]);
      if (stroke.kind === 'heightmap') setHeightmapPixelRaw(x, y, value);
      else setRiverPixelRaw(x, y, value);
    }
    state.redoStack.push({ kind: stroke.kind, changes: redoChanges });
    if (stroke.kind === 'heightmap') {
      flushHeightmapCanvasDirty();
      markWorldNormalStale();
      syncHeightmapChangesToBackend(stroke.changes);
    } else {
      flushRiversCanvasDirty();
      syncRiversChangesToBackend(stroke.changes);
    }
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'terrain') {
    const redoChanges = [];
    for (const [x, y, terrainIndex] of stroke.changes) {
      redoChanges.push([x, y, getTerrainIndex(x, y)]);
      setTerrainPixelRaw(x, y, terrainIndex);
    }
    state.redoStack.push({ kind: 'terrain', changes: redoChanges });
    flushTerrainCanvasDirty();
    syncTerrainChangesToBackend(stroke.changes);
    updateUndoButtons();
    return;
  }
  const redoChanges = [];
  for (const [x, y, r, g, b] of stroke.changes) {
    const cur = getPixel(x, y);
    redoChanges.push([x, y, cur[0], cur[1], cur[2]]);
    setPixelRaw(x, y, r, g, b);
  }
  const provinceHistoryKind = stroke.kind === 'province_move'
    ? 'province_move' : 'province';
  state.redoStack.push({ kind: provinceHistoryKind, changes: redoChanges });
  flushCanvasDirty();
  await syncPixelGroupToBackend(stroke.changes);
  state.stateImageDirty = true;
  state.regionImageDirty = true;
  state.protectOverlayDirty = true;
  invalidateSupplyCentroids();
  state.supplySelectionKey = '';
  if (provinceHistoryKind === 'province_move') renderProvinceMoveSelection();
  updateUndoButtons();
  markProvinceBordersDirty(stroke.changes);
  // 마커 갱신
  scanXcrossingsNear(stroke.changes.map(c => [c[0], c[1]]));
}

async function redo() {
  if (state.historyBusy || state.supplyMutationBusy || buildingEditor.busy) return;
  if (state.supportLassoDrawing || state.supportLassoDrag ||
      state.supportLassoSelectedPixels.length) clearSupportLasso();
  const stroke = state.redoStack.pop();
  if (!stroke) return;
  if (stroke.kind === 'buildings') {
    state.historyBusy = true;
    try {
      const result = await buildingEditor.restore(stroke.after);
      if (!result.ok) throw new Error(result.error);
      state.undoStack.push(stroke);
    } catch (error) { state.redoStack.push(stroke); setStatus(`건물 다시 실행 실패: ${error.message}`); }
    finally { state.historyBusy = false; updateUndoButtons(); }
    return;
  }
  if (stroke.kind === 'supply_hub_add' || stroke.kind === 'supply_hub_delete') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = stroke.kind === 'supply_hub_add'
        ? await window.pywebview.api.add_supply_node(stroke.node.province)
        : await window.pywebview.api.delete_supply_node(stroke.node.province);
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.redoStack.push(stroke);
      setStatus(`보급 허브 다시실행 실패: ${result?.error || 'unknown'}`);
    } else if (stroke.kind === 'supply_hub_add') {
      state.supplyNodes.push({ ...stroke.node });
      state.supplyTemporaryPoints.set(stroke.node.province, [stroke.x, stroke.y]);
      state.undoStack.push(stroke);
      renderSupplyHubsOnly();
      setStatus(`보급 허브 추가 다시실행: 프로빈스 ${stroke.node.province}`);
    } else {
      const index = state.supplyNodes.findIndex(
        node => node.province === stroke.node.province,
      );
      if (index >= 0) state.supplyNodes.splice(index, 1);
      state.supplyTemporaryPoints.delete(stroke.node.province);
      state.undoStack.push(stroke);
      renderSupplyHubsOnly();
      setStatus(`보급 허브 삭제 다시실행: 프로빈스 ${stroke.node.province}`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_create') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.insert_supply_railway(
        stroke.index, stroke.railway,
      );
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.redoStack.push(stroke);
      setStatus(`철도 생성 다시실행 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways.splice(stroke.index, 0, {
        level: stroke.railway.level,
        provinces: [...stroke.railway.provinces],
      });
      insertSupplyRailWarnings(stroke.index, stroke.warnings || []);
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      state.undoStack.push(stroke);
      renderSupplyOverlay();
      setStatus(`철도 ${stroke.index + 1} 생성 다시실행`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_edit') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.replace_supply_railway(
        stroke.index, stroke.after,
      );
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.redoStack.push(stroke);
      setStatus(`철도 수정 다시실행 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways[stroke.index] = {
        level: stroke.after.level,
        provinces: [...stroke.after.provinces],
      };
      setSupplyRailWarnings(stroke.index, stroke.afterWarnings);
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      state.undoStack.push(stroke);
      if (stroke.before.provinces.length === stroke.after.provinces.length &&
          stroke.before.provinces.every((p, i) => p === stroke.after.provinces[i])) {
        renderSupplyDraftAndSelectionOnly();
        updateSupplyRailLevelInPlace(stroke.index, stroke.after.level);
      } else {
        renderSupplyOverlay();
      }
      setStatus(`철도 ${stroke.index + 1} 수정 다시실행`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'supply_rail_delete') {
    state.historyBusy = true;
    updateUndoButtons();
    let result;
    try {
      result = await window.pywebview.api.delete_supply_railway(stroke.index);
    } catch (error) {
      result = { ok: false, error: String(error) };
    }
    if (!result || !result.ok) {
      state.redoStack.push(stroke);
      setStatus(`철도 삭제 다시실행 실패: ${result?.error || 'unknown'}`);
    } else {
      state.railways.splice(stroke.index, 1);
      removeSupplyRailWarnings(stroke.index);
      state.supplyEditingRailIndex = null;
      state.supplyRailDraft = [];
      state.undoStack.push(stroke);
      renderSupplyOverlay();
      setStatus(`철도 ${stroke.index + 1} 삭제 다시실행`);
    }
    state.historyBusy = false;
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'heightmap' || stroke.kind === 'rivers') {
    const undoChanges = [];
    for (const [x, y, value] of stroke.changes) {
      const current = stroke.kind === 'heightmap'
        ? getHeightmapValue(x, y)
        : getRiverIndex(x, y);
      undoChanges.push([x, y, current]);
      if (stroke.kind === 'heightmap') setHeightmapPixelRaw(x, y, value);
      else setRiverPixelRaw(x, y, value);
    }
    state.undoStack.push({ kind: stroke.kind, changes: undoChanges });
    if (stroke.kind === 'heightmap') {
      flushHeightmapCanvasDirty();
      markWorldNormalStale();
      syncHeightmapChangesToBackend(stroke.changes);
    } else {
      flushRiversCanvasDirty();
      syncRiversChangesToBackend(stroke.changes);
    }
    updateUndoButtons();
    return;
  }
  if (stroke.kind === 'terrain') {
    const undoChanges = [];
    for (const [x, y, terrainIndex] of stroke.changes) {
      undoChanges.push([x, y, getTerrainIndex(x, y)]);
      setTerrainPixelRaw(x, y, terrainIndex);
    }
    state.undoStack.push({ kind: 'terrain', changes: undoChanges });
    flushTerrainCanvasDirty();
    syncTerrainChangesToBackend(stroke.changes);
    updateUndoButtons();
    return;
  }
  const undoChanges = [];
  for (const [x, y, r, g, b] of stroke.changes) {
    const cur = getPixel(x, y);
    undoChanges.push([x, y, cur[0], cur[1], cur[2]]);
    setPixelRaw(x, y, r, g, b);
  }
  const provinceHistoryKind = stroke.kind === 'province_move'
    ? 'province_move' : 'province';
  state.undoStack.push({ kind: provinceHistoryKind, changes: undoChanges });
  flushCanvasDirty();
  await syncPixelGroupToBackend(stroke.changes);
  state.stateImageDirty = true;
  state.regionImageDirty = true;
  state.protectOverlayDirty = true;
  invalidateSupplyCentroids();
  state.supplySelectionKey = '';
  if (provinceHistoryKind === 'province_move') renderProvinceMoveSelection();
  updateUndoButtons();
  markProvinceBordersDirty(stroke.changes);
  scanXcrossingsNear(stroke.changes.map(c => [c[0], c[1]]));
}

async function syncTerrainChangesToBackend(changes) {
  try {
    await window.pywebview.api.apply_terrain_changes(
      changes.map(change => [change[0], change[1], change[2]]),
    );
  } catch (err) {
    console.error('terrain undo/redo backend sync failed', err);
  }
}

async function syncHeightmapChangesToBackend(changes) {
  try {
    await window.pywebview.api.apply_heightmap_changes(changes);
  } catch (err) {
    console.error('heightmap undo/redo backend sync failed', err);
  }
}

async function syncRiversChangesToBackend(changes) {
  try {
    await window.pywebview.api.apply_rivers_changes(changes);
  } catch (err) {
    console.error('rivers undo/redo backend sync failed', err);
  }
}

async function syncPixelGroupToBackend(changes) {
  if (!changes || changes.length === 0) return;
  if (typeof window.pywebview.api.apply_province_changes === 'function') {
    try {
      await window.pywebview.api.apply_province_changes(changes);
      return;
    } catch (err) {
      console.error('undo/redo batch backend sync failed', err);
      return;
    }
  }
  const byColor = new Map();
  for (const [x, y, r, g, b] of changes) {
    const k = rgbKey(r, g, b);
    if (!byColor.has(k)) byColor.set(k, { rgb: [r, g, b], pixels: [] });
    byColor.get(k).pixels.push([x, y]);
  }
  for (const { rgb, pixels } of byColor.values()) {
    try {
      await window.pywebview.api.apply_stroke(pixels, rgb, false, false, null, false);
    } catch (err) {
      console.error('undo/redo backend sync failed', err);
    }
  }
}

function updateUndoButtons() {
  $('#btn-undo').disabled = state.historyBusy || state.undoStack.length === 0;
  $('#btn-redo').disabled = state.historyBusy || state.redoStack.length === 0;
}

// ---------- 초기 로드 ----------
async function onOpenClick() {
  if (buildingEditor.busy) return;
  if (buildingEditor.dirty && !(await buildingEditor.save())) return;
  setStatus('폴더 선택 중...');
  const result = await window.pywebview.api.pick_map_folder();
  if (!result || !result.ok) {
    if (result && result.cancelled) {
      setStatus('취소됨');
      return;
    }
    setStatus(`로드 실패: ${result ? result.error : 'unknown'}`);
    return;
  }
  await applyLoadedMap(result);
}

async function applyLoadedMap(result) {
  buildingEditor.reset();
  victoryPointOverlay.reset();
  provinceSearch.clear();
  state.loaded = false;
  impassableOverlay.invalidate();
  impassableOverlay.schedule();
  provinceIdOverlay.invalidate();
  provinceIdOverlay.schedule();
  countryOverlay.invalidate();
  countryOverlay.schedule();
  clearReferenceLayers();
  state.width = result.width;
  state.height = result.height;
  state.states = result.states || [];
  state.stateCategoryNames = result.stateCategoryNames || [];
  state.resourceNames = result.resourceNames || [];
  state.regions = result.regions || [];
  state.continents = result.continents || [];
  state.terrainEditable = Boolean(result.terrainEditable);
  state.terrainPalette = result.terrainPalette || [];
  state.heightmapEditable = Boolean(result.heightmapEditable);
  state.worldNormalAvailable = Boolean(result.worldNormalAvailable);
  state.worldNormalStale = Boolean(result.worldNormalStale);
  state.riversEditable = Boolean(result.riversEditable);
  state.supplyEditable = Boolean(result.supplyEditable);
  state.supplyNodes = (result.supplyNodes || []).map(node => ({
    level: Number(node.level), province: Number(node.province),
  }));
  state.railways = (result.railways || []).map(railway => ({
    level: Number(railway.level),
    provinces: (railway.provinces || []).map(Number),
  }));
  invalidateSupplyCentroids();
  resetSupplySvgCache();
  state.supplyTemporaryPoints = new Map();
  state.supplyRailDraft = [];
  state.supplyRailAnchor = null;
  state.supplyRightRailIndex = null;
  state.supplyEditingRailIndex = null;
  state.supplyWarnings = [];
  state.supplyWarningsLoaded = false;
  state.supplyMutationBusy = false;

  state.lakeRgbSet = new Set((result.lakeRgbs || []).map(([r, g, b]) => rgbKey(r, g, b)));
  state.seaRgbSet = new Set((result.seaRgbs || []).map(([r, g, b]) => rgbKey(r, g, b)));
  invalidateWaterRgbBitsets();
  releaseStrokeOrigBuffer();
  invalidateCanvasAreaRect();

  // 스테이트 색상/매핑 룩업 테이블
  state.countryColors = new Map(Object.entries(result.countryColors || {}));
  countryOverlay.invalidate();
  state.stateById = new Map();
  for (const s of state.states) {
    state.stateById.set(s.id, s);
  }
  state.regionById = new Map();
  for (const region of state.regions) {
    state.regionById.set(region.id, region);
  }
  state.rgbToProvinceId = new Map();
  state.provinceRgbById = new Map();
  for (const [rgbArr, pid] of (result.provinceRgbToId || [])) {
    state.rgbToProvinceId.set(`${rgbArr[0]},${rgbArr[1]},${rgbArr[2]}`, pid);
    state.provinceRgbById.set(pid, [rgbArr[0], rgbArr[1], rgbArr[2]]);
  }
  state.assignments = new Map();
  for (const [pid, sid] of (result.assignments || [])) {
    state.assignments.set(pid, sid);
  }
  state.regionAssignments = new Map();
  for (const [provinceId, regionId] of (result.regionAssignments || [])) {
    state.regionAssignments.set(provinceId, regionId);
  }
  state.selectedStateId = null;
  state.loadedStatePropertiesId = null;
  state.statePropertiesBusy = false;
  state.stateHistoryEditorId = null;
  state.stateHistoryBusy = false;
  $('#state-history-dialog').classList.add('hidden');
  state.selectedRegionId = null;
  state.stateImageData = null;
  state.stateImageDirty = true;
  state.regionImageDirty = true;
  state.stateBorderImageData = null;
  state.stateBordersDirty = true;
  state.regionImageData = null;
  clearStatePropertiesEditor();

  canvas.width = state.width;
  canvas.height = state.height;
  releaseCanvasSurface(overlayCanvas);
  releaseCanvasSurface(protectCanvas);
  releaseHeightmapLayerSurface();
  releaseCanvasSurface(riversLayerCanvas);
  releaseCanvasSurface(terrainLayerCanvas);
  supplySvg.setAttribute('width', String(state.width));
  supplySvg.setAttribute('height', String(state.height));
  releaseSupplySelectionSurface();
  releaseCanvasSurface(provinceMoveHoleCanvas);
  releaseCanvasSurface(provinceMoveCanvas);
  releaseCanvasSurface(supportLassoCanvas);
  state.provinceMoveSelectedIds = new Set();
  state.provinceMoveSelectedPixels = new Uint32Array(0);
  state.provinceMoveBounds = null;
  state.provinceMoveDrag = null;
  state.supportLassoMode = null;
  state.supportLassoPoints = [];
  state.supportLassoSelectedPixels = new Uint32Array(0);
  state.supportLassoBounds = null;
  state.supportLassoDrawing = false;
  state.supportLassoDrag = null;
  selectionOverlayMaskDirty = true;
  scheduleSelectionOverlayRender();

  // 프로빈스 본체 + 보조 레이어 이미지들을 병렬 디코딩
  const provincesImagePromise = loadImageElement(result.imageDataUrl);
  const heightmapTask = loadHeightmapEditorData(result.heightmapImageDataUrl).catch(error => {
    console.warn('heightmap editor data load failed', error);
    state.heightmapEditable = false;
    state.heightmapImageData = null;
    state.heightmapPixelBuf = null;
    state.heightmapValueBuf = null;
  });
  const riversTask = loadRiversEditorData(
    result.riversIndexDataUrl,
    result.riversPalette || [],
  ).catch(async error => {
    console.warn('rivers editor data load failed', error);
    state.riversEditable = false;
    state.riversImageData = null;
    state.riversPixelBuf = null;
    state.riversFullImageData = null;
    state.riversFullPixelBuf = null;
    state.riversIndexBuf = null;
    if (result.riversImageDataUrl) {
      const fallbackImg = await loadImageElement(result.riversImageDataUrl).catch(() => null);
      if (fallbackImg) {
        const tmp = document.createElement('canvas');
        tmp.width = state.width;
        tmp.height = state.height;
        const tmpCtx = tmp.getContext('2d', { willReadFrequently: true });
        tmpCtx.imageSmoothingEnabled = false;
        tmpCtx.drawImage(fallbackImg, 0, 0);
        releaseDecodedImage(fallbackImg);
        state.riversImageData = tmpCtx.getImageData(0, 0, state.width, state.height);
        state.riversPixelBuf = state.riversImageData.data;
        tmp.width = 1;
        tmp.height = 1;
      }
    }
  });
  const terrainTask = loadTerrainEditorData(
    result.terrainImageDataUrl,
    result.terrainIndexDataUrl,
  ).catch(error => {
    console.warn('terrain editor data load failed', error);
    state.terrainEditable = false;
  });

  const [provincesImage] = await Promise.all([
    provincesImagePromise,
    heightmapTask,
    riversTask,
    terrainTask,
  ]);
  state.terrainEditable = Boolean(
    state.terrainEditable &&
    state.terrainImageData &&
    state.terrainIndexBuf &&
    state.terrainPalette.length === 256
  );
  state.heightmapEditable = Boolean(
    state.heightmapEditable && state.heightmapValueBuf
  );
  state.riversEditable = Boolean(
    state.riversEditable && state.riversImageData && state.riversIndexBuf
  );

  const terrainSelect = $('#terrain-palette-select');
  terrainSelect.innerHTML = state.terrainPalette.map(entry => {
    const name = entry.name ? ` — ${entry.name}` : '';
    const used = entry.used ? ' •' : '';
    return `<option value="${entry.index}">#${entry.index}${name}${used}</option>`;
  }).join('');
  const firstTerrain = state.terrainPalette.find(entry => entry.used) ||
                       state.terrainPalette[0];
  state.currentTerrainIndex = firstTerrain ? firstTerrain.index : 0;
  terrainSelect.value = String(state.currentTerrainIndex);
  terrainSelect.disabled = !state.terrainEditable;
  $('#tab-terrain').disabled = !state.terrainEditable;
  $('#tab-terrain').title = state.terrainEditable
    ? 'terrain.bmp 편집'
    : '8비트 인덱스 terrain.bmp가 필요합니다.';
  updateTerrainPaletteLabel();
  renderTerrainPaletteGrid();

  const heightmapTab = $('#tab-heightmap');
  heightmapTab.disabled = !state.heightmapEditable;
  heightmapTab.title = state.heightmapEditable
    ? 'heightmap.bmp 편집'
    : '같은 크기의 8비트 그레이스케일 heightmap.bmp가 필요합니다.';
  const heightmapHint = heightmapTab.querySelector('small');
  if (heightmapHint) {
    heightmapHint.textContent = state.heightmapEditable
      ? 'heightmap.bmp · 크기·강도 브러시'
      : 'heightmap.bmp · 사용할 수 없음';
  }
  refreshWorldNormalAction();
  const riversTab = $('#tab-rivers');
  riversTab.disabled = !state.riversEditable;
  riversTab.title = state.riversEditable
    ? 'rivers.bmp 편집'
    : '같은 크기의 8비트 인덱스 rivers.bmp가 필요합니다.';
  const riversHint = riversTab.querySelector('small');
  if (riversHint) {
    riversHint.textContent = state.riversEditable
      ? 'rivers.bmp · 직교 1px·규칙 검사'
      : 'rivers.bmp · 사용할 수 없음';
  }
  const supplyTab = $('#tab-supply');
  supplyTab.disabled = !state.supplyEditable;
  supplyTab.title = state.supplyEditable
    ? 'supply_nodes.txt와 railways.txt 편집'
    : 'map/supply_nodes.txt와 map/railways.txt가 모두 필요합니다.';
  const supplyHint = supplyTab.querySelector('small');
  if (supplyHint) {
    supplyHint.textContent = state.supplyEditable
      ? `허브 ${state.supplyNodes.length} · 철도 ${state.railways.length}`
      : '보급망 파일을 사용할 수 없음';
  }
  refreshSupplyRailList();
  updateHeightmapBrushReadout();

  // 병렬 디코딩된 프로빈스 이미지 → ImageData 추출
  ctx.imageSmoothingEnabled = false;
  if (provincesImage) {
    ctx.drawImage(provincesImage, 0, 0);
    releaseDecodedImage(provincesImage);
  }
  state.imageData = ctx.getImageData(0, 0, state.width, state.height);
  state.pixelBuf = state.imageData.data;
  resetDirtyRect(dirtyRects.province);
  resetDirtyRect(dirtyRects.terrain);
  resetDirtyRect(dirtyRects.heightmap);
  resetDirtyRect(dirtyRects.rivers);
  state.provincePixelsRevision++;
  if (provincesImage && activeCountryFillRevision() === -1) {
    recordProvinceCanvasState();
  } else {
    state.mapCanvasBase.kind = null;
    state.mapCanvasBase.revision = -1;
    state.mapCanvasBase.countryFillRev = -1;
  }
  invalidatePixelProvinceIdBuffer();

  // 초기 줌: 캔버스 영역에 맞게 fit
  const wrap = $('#canvas-area');
  const fitX = wrap.clientWidth / state.width;
  const fitY = wrap.clientHeight / state.height;
  state.zoom = Math.min(fitX, fitY) * 0.95;
  state.panX = (wrap.clientWidth - state.width * state.zoom) / 2;
  state.panY = (wrap.clientHeight - state.height * state.zoom) / 2;
  applyTransform();

  $('#welcome').classList.add('hidden');
  state.loaded = true;
  victoryPointOverlay.mapLoaded();
  setMode('province');
  state.undoStack = [];
  state.redoStack = [];
  state.historyBusy = false;
  state.stateImageDirty = true;
  state.stateBorderImageData = null;
  state.stateBordersDirty = true;
  state.stateBorderFullDirty = true;
  state.stateBorderDirtyBounds = null;
  invalidateStateBorderColorCache();
  setXcrossings([]);  // 마커 초기화
  setOnePxMarkers([]);
  clearExclaveMarkers();
  // rivers/onepx 배지도 초기화
  const riversBadge = $('#rivers-status-badge');
  const fixBtn = $('#btn-fix-rivers');
  if (riversBadge) riversBadge.hidden = true;
  if (fixBtn) fixBtn.hidden = true;
  refreshProtectOverlay();
  state.provinceBordersDirty = true;
  state.provinceBorderDirtyBounds = null;
  refreshProvinceBorders();
  countryOverlay.schedule();
  provinceIdOverlay.schedule();
  impassableOverlay.schedule();
  updateUndoButtons();
  updateSelectedStateLabel();

  setStatus(`로드 완료: ${result.provinceCount}개 프로빈스 / ${result.width}×${result.height} / 스테이트 ${state.states.length}개`);
  // 카운터 초기 표시 (백엔드 병렬 로드 시 이미 계산된 경우 추가 IPC 호출 생략)
  if (typeof result.liveProvinceCount === 'number') {
    updateProvinceCountLabel(result.liveProvinceCount);
  } else {
    updateProvinceCountLabel(result.provinceCount);
    refreshProvinceCount();
  }
}

// ---------- 자동 분할 ----------
async function runAutoSplit() {
  if (!state.loaded) {
    setStatus('맵을 먼저 로드해주세요.');
    return;
  }
  if (!state.splitClickedXY) {
    setStatus('먼저 분할할 프로빈스를 클릭해주세요.');
    return;
  }
  const avgInput = $('#split-avg-input');
  const minInput = $('#split-min-input');
  const noiseInput = $('#split-noise-input');
  const avgPx = parseInt(avgInput.value, 10);
  if (!avgPx || avgPx < 1) {
    setStatus('평균 px는 1 이상이어야 합니다.');
    return;
  }
  let minPx = null;
  if (minInput.value && minInput.value.trim() !== '') {
    minPx = parseInt(minInput.value, 10);
    if (isNaN(minPx) || minPx < 0) minPx = null;
  }
  // 노이즈 강도: 슬라이더 값(0~100) → 0~1
  let noiseStrength = 0.5;
  if (noiseInput) {
    const v = parseInt(noiseInput.value, 10);
    if (!isNaN(v)) noiseStrength = Math.max(0, Math.min(1, v / 100));
  }

  const [x, y] = state.splitClickedXY;
  setStatus(`분할 중... (영역이 크면 1~3초 소요, 노이즈 ${Math.round(noiseStrength*100)}%)`);
  const r = await window.pywebview.api.split_province_at(
    x, y, avgPx, minPx, noiseStrength,
    state.protectLakes, state.protectSea,
  );
  if (!r || !r.ok) {
    setStatus(`분할 실패: ${r ? r.error : 'unknown'}`);
    if (r && r.blockedByProtection) {
      // 보호 차단은 alert 띄울 만큼은 아니지만 명확히 안내
      // (이미 setStatus로 충분)
    } else if (r && r.error) {
      alert(r.error);
    }
    return;
  }

  const changes = r.changedPixels || [];
  if (changes.length === 0) {
    setStatus(r.message || '변경된 픽셀이 없습니다.');
    return;
  }

  // 프론트엔드 ImageData에 적용
  for (const c of changes) {
    setPixelRaw(c[0], c[1], c[5], c[6], c[7]);
  }
  flushCanvasDirty();
  markProvinceBordersDirty(changes);
  state.stateImageDirty = true;

  // Undo 등록 (브러시 포맷)
  const undoChanges = changes.map(c => [c[0], c[1], c[2], c[3], c[4]]);
  state.undoStack.push({ changes: undoChanges });
  state.redoStack = [];
  updateUndoButtons();

  setStatus(
    `분할 완료: ${r.splitCount}개 조각 / 시드 ${r.seedCount} / ` +
    `병합 ${r.mergedCount} / 변경 ${changes.length} 픽셀 / 최소 ${r.minPixels}px`
  );

  // X-crossing 검사 (변경 영역만)
  const pixelsForScan = changes.map(c => [c[0], c[1]]);
  scanXcrossingsNear(pixelsForScan);
}

// ---------- BMP 덮어쓰기 ----------
async function onOverlayBmpClick() {
  if (!state.loaded) {
    setStatus('맵을 먼저 로드해주세요.');
    return;
  }
  const proceed = confirm(
    '외부 BMP를 불러와 현재 맵에 덮어씁니다.\n' +
    '이 작업은 "한 번의 큰 붓질"로 기록되어 Ctrl+Z로 되돌릴 수 있습니다.\n' +
    '계속할까요?'
  );
  if (!proceed) return;

  setStatus('BMP 선택 다이얼로그 열림...');
  const r = await window.pywebview.api.pick_overlay_bmp();
  if (!r) {
    setStatus('덮어쓰기 실패');
    return;
  }
  if (r.cancelled) {
    setStatus('취소됨');
    return;
  }
  if (!r.ok) {
    setStatus(`덮어쓰기 실패: ${r.error}`);
    alert(r.error);
    return;
  }
  if (r.changedCount === 0) {
    setStatus('차이 없음 — 동일한 BMP입니다.');
    return;
  }

  // changes: [[x, y, oR, oG, oB, nR, nG, nB], ...]
  // 프론트엔드 ImageData에 적용
  for (const c of r.changes) {
    setPixelRaw(c[0], c[1], c[5], c[6], c[7]);
  }
  flushCanvas();
  markProvinceBordersDirty(r.changes);
  state.stateImageDirty = true;

  // Undo 스택에 한 번에 등록 (브러시와 같은 [x,y,oR,oG,oB] 포맷)
  const undoChanges = r.changes.map(c => [c[0], c[1], c[2], c[3], c[4]]);
  state.undoStack.push({ changes: undoChanges });
  state.redoStack = [];
  updateUndoButtons();

  // 새로 등장한 RGB의 set을 룩업에 추가 (저장하기 전엔 ID가 없으므로 미할당으로 표시됨)
  // (특별히 추가 작업 안 해도 다음 저장 시 새 프로빈스로 식별됨)

  // 보호 오버레이 갱신 (BMP 변경으로 보호 RGB 위치도 바뀜)
  refreshProtectOverlay();

  // X-crossing 전체 스캔 권장 (변경 영역이 매우 클 수 있음)
  setStatus(`BMP 덮어씀: ${r.changedCount} 픽셀 변경 / X 검사 진행 중...`);
  await scanXcrossingsAll();
}

// ---------- 새 색상 ----------
async function onPickColorClick() {
  const r = await window.pywebview.api.pick_new_color();
  if (r && r.ok) {
    state.currentRgb = r.rgb;
    updateCurrentColorLabel();
    setStatus(`새 색상 발급: ${rgbToHex(r.rgb).toUpperCase()}`);
  }
}

function openStateCreateDialog() {
  if (!state.loaded) {
    setStatus('맵을 먼저 열어주세요.');
    return;
  }
  setSupportEditorMenuOpen(false);
  const dialog = $('#state-create-dialog');
  const input = $('#state-create-name');
  input.value = '';
  dialog.classList.remove('hidden');
  setTimeout(() => input.focus(), 0);
}

function closeStateCreateDialog() {
  $('#state-create-dialog').classList.add('hidden');
}

async function confirmStateCreate() {
  if (state.stateCreateBusy) return;
  const input = $('#state-create-name');
  const name = input.value.trim();
  if (!name) {
    setStatus('새 스테이트 파일명을 입력해주세요.');
    input.focus();
    return;
  }
  const confirmButton = $('#btn-state-create-confirm');
  state.stateCreateBusy = true;
  confirmButton.disabled = true;
  let result;
  try {
    result = await window.pywebview.api.create_state(name, state.selectedStateId);
  } catch (error) {
    setStatus(`새 스테이트 생성 실패: ${error && error.message ? error.message : error}`);
    state.stateCreateBusy = false;
    confirmButton.disabled = false;
    return;
  }
  if (!result || !result.ok) {
    setStatus(`새 스테이트 생성 실패: ${result ? result.error : 'unknown'}`);
    state.stateCreateBusy = false;
    confirmButton.disabled = false;
    return;
  }
  const created = result.state;
  state.states.push(created);
  state.states.sort((a, b) => a.id - b.id);
  state.stateById.set(created.id, created);
  state.selectedStateId = created.id;
  state.stateImageDirty = true;
  markStateBordersDirty();
  state.stateCreateBusy = false;
  confirmButton.disabled = false;
  closeStateCreateDialog();
  setMode('state');
  updateSelectedStateLabel();
  setStatus(`새 스테이트 ID ${created.id} 파일 생성 · Shift+좌클릭으로 프로빈스를 할당한 뒤 전체 저장하세요.`);
}

// ---------- 저장 ----------
async function onSaveClick() {
  if (!state.loaded) return;
  if (buildingEditor.busy || state.historyBusy) return;
  setStatus('저장 미리보기 분석 중...');
  const preview = await window.pywebview.api.preview_save();
  if (!preview || !preview.ok) {
    setStatus(`저장 실패: ${preview ? preview.error : 'unknown'}`);
    return;
  }
  state.newProvincesPreview = preview.newProvinces || [];

  // 다이얼로그 채우기
  const supportFiles = [];
  if (preview.buildingsDirty) supportFiles.push('buildings.txt');
  if (preview.terrainDirty) supportFiles.push('terrain.bmp');
  if (preview.heightmapDirty) supportFiles.push('heightmap.bmp');
  if (preview.riversDirty) supportFiles.push('rivers.bmp');
  if (preview.supplyDirty) supportFiles.push('supply_nodes.txt·railways.txt');
  const supportSummary = supportFiles.length
    ? ` 지원 맵 ${supportFiles.join(', ')}도 함께 저장됩니다.`
    : '';
  const summary = `새 프로빈스 ${preview.newProvinces.length}개 추가, 사라진 프로빈스 ${preview.removedProvinces.length}개. 기존 프로빈스의 스테이트 매핑은 [스테이트 할당] 탭에서 미리 지정한 내용이 사용됩니다.${supportSummary}`;
  $('#save-summary').textContent = summary;
  const tbody = $('#save-table tbody');
  tbody.innerHTML = '';

  const stateOptions = [`<option value="">(미할당)</option>`].concat(
    state.states.map(s => `<option value="${s.id}">${s.id} - ${escapeHtmlText(s.name)}</option>`)
  ).join('');

  for (const p of preview.newProvinces) {
    const tr = document.createElement('tr');
    const colorHex = rgbToHex(p.rgb);
    tr.innerHTML = `
      <td class="color-cell">
        <span class="swatch" style="background:${colorHex}"></span>
        <span class="rgb-text">${colorHex.toUpperCase()}</span>
      </td>
      <td>${p.id}</td>
      <td>
        <select data-rgb="${p.rgb.join(',')}" class="type-select">
          <option value="land" ${p.type==='land'?'selected':''}>land</option>
          <option value="sea" ${p.type==='sea'?'selected':''}>sea</option>
          <option value="lake" ${p.type==='lake'?'selected':''}>lake</option>
        </select>
      </td>
      <td>${p.terrain}</td>
      <td>${p.continent}</td>
      <td>${p.coastal ? '예' : '아니오'}</td>
      <td>
        <select data-rgb="${p.rgb.join(',')}" class="state-select">${stateOptions}</select>
      </td>
    `;
    tbody.appendChild(tr);
  }

  $('#save-dialog').classList.remove('hidden');
  setStatus(`저장 미리보기: ${summary}`);
}

async function onSaveConfirm() {
  const typeOverrides = {};
  document.querySelectorAll('.type-select').forEach(el => {
    typeOverrides[el.dataset.rgb] = el.value;
  });
  const stateAssignments = {};
  document.querySelectorAll('.state-select').forEach(el => {
    if (el.value) stateAssignments[el.dataset.rgb] = parseInt(el.value, 10);
  });

  setStatus('저장 중...');
  const r = await window.pywebview.api.commit_save(typeOverrides, stateAssignments);
  $('#save-dialog').classList.add('hidden');
  if (r && r.ok) {
    buildingEditor.reset();
    state.undoStack = state.undoStack.filter(stroke => stroke.kind !== 'buildings');
    state.redoStack = state.redoStack.filter(stroke => stroke.kind !== 'buildings');
    updateUndoButtons();
    const extraExt = (r.modifiedExternalFiles && r.modifiedExternalFiles.length) || 0;
    const terrainSaved = r.terrainSaved ? ' / terrain.bmp 저장' : '';
    const heightmapSaved = r.heightmapSaved ? ' / heightmap.bmp 저장' : '';
    const riversSaved = r.riversSaved ? ' / rivers.bmp 저장' : '';
    const supplySaved = r.supplySaved ? ' / 보급망 저장' : '';
    const buildingsSaved = r.buildingsSaved ? ' / 건물 배치 저장' : '';
    let msg = `저장 완료: 새 ${r.newProvinceCount}개 / 삭제 ${r.removedProvinceCount}개 / state ${r.modifiedStateFiles.length} / region ${r.modifiedRegionFiles.length} / 외부 파일 ${extraExt}${terrainSaved}${heightmapSaved}${riversSaved}${supplySaved}${buildingsSaved}`;
    setStatus(msg);
    // 카운터 갱신 (백엔드가 정확한 라이브 카운트를 반환)
    if (typeof r.liveProvinceCount === 'number') {
      updateProvinceCountLabel(r.liveProvinceCount);
    }
    // 보호 색상/룩업/할당 갱신
    for (const provinceId of r.removedProvinceIds || []) {
      const rgb = state.provinceRgbById.get(provinceId);
      if (rgb) {
        const key = rgb.join(',');
        state.rgbToProvinceId.delete(key);
        state.lakeRgbSet.delete(key);
        state.seaRgbSet.delete(key);
      }
      state.provinceRgbById.delete(provinceId);
    }
    for (const p of r.newProvinces || []) {
      const rgbStr = p.rgb.join(',');
      const t = (typeOverrides[rgbStr]) || p.type;
      const k = rgbKey(p.rgb[0], p.rgb[1], p.rgb[2]);
      if (t === 'lake') state.lakeRgbSet.add(k);
      if (t === 'sea') state.seaRgbSet.add(k);
      // 새 프로빈스의 RGB → ID 매핑 추가
      state.rgbToProvinceId.set(rgbStr, p.id);
      state.provinceRgbById.set(p.id, p.rgb.slice());
      // 다이얼로그에서 지정한 스테이트가 있으면 매핑 등록
      const sidStr = stateAssignments[rgbStr];
      if (sidStr !== undefined && sidStr !== null && sidStr !== '') {
        state.assignments.set(p.id, parseInt(sidStr, 10));
      }
    }
    if (Array.isArray(r.assignments)) {
      state.assignments = new Map(r.assignments);
    }
    if (Array.isArray(r.regionAssignments)) {
      state.regionAssignments = new Map(r.regionAssignments);
    }
    if (state.mode === 'buildings') await buildingEditor.setActive(true);
    invalidateWaterRgbBitsets();
    invalidatePixelProvinceIdBuffer();
    provinceIdOverlay.invalidate();
    provinceIdOverlay.schedule();
    // 할당 맵 캐시 무효화 (탭 다시 들어가면 재구성)
    state.stateImageDirty = true;
    state.regionImageDirty = true;
    markStateBordersDirty();
    victoryPointOverlay.reloadIfActive();
    if (state.mode === 'state') {
      ensureStateImageData();
      ctx.putImageData(state.stateImageData, 0, 0);
      state.mapCanvasBase.kind = 'state';
    } else if (state.mode === 'region') {
      ensureRegionImageData();
      ctx.putImageData(state.regionImageData, 0, 0);
      state.mapCanvasBase.kind = 'region';
    }
    updateSelectedStateLabel();
    updateSelectedRegionLabel();
    // 새 lake/sea 추가 가능 → 보호 오버레이 갱신
    refreshProtectOverlay();

    // 저장 시 전체 X-crossing 스캔 결과 반영
    if (r.xcrossings) {
      setXcrossings(r.xcrossings);
      if (r.xcrossingCount > 0) {
        setStatus(`저장됨, 단 X-crossing ${r.xcrossingCount}건 발견 — 빨간 마커 위치를 수정해주세요`);
      }
    }
  } else {
    setStatus(`저장 실패: ${r ? r.error : 'unknown'}`);
  }
}

function onSaveCancel() {
  $('#save-dialog').classList.add('hidden');
  setStatus('저장 취소');
}

async function runRiverTopologyValidation() {
  if (!state.riversEditable) return null;
  const readout = $('#river-edit-readout');
  if (readout) readout.textContent = '검사 중…';
  let result;
  try {
    result = await window.pywebview.api.validate_river_topology(200);
  } catch (error) {
    console.error('river topology validation failed', error);
    setStatus('강 규칙 검사를 실행하지 못했습니다.');
    if (readout) readout.textContent = '검사 실패';
    return null;
  }
  if (!result || !result.ok) {
    setStatus(`강 규칙 검사 실패: ${result?.error || 'unknown'}`);
    if (readout) readout.textContent = '검사 실패';
    return result;
  }
  if (result.valid) {
    const message = `정상 · 강 ${result.componentCount}개 · 발원지 ${result.sourceCount}개`;
    if (readout) readout.textContent = message;
    setStatus(`강 규칙 검사 통과: ${message}`);
    return result;
  }
  const issue = result.issues[0];
  const kindLabels = {
    source_count: '연결된 강의 발원지 수 오류',
    thick_2x2: '2×2 두께 구간',
  };
  const first = issue
    ? `${kindLabels[issue.kind] || issue.kind} (${issue.x}, ${issue.y})`
    : '알 수 없는 오류';
  const suffix = result.truncated ? '+' : '';
  if (readout) readout.textContent = `오류 ${result.issues.length}${suffix}건 · ${first}`;
  setStatus(`강 규칙 위반 ${result.issues.length}${suffix}건: ${first}`);
  return result;
}

async function generateWorldNormalNow() {
  if (!state.heightmapEditable) {
    setStatus('8비트 그레이스케일 heightmap.bmp가 필요합니다.');
    return;
  }
  const button = $('#action-world-normal');
  const hint = button.querySelector('small');
  button.disabled = true;
  if (hint) hint.textContent = '경사 계산 및 BMP 생성 중…';
  setSupportEditorMenuOpen(false);
  setStatus('현재 높이맵에서 world_normal.bmp 생성 중…');
  let result;
  try {
    result = await window.pywebview.api.generate_world_normal();
  } catch (error) {
    result = { ok: false, error: String(error) };
  }
  if (!result || !result.ok) {
    setStatus(`월드 노멀맵 생성 실패: ${result?.error || 'unknown'}`);
    refreshWorldNormalAction();
    return;
  }
  state.worldNormalAvailable = true;
  state.worldNormalStale = false;
  refreshWorldNormalAction();
  const pendingHeightmap = result.heightmapDirty
    ? ' · 현재 높이맵도 저장해야 두 파일이 일치합니다.'
    : '';
  setStatus(
    `world_normal.bmp ${result.overwritten ? '재생성' : '생성'} 완료: ` +
    `${result.width}×${result.height}${pendingHeightmap}`,
  );
}

// ---------- 이벤트 등록 ----------
window.addEventListener('pywebviewready', () => {
  $('#btn-open').addEventListener('click', onOpenClick);
  $('#btn-overlay-bmp').addEventListener('click', onOverlayBmpClick);
  $('#layer-impassable-toggle').addEventListener('change', () => impassableOverlay.schedule());
  $('#btn-pick-color').addEventListener('click', onPickColorClick);
  $('#btn-apply-province-rgb').addEventListener('click', applyManualProvinceRgb);
  document.querySelectorAll('.province-rgb-input').forEach(input => {
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      applyManualProvinceRgb();
    });
  });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  $('#btn-save').addEventListener('click', onSaveClick);
  $('#btn-save-confirm').addEventListener('click', onSaveConfirm);
  $('#btn-save-cancel').addEventListener('click', onSaveCancel);
  $('#action-create-state').addEventListener('click', openStateCreateDialog);
  $('#btn-state-create-confirm').addEventListener('click', confirmStateCreate);
  $('#btn-state-create-cancel').addEventListener('click', closeStateCreateDialog);
  $('#state-create-name').addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      confirmStateCreate();
    }
  });
  $('#btn-state-properties-save').addEventListener('click', saveSelectedStateProperties);
  $('#btn-state-history-open').addEventListener('click', openStateHistoryEditor);
  $('#btn-state-history-save').addEventListener('click', saveStateHistoryEditor);
  $('#btn-state-history-cancel').addEventListener('click', closeStateHistoryEditor);
  $('#state-history-editor').addEventListener('keydown', event => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    const editor = event.target;
    const start = editor.selectionStart;
    const end = editor.selectionEnd;
    editor.setRangeText('\t', start, end, 'end');
  });

  $('#btn-tool-brush').addEventListener('click', () => setTool('brush'));
  $('#btn-tool-fill').addEventListener('click', () => setTool('fill'));
  $('#btn-tool-lasso').addEventListener('click', () => setTool('lasso'));
  $('#btn-height-coast-smooth').addEventListener('click', () => setTool('coast'));

  $('#tab-province').addEventListener('click', () => setMode('province'));
  $('#tab-state').addEventListener('click', () => setMode('state'));
  $('#tab-region').addEventListener('click', () => setMode('region'));
  $('#tab-split').addEventListener('click', () => setMode('split'));
  $('#tab-province-move').addEventListener('click', () => setMode('move'));
  $('#tab-terrain').addEventListener('click', () => setMode('terrain'));
  $('#tab-heightmap').addEventListener('click', () => setMode('heightmap'));
  $('#action-world-normal').addEventListener('click', generateWorldNormalNow);
  $('#tab-rivers').addEventListener('click', () => setMode('rivers'));
  $('#tab-supply').addEventListener('click', () => setMode('supply'));
  $('#tab-reference').addEventListener('click', () => setMode('reference'));
  $('#tab-buildings').addEventListener('click', () => setMode('buildings'));
  const provinceToolMenuButton = $('#btn-province-tools');
  const provinceToolMenu = $('#province-tool-menu');
  provinceToolMenuButton.addEventListener('click', event => {
    event.stopPropagation();
    setSupportEditorMenuOpen(false);
    setProvinceToolMenuOpen(provinceToolMenu.hidden);
  });
  provinceToolMenu.addEventListener('click', event => event.stopPropagation());
  const supportMenuButton = $('#btn-support-editors');
  const supportMenu = $('#support-editor-menu');
  supportMenuButton.addEventListener('click', event => {
    event.stopPropagation();
    setProvinceToolMenuOpen(false);
    setSupportEditorMenuOpen(supportMenu.hidden);
  });
  supportMenu.addEventListener('click', event => event.stopPropagation());
  document.addEventListener('click', () => {
    setSupportEditorMenuOpen(false);
    setProvinceToolMenuOpen(false);
  });
  window.addEventListener('resize', () => {
    if (!supportMenu.hidden) setSupportEditorMenuOpen(true);
    if (!provinceToolMenu.hidden) setProvinceToolMenuOpen(true);
  });
  const tabAdjEl = document.getElementById('tab-adjacency');
  if (tabAdjEl) tabAdjEl.addEventListener('click', () => setMode('adjacency'));
  $('#btn-split-run').addEventListener('click', runAutoSplit);
  $('#btn-province-move-clear').addEventListener('click', clearProvinceMoveSelection);
  const noiseSlider = $('#split-noise-input');
  const noiseReadout = $('#split-noise-readout');
  if (noiseSlider && noiseReadout) {
    noiseSlider.addEventListener('input', () => {
      noiseReadout.textContent = `${noiseSlider.value}%`;
    });
  }
  $('#terrain-palette-select').addEventListener('change', event => {
    selectTerrainIndex(parseInt(event.target.value, 10) || 0);
  });
  $('#terrain-palette-grid').addEventListener('click', event => {
    const item = event.target.closest('.terrain-palette-item');
    if (!item) return;
    selectTerrainIndex(parseInt(item.dataset.terrainIndex, 10));
  });
  for (const id of ['height-brush-size', 'height-brush-strength', 'height-brush-value']) {
    const input = $(`#${id}`);
    input.addEventListener('input', updateHeightmapBrushReadout);
    input.addEventListener('change', () => {
      const minimum = Number(input.min);
      const maximum = Number(input.max);
      input.value = String(Math.max(minimum, Math.min(maximum, Number(input.value) || minimum)));
      updateHeightmapBrushReadout();
    });
  }
  const coastWidthInput = $('#height-coast-width');
  coastWidthInput.addEventListener('change', () => {
    coastWidthInput.value = String(Math.max(
      Number(coastWidthInput.min),
      Math.min(Number(coastWidthInput.max), Number(coastWidthInput.value) || 2),
    ));
  });
  const coastOpacityInput = $('#height-coast-opacity');
  coastOpacityInput.addEventListener('change', () => {
    coastOpacityInput.value = String(Math.max(
      Number(coastOpacityInput.min),
      Math.min(Number(coastOpacityInput.max), Number(coastOpacityInput.value) || 50),
    ));
  });
  $('#toggle-heightmap-hue').addEventListener('change', event => {
    state.heightmapHueDisplay = event.target.checked;
    refreshHeightmapDisplay();
    setStatus(state.heightmapHueDisplay
      ? '높이맵 고도 색상각 표시 켬 · 실제 높이값과 스포이드는 그대로입니다.'
      : '높이맵 그레이스케일 표시로 복귀');
  });
  $('#river-palette-select').addEventListener('change', event => {
    state.currentRiverIndex = event.target.value === 'erase'
      ? 'erase'
      : parseInt(event.target.value, 10);
    const label = state.currentRiverIndex === 'erase'
      ? '지우기'
      : `팔레트 #${state.currentRiverIndex}`;
    setStatus(`강 도구: ${label}`);
  });
  $('#btn-river-validate').addEventListener('click', runRiverTopologyValidation);
  $('#btn-supply-rail-finish').addEventListener('click', finishSupplyRailway);
  $('#btn-supply-rail-cancel').addEventListener('click', () => cancelSupplyRailway());
  $('#btn-supply-rail-delete').addEventListener('click', deleteSelectedSupplyRailway);
  $('#supply-rail-list').addEventListener('change', event => {
    const index = parseInt(event.target.value, 10);
    if (Number.isInteger(index)) beginSupplyRailEdit(index);
  });

  // 검증 패널 버튼들
  $('#btn-check-xcross').addEventListener('click', scanXcrossingsAll);
  $('#btn-check-xcross-clear').addEventListener('click', clearXcrossings);
  $('#btn-check-onepx').addEventListener('click', scanOnePxProvinces);
  $('#btn-check-onepx-clear').addEventListener('click', clearOnePxMarkers);
  $('#btn-check-exclave').addEventListener('click', scanExclaves);
  $('#btn-check-rivers').addEventListener('click', checkRiversPalette);
  $('#btn-fix-rivers').addEventListener('click', fixRiversPalette);

  // 검증 패널 접기/펼치기
  const checkPanel = $('#check-panel');
  const checkPanelToggle = $('#check-panel-toggle');
  if (checkPanelToggle) {
    checkPanelToggle.addEventListener('click', () => {
      const collapsed = checkPanel.classList.toggle('collapsed');
      checkPanelToggle.textContent = collapsed ? '+' : '−';
      checkPanelToggle.title = collapsed ? '패널 펼치기' : '패널 접기';
    });
  }

  // 기능 패널 접기/펼치기
  const toolPanel = $('#tool-panel');
  const toolPanelToggle = $('#tool-panel-toggle');
  if (toolPanelToggle) {
    toolPanelToggle.addEventListener('click', () => {
      const collapsed = toolPanel.classList.toggle('collapsed');
      toolPanelToggle.textContent = collapsed ? '+' : '−';
      toolPanelToggle.title = collapsed ? '패널 펼치기' : '패널 접기';
    });
  }

  // 레이어 컨트롤
  const riversToggle = $('#layer-rivers-toggle');
  const riversOpacity = $('#layer-rivers-opacity');
  const riversReadout = $('#layer-rivers-opacity-readout');
  const terrainToggle = $('#layer-terrain-toggle');
  const terrainOpacity = $('#layer-terrain-opacity');
  const terrainReadout = $('#layer-terrain-opacity-readout');

  function refreshRivers() {
    refreshSupportEditorLayers();
    riversReadout.textContent = `${riversOpacity.value}%`;
  }
  function refreshTerrain() { refreshTerrainLayerVisibility(); }
  riversToggle.addEventListener('change', refreshRivers);
  riversOpacity.addEventListener('input', refreshRivers);
  terrainToggle.addEventListener('change', refreshTerrain);
  terrainOpacity.addEventListener('input', refreshTerrain);
  refreshRivers();
  refreshTerrain();

  $('#layer-province-id-colors-toggle').addEventListener('change', () => provinceIdOverlay.schedule());

  const borderToggle = $('#layer-province-border-toggle');
  borderToggle.addEventListener('change', () => refreshProvinceBorders(true));
  const borderWidth = $('#layer-province-border-width');
  const borderWidthReadout = $('#layer-province-border-width-readout');
  borderWidth.addEventListener('input', () => {
    const width = Math.max(0.1, Number(borderWidth.value) || 0.65);
    borderWidthReadout.textContent = `${width.toFixed(2)}px`;
    scheduleProvinceBorderRender();
  });
  const stateBorderToggle = $('#layer-state-border-toggle');
  stateBorderToggle.addEventListener('change', () => refreshProvinceBorders(true));
  const stateBorderWidth = $('#layer-state-border-width');
  const stateBorderWidthReadout = $('#layer-state-border-width-readout');
  stateBorderWidth.addEventListener('input', () => {
    const width = Math.max(0.1, Number(stateBorderWidth.value) || 2.5);
    stateBorderWidthReadout.textContent = `${width.toFixed(2)}px`;
    scheduleProvinceBorderRender();
  });

  $('#layer-country-border-toggle').addEventListener('change', () => {
    $('#country-colors-note').hidden = true;
    countryOverlay.schedule();
  });
  $('#layer-country-colors-toggle').addEventListener('change', () => {
    $('#country-colors-note').hidden = true;
    refreshMapBase();
    countryOverlay.schedule();
  });
  $('#layer-country-border-width').addEventListener('input', event => {
    $('#layer-country-border-width-readout').textContent = `${Number(event.target.value).toFixed(2)}px`;
    countryOverlay.schedule();
  });

  (function initBorderColorPickers() {
    const configs = [
      {
        kind: 'province',
        stateKey: 'provinceBorderRgb',
        defaultRgb: [255, 255, 255],
        dotSelector: '.province-border-color',
        onChange: () => scheduleProvinceBorderRender(),
      },
      {
        kind: 'state',
        stateKey: 'stateBorderRgb',
        defaultRgb: [255, 255, 255],
        dotSelector: '.state-border-color',
        onChange: () => scheduleProvinceBorderRender(),
      },
      {
        kind: 'country',
        stateKey: 'countryBorderRgb',
        defaultRgb: [255, 255, 0],
        dotSelector: '.country-border-color',
        onChange: () => countryOverlay.schedule(),
      },
    ];
    const presets = [
      [255, 255, 255],
      [255, 255, 0],
      [255, 0, 0],
      [0, 255, 0],
      [0, 255, 255],
      [56, 200, 255],
      [255, 0, 255],
      [255, 128, 0],
    ];

    function hsvToRgb(h, s, v) {
      const c = v * s;
      const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
      const m = v - c;
      let r1 = 0, g1 = 0, b1 = 0;
      if (h < 60) [r1, g1, b1] = [c, x, 0];
      else if (h < 120) [r1, g1, b1] = [x, c, 0];
      else if (h < 180) [r1, g1, b1] = [0, c, x];
      else if (h < 240) [r1, g1, b1] = [0, x, c];
      else if (h < 300) [r1, g1, b1] = [x, 0, c];
      else [r1, g1, b1] = [c, 0, x];
      return [
        Math.round((r1 + m) * 255),
        Math.round((g1 + m) * 255),
        Math.round((b1 + m) * 255),
      ];
    }

    function rgbToHsv(r, g, b) {
      const rf = r / 255, gf = g / 255, bf = b / 255;
      const max = Math.max(rf, gf, bf), min = Math.min(rf, gf, bf);
      const d = max - min;
      let h = 0;
      if (d > 1e-6) {
        if (max === rf) h = 60 * (((gf - bf) / d) % 6);
        else if (max === gf) h = 60 * ((bf - rf) / d + 2);
        else h = 60 * ((rf - gf) / d + 4);
        if (h < 0) h += 360;
      }
      return [h, max === 0 ? 0 : d / max, max];
    }

    const controllers = new Map();

    function closeAllDrawers(exceptKind = null) {
      for (const [kind, ctrl] of controllers) {
        if (kind === exceptKind) continue;
        ctrl.drawer.hidden = true;
        ctrl.trigger.setAttribute('aria-expanded', 'false');
      }
    }

    for (const cfg of configs) {
      const trigger = $(`[data-border-color-trigger="${cfg.kind}"]`);
      const drawer = $(`#border-color-drawer-${cfg.kind}`);
      const dot = $(cfg.dotSelector);
      if (!trigger || !drawer || !dot) continue;

      let [hue, sat, val] = rgbToHsv(...state[cfg.stateKey]);
      let built = false;
      let svWrap, svCanvas, svCtx, cursor, hueInput, rInput, gInput, bInput, hexReadout;

      function ensureBuilt() {
        if (built) return;
        built = true;
        drawer.innerHTML = `
          <div class="border-palette-canvas-wrap">
            <canvas class="border-palette-sv" width="210" height="92"></canvas>
            <span class="border-palette-cursor" aria-hidden="true"></span>
          </div>
          <input type="range" class="border-palette-hue" min="0" max="360" step="1"
                 value="${Math.round(hue)}" aria-label="색상 (Hue)" />
          <div class="border-palette-presets">
            ${presets.map(([pr, pg, pb]) => {
              const hex = rgbToHex([pr, pg, pb]).toUpperCase();
              return `<button type="button" class="border-preset-swatch" data-rgb="${pr},${pg},${pb}" style="background:${hex}" title="${hex}"></button>`;
            }).join('')}
            <button type="button" class="border-color-reset" title="기본 색상으로 복원">기본값</button>
          </div>
          <div class="border-rgb-inputs">
            <label>R<input type="number" data-ch="0" min="0" max="255" step="1" /></label>
            <label>G<input type="number" data-ch="1" min="0" max="255" step="1" /></label>
            <label>B<input type="number" data-ch="2" min="0" max="255" step="1" /></label>
            <span class="rgb-text border-hex-readout"></span>
          </div>
        `;
        svWrap = drawer.querySelector('.border-palette-canvas-wrap');
        svCanvas = drawer.querySelector('.border-palette-sv');
        svCtx = svCanvas.getContext('2d');
        cursor = drawer.querySelector('.border-palette-cursor');
        hueInput = drawer.querySelector('.border-palette-hue');
        rInput = drawer.querySelector('input[data-ch="0"]');
        gInput = drawer.querySelector('input[data-ch="1"]');
        bInput = drawer.querySelector('input[data-ch="2"]');
        hexReadout = drawer.querySelector('.border-hex-readout');

        let draggingSv = false;
        svWrap.addEventListener('pointerdown', event => {
          if (event.button !== 0) return;
          event.preventDefault();
          draggingSv = true;
          svWrap.setPointerCapture?.(event.pointerId);
          pickFromPointer(event);
        });
        svWrap.addEventListener('pointermove', event => {
          if (!draggingSv) return;
          pickFromPointer(event);
        });
        const endSvDrag = event => {
          if (!draggingSv) return;
          draggingSv = false;
          svWrap.releasePointerCapture?.(event.pointerId);
        };
        svWrap.addEventListener('pointerup', endSvDrag);
        svWrap.addEventListener('pointercancel', endSvDrag);

        hueInput.addEventListener('input', () => {
          hue = Math.max(0, Math.min(360, Number(hueInput.value) || 0));
          if (sat < 0.02 && val > 0.98) sat = 1;
          applyRgb(hsvToRgb(hue, sat, val), false);
        });

        for (const numInput of [rInput, gInput, bInput]) {
          numInput.addEventListener('input', () => {
            applyRgb([rInput.value, gInput.value, bInput.value], true);
          });
        }

        drawer.addEventListener('click', event => {
          const swatch = event.target.closest('.border-preset-swatch');
          if (swatch && swatch.dataset.rgb) {
            const parts = swatch.dataset.rgb.split(',').map(Number);
            applyRgb(parts, true);
            return;
          }
          if (event.target.closest('.border-color-reset')) {
            applyRgb(cfg.defaultRgb.slice(), true);
          }
        });
      }

      function drawSvSquare() {
        const w = svCanvas.width, h = svCanvas.height;
        const [hr, hg, hb] = hsvToRgb(hue, 1, 1);
        svCtx.fillStyle = `rgb(${hr}, ${hg}, ${hb})`;
        svCtx.fillRect(0, 0, w, h);
        const whiteGrad = svCtx.createLinearGradient(0, 0, w, 0);
        whiteGrad.addColorStop(0, 'rgba(255, 255, 255, 1)');
        whiteGrad.addColorStop(1, 'rgba(255, 255, 255, 0)');
        svCtx.fillStyle = whiteGrad;
        svCtx.fillRect(0, 0, w, h);
        const blackGrad = svCtx.createLinearGradient(0, 0, 0, h);
        blackGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        blackGrad.addColorStop(1, 'rgba(0, 0, 0, 1)');
        svCtx.fillStyle = blackGrad;
        svCtx.fillRect(0, 0, w, h);
      }

      function syncUi(rgb, updateHsv = true) {
        const hex = rgbToHex(rgb).toUpperCase();
        dot.style.background = hex;
        if (!built) return;
        if (updateHsv) {
          const [nh, ns, nv] = rgbToHsv(rgb[0], rgb[1], rgb[2]);
          if (ns > 1e-4) hue = nh;
          sat = ns;
          val = nv;
          hueInput.value = String(Math.round(hue));
        }
        drawSvSquare();
        cursor.style.left = `${(sat * 100).toFixed(1)}%`;
        cursor.style.top = `${((1 - val) * 100).toFixed(1)}%`;
        rInput.value = String(rgb[0]);
        gInput.value = String(rgb[1]);
        bInput.value = String(rgb[2]);
        hexReadout.textContent = hex;
      }

      function applyRgb(nextRgb, updateHsv = true) {
        const clamped = [
          Math.max(0, Math.min(255, Math.round(Number(nextRgb[0]) || 0))),
          Math.max(0, Math.min(255, Math.round(Number(nextRgb[1]) || 0))),
          Math.max(0, Math.min(255, Math.round(Number(nextRgb[2]) || 0))),
        ];
        state[cfg.stateKey] = clamped;
        syncUi(clamped, updateHsv);
        cfg.onChange();
      }

      function pickFromPointer(event) {
        const rect = svWrap.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        sat = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
        val = Math.max(0, Math.min(1, 1 - (event.clientY - rect.top) / rect.height));
        applyRgb(hsvToRgb(hue, sat, val), false);
      }

      trigger.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        const opening = drawer.hidden;
        closeAllDrawers(cfg.kind);
        drawer.hidden = !opening;
        trigger.setAttribute('aria-expanded', opening ? 'true' : 'false');
        if (opening) {
          ensureBuilt();
          syncUi(state[cfg.stateKey], true);
        }
      });

      syncUi(state[cfg.stateKey], false);
      controllers.set(cfg.kind, { trigger, drawer });
    }

    document.addEventListener('pointerdown', event => {
      if (event.target.closest('.border-layer-group')) return;
      closeAllDrawers();
    });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape') closeAllDrawers();
    });
  })();

  const referenceList = $('#reference-layer-list');
  function referenceLayerForEvent(event) {
    const item = event.target.closest('.reference-layer-item');
    if (!item) return null;
    const id = parseInt(item.dataset.referenceId, 10);
    return state.referenceLayers.find(layer => layer.id === id) || null;
  }
  referenceList.addEventListener('click', event => {
    const layer = referenceLayerForEvent(event);
    if (!layer) return;
    if (event.target.closest('.reference-layer-remove')) {
      deleteReferenceLayer(layer.id);
      return;
    }
    const isFormControl = Boolean(event.target.closest('input, label, button'));
    selectReferenceLayer(layer.id, !isFormControl);
    setMode('reference');
  });
  referenceList.addEventListener('input', event => {
    const layer = referenceLayerForEvent(event);
    if (!layer) return;
    if (event.target.classList.contains('reference-layer-scale')) {
      const percent = Math.max(1, Math.min(2000, Number(event.target.value) || 100));
      layer.width = Math.max(1, layer.naturalWidth * percent / 100);
      layer.height = Math.max(1, layer.naturalHeight * percent / 100);
      updateReferenceLayerElement(layer);
    } else if (event.target.matches('.reference-layer-opacity input')) {
      layer.opacity = Math.max(0, Math.min(1, Number(event.target.value) / 100));
      const readout = event.target.parentElement.querySelector('span:last-child');
      if (readout) readout.textContent = `${Math.round(layer.opacity * 100)}%`;
      updateReferenceLayerElement(layer);
    }
  });
  referenceList.addEventListener('change', event => {
    const layer = referenceLayerForEvent(event);
    if (!layer) return;
    if (event.target.classList.contains('reference-layer-visible')) {
      layer.visible = event.target.checked;
      updateReferenceLayerElement(layer);
    }
  });

  $('#btn-reference-delete').addEventListener('click', () => {
    if (state.selectedReferenceLayerId === null) {
      setStatus('삭제할 이미지 레이어를 먼저 선택하세요.');
      return;
    }
    deleteReferenceLayer(state.selectedReferenceLayerId);
  });
  referenceLayerHost.addEventListener('mousedown', beginReferenceTransform);
  referenceLayerHost.addEventListener('contextmenu', event => event.preventDefault());

  const canvasArea = $('#canvas-area');
  let dragDepth = 0;
  canvasArea.addEventListener('dragenter', event => {
    event.preventDefault();
    dragDepth += 1;
    canvasArea.classList.add('reference-drag-active');
  });
  canvasArea.addEventListener('dragover', event => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  canvasArea.addEventListener('dragleave', event => {
    event.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) canvasArea.classList.remove('reference-drag-active');
  });
  canvasArea.addEventListener('drop', async event => {
    event.preventDefault();
    dragDepth = 0;
    canvasArea.classList.remove('reference-drag-active');
    if (!state.loaded) {
      setStatus('맵을 먼저 로드한 뒤 이미지를 드롭해주세요.');
      return;
    }
    const files = Array.from(event.dataTransfer?.files || [])
      .filter(file => file.type.startsWith('image/') ||
                      /\.(png|jpe?g|bmp|gif|webp)$/i.test(file.name));
    const [dropX, dropY] = screenToMapPoint(event.clientX, event.clientY);
    for (let index = 0; index < files.length; index++) {
      const file = files[index];
      try {
        const stagger = (18 / state.zoom) * index;
        await addReferenceImage(file, dropX + stagger, dropY + stagger);
      } catch (error) {
        console.error('reference image load failed', error);
        setStatus(`참조 이미지 로드 실패: ${file.name}`);
      }
    }
  });

  // 레이어 패널 접기/펼치기
  const layerPanel = $('#layer-panel');
  const layerPanelToggle = $('#layer-panel-toggle');
  layerPanelToggle.addEventListener('click', () => {
    const collapsed = layerPanel.classList.toggle('collapsed');
    layerPanelToggle.textContent = collapsed ? '+' : '−';
    layerPanelToggle.title = collapsed ? '패널 펼치기' : '패널 접기';
  });

  $('#toggle-protect-lake').addEventListener('change', (e) => {
    state.protectLakes = e.target.checked;
    refreshProtectOverlay();
  });
  $('#toggle-protect-sea').addEventListener('change', (e) => {
    state.protectSea = e.target.checked;
    refreshProtectOverlay();
  });

  canvas.addEventListener('mousedown', onMouseDown);
  window.addEventListener('mousemove', onMouseMove);
  window.addEventListener('mouseup', onMouseUp);
  canvas.addEventListener('contextmenu', onContextMenu);
  supplySvg.addEventListener('contextmenu', event => event.preventDefault());
  $('#canvas-area').addEventListener('wheel', onWheel, { passive: false });
  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('resize', () => {
    invalidateCanvasAreaRect();
    scheduleProvinceBorderRender();
    scheduleSelectionOverlayRender();
  });
  window.addEventListener('scroll', invalidateCanvasAreaRect, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    new ResizeObserver(invalidateCanvasAreaRect).observe(canvasAreaEl);
  }
  provinceBorderCanvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    provinceBorderRenderer = null;
    state.provinceBordersDirty = true;
    state.provinceBorderDirtyBounds = null;
    state.stateBordersDirty = true;
    state.stateBorderFullDirty = true;
    state.stateBorderDirtyBounds = null;
    state.stateBorderImageData = null;
    provinceBorderCanvas.style.display = 'none';
    setStatus('GPU 경계 렌더러가 일시 중단되었습니다.');
  });
  provinceBorderCanvas.addEventListener('webglcontextrestored', () => {
    provinceBorderRenderer = null;
    state.provinceBordersDirty = true;
    state.provinceBorderDirtyBounds = null;
    state.stateBordersDirty = true;
    state.stateBorderFullDirty = true;
    state.stateBorderDirtyBounds = null;
    state.stateBorderImageData = null;
    refreshProvinceBorders(true);
  });
  selectionGpuCanvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    selectionOverlayRenderer = null;
    selectionOverlayMaskDirty = true;
    selectionGpuCanvas.style.display = 'none';
  });
  selectionGpuCanvas.addEventListener('webglcontextrestored', () => {
    selectionOverlayRenderer = null;
    selectionOverlayMaskDirty = true;
    scheduleSelectionOverlayRender();
  });

  updateCurrentColorLabel();
  updateUndoButtons();
});

// =====================================================================
// 최소침습 ID 병합 (감독자 모드)
// =====================================================================
// 흐름:
//   1) "ID 갭 병합" 버튼 → scan_placeholder_ids() → 매핑 미리보기
//   2) 매핑된 ID들로 search_id_usages() → 외부 파일 매치 리스트
//   3) 사용자가 각 매치별 Yes/No 결정 (기본 Yes)
//   4) "드라이런" 또는 "실행" 클릭 → apply_min_invasive_compaction()
//
// 자동화 금지 원칙: 매치별 결정은 반드시 사용자 손을 거친다.
(function setupCompactSupervisor() {
  document.addEventListener('DOMContentLoaded', () => {
    const $ = (sel) => document.querySelector(sel);
    const scanBtn = $('#btn-compact-scan');
    const dialog = $('#compact-dialog');
    const cancelBtn = $('#btn-compact-cancel');
    const dryRunBtn = $('#btn-compact-dry-run');
    const executeBtn = $('#btn-compact-execute');
    const yesCountLabel = $('#compact-yes-count');
    if (!scanBtn) return;  // 패널이 없으면 작동 안 함 (방어)

    // 현재 다이얼로그가 들고 있는 상태
    let currentPlan = null;       // { idMap, changedIdMap, removedIds, ... }
    let currentMatches = [];      // [{filePath, relPath, lineNo, lineText, matchedId, colStart, colEnd}, ...]
    let decisions = [];           // matches와 같은 길이의 Boolean (true=Yes)

    function showDialog() { dialog.classList.remove('hidden'); }
    function hideDialog() { dialog.classList.add('hidden'); }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, c => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;',
        '"': '&quot;', "'": '&#39;',
      }[c]));
    }

    function updateYesCount() {
      const yes = decisions.filter(Boolean).length;
      yesCountLabel.textContent = `선택: ${yes} / ${decisions.length}`;
    }

    function renderMapTable(plan) {
      const wrap = $('#compact-map-scroll');
      const changed = plan.changedIdMap || {};
      const keys = Object.keys(changed).map(k => parseInt(k, 10)).sort((a, b) => a - b);
      if (keys.length === 0) {
        wrap.innerHTML = '<p style="color: var(--muted); font-size: 12px; padding: 12px;">매핑할 ID가 없습니다 (placeholder만 잘려나갑니다).</p>';
        return;
      }
      const rows = keys.map(oldId => {
        const newId = changed[oldId];
        return `<tr><td>${oldId}</td><td style="color: var(--muted);">→</td><td><b style="color: var(--accent);">${newId}</b></td></tr>`;
      }).join('');
      wrap.innerHTML = `
        <table class="compact-map-table">
          <thead><tr><th>옛 ID</th><th></th><th>새 ID</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>`;
    }

    function renderMatches() {
      const wrap = $('#compact-matches-wrap');
      if (!currentMatches.length) {
        wrap.innerHTML = '<p style="padding:12px; color: var(--muted); font-size:12px;">외부 파일에서 매칭된 ID가 없습니다. 그대로 실행해도 안전합니다.</p>';
        updateYesCount();
        return;
      }
      // 파일별로 그룹화 (백엔드가 이미 정렬해서 줌). 각 파일별로 인덱스 목록도 같이 저장.
      const changed = currentPlan?.changedIdMap || {};
      const groups = [];  // [{relPath, indices: [globalIdx, ...]}]
      let cur = null;
      currentMatches.forEach((m, idx) => {
        if (!cur || cur.relPath !== m.relPath) {
          cur = { relPath: m.relPath, indices: [] };
          groups.push(cur);
        }
        cur.indices.push(idx);
      });

      const html = [];
      groups.forEach((g) => {
        const total = g.indices.length;
        const yesInFile = g.indices.filter(i => decisions[i]).length;
        const allYes = yesInFile === total;
        const allNo = yesInFile === 0;
        html.push(`<div class="compact-file-group">`);
        html.push(`
          <div class="compact-match-file">
            <span>📄</span>
            <span class="file-name" title="${escapeHtml(g.relPath)}">${escapeHtml(g.relPath)}</span>
            <span class="file-count">${yesInFile} / ${total}</span>
            <span class="file-bulk">
              <button class="${allYes ? 'active yes' : ''}" data-file-action="yes" data-file="${escapeHtml(g.relPath)}">파일 Yes</button>
              <button class="${allNo ? 'active no' : ''}" data-file-action="no" data-file="${escapeHtml(g.relPath)}">파일 No</button>
            </span>
          </div>`);
        g.indices.forEach((idx) => {
          const m = currentMatches[idx];
          const before = m.lineText.slice(0, m.colStart);
          const hit = m.lineText.slice(m.colStart, m.colEnd);
          const after = m.lineText.slice(m.colEnd);
          const newId = changed[m.matchedId] ?? '?';
          const yes = decisions[idx];
          html.push(`
            <div class="compact-match-row${yes ? '' : ' no'}" data-idx="${idx}">
              <span class="compact-match-line-no">L${m.lineNo}</span>
              <span class="compact-match-text">${escapeHtml(before)}<span class="hit">${escapeHtml(hit)}</span>${escapeHtml(after)}</span>
              <span class="compact-match-arrow">→</span>
              <span class="compact-match-new-id">${newId}</span>
              <span class="compact-match-decision">
                <button class="${yes ? 'active yes' : ''}" data-action="yes" data-idx="${idx}">Yes</button>
                <button class="${yes ? '' : 'active no'}" data-action="no" data-idx="${idx}">No</button>
              </span>
            </div>`);
        });
        html.push(`</div>`);
      });
      wrap.innerHTML = html.join('');

      // 이벤트 위임: (1) 개별 매치 Yes/No, (2) 파일 단위 Yes/No
      wrap.onclick = (e) => {
        const fileBtn = e.target.closest('button[data-file-action]');
        if (fileBtn) {
          const filePath = fileBtn.dataset.file;
          const setYes = (fileBtn.dataset.fileAction === 'yes');
          currentMatches.forEach((m, idx) => {
            if (m.relPath === filePath) decisions[idx] = setYes;
          });
          renderMatches();
          return;
        }
        const btn = e.target.closest('button[data-action]');
        if (!btn) return;
        const idx = parseInt(btn.dataset.idx, 10);
        if (Number.isNaN(idx)) return;
        decisions[idx] = (btn.dataset.action === 'yes');
        renderMatches();
      };
      updateYesCount();
    }

    function renderSummary() {
      const sum = $('#compact-summary');
      if (!currentPlan) { sum.textContent = ''; return; }
      const changedCount = Object.keys(currentPlan.changedIdMap || {}).length;
      const removedCount = (currentPlan.removedIds || []).length;
      const newCount = currentPlan.newProvinceCount || 0;
      sum.innerHTML = `
        <b>매핑:</b> ${changedCount}개 ID 이동 ·
        <b>제거:</b> ${removedCount}개 ID 슬롯 사라짐 ·
        <b>최종 프로빈스 수:</b> ${newCount} ·
        <b>외부 파일 매치:</b> ${currentMatches.length}개
      `;
    }

    async function runScan() {
      scanBtn.disabled = true;
      try {
        const planRes = await window.pywebview.api.scan_placeholder_ids();
        if (!planRes.ok) {
          alert('계획 산출 실패: ' + (planRes.error || 'unknown'));
          return;
        }
        currentPlan = planRes.plan;
        const movePairs = planRes.movePairs || [];
        const idsToSearch = movePairs.map(p => p[0]);  // 옛 ID들

        if (idsToSearch.length === 0) {
          currentMatches = [];
          decisions = [];
        } else {
          const searchRes = await window.pywebview.api.search_id_usages(idsToSearch);
          if (!searchRes.ok) {
            alert('검색 실패: ' + (searchRes.error || 'unknown'));
            return;
          }
          currentMatches = searchRes.matches || [];
          decisions = currentMatches.map(() => true);  // 기본 모두 Yes
        }

        renderSummary();
        renderMapTable(currentPlan);
        renderMatches();
        showDialog();
      } catch (e) {
        alert('스캔 중 예외: ' + e.message);
      } finally {
        scanBtn.disabled = false;
      }
    }

    async function runApply(dryRun) {
      const approved = currentMatches.filter((_, i) => decisions[i]);
      const btn = dryRun ? dryRunBtn : executeBtn;
      const origText = btn.textContent;
      btn.disabled = true;
      btn.textContent = dryRun ? '드라이런 중…' : '실행 중…';
      try {
        const res = await window.pywebview.api.apply_min_invasive_compaction(
          approved, dryRun,
        );
        if (!res.ok) {
          alert((dryRun ? '드라이런' : '실행') + ' 실패: ' + (res.error || 'unknown'));
          return;
        }
        const rep = res.report || {};
        const msg = [
          dryRun ? '✓ 드라이런 완료 (실제 파일은 변경되지 않았습니다)' : '✓ 실행 완료',
          `치환 적용된 위치: ${rep.totalReplacements || 0}`,
          `수정된 파일 수: ${(rep.modifiedFiles || []).length}`,
          `스킵된 파일 수: ${(rep.skippedFiles || []).length}`,
          `매핑 안 된 매치(unmapped): ${(rep.unmappedMatches || []).length}`,
        ].join('\n');
        alert(msg);
        if (!dryRun) {
          hideDialog();
          victoryPointOverlay.reloadIfActive();
          // 저장 후 메모리 상태도 최신으로. 간단히 페이지 reload는 너무 강하니
          // 사용자에게 안내만.
          // (실제 메모리 동기화는 self.provinces가 백엔드에서 갱신됨)
        }
      } catch (e) {
        alert((dryRun ? '드라이런' : '실행') + ' 중 예외: ' + e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }

    scanBtn.addEventListener('click', runScan);
    cancelBtn.addEventListener('click', hideDialog);
    dryRunBtn.addEventListener('click', () => runApply(true));
    executeBtn.addEventListener('click', () => {
      if (!confirm('실제 파일 변경을 적용합니다. 백업은 생성되지 않으며 되돌릴 수 없습니다. 계속할까요?')) return;
      runApply(false);
    });
  });
})();

// =====================================================================
// 인접 연결 모드 (adjacency)
// =====================================================================
// 사용 흐름:
//   1) 4번 탭 클릭 → state.mode = 'adjacency', 하단 입력바 노출
//   2) 캔버스 클릭 1회 → From 프로빈스 ID 채움, 마커 표시
//   3) 캔버스 클릭 2회 → To 프로빈스 ID 채움, From-To 잇는 점선 표시
//   4) 입력바에서 Type/Through/Rule/Comment 입력
//   5) [추가] 버튼 → api.add_adjacency 호출 → 성공 시 입력바 초기화 후 다시 1번
//
// 모드 이탈 또는 [↺] 버튼 시 마커/선/입력 모두 리셋.
window.AdjMode = (function () {
  const RULE_RE = /^[A-Z][A-Z0-9_]*$/;

  // 내부 상태
  let fromId = null;    // 첫 클릭 프로빈스 ID
  let toId = null;      // 두번째 클릭 프로빈스 ID
  let fromXY = null;    // 캔버스 이미지 좌표 (x, y)
  let toXY = null;

  // DOM 캐시 (lazy)
  let svg, hint, fromEl, toEl, fromDisplay, toDisplay;
  let typeSel, throughInput, throughRefreshBtn, ruleInput, ruleValidity, commentInput;
  let addBtn, saveBtn, deleteBtn, clearBtn, listPanel, listBody, listCount, listClose;

  // 데이터 캐시
  let centroidsById = null;            // {pid: [cx, cy]}
  let allAdjacencies = [];             // [{fromId, toId, type, through, ruleName, comment, index}]
  let fromRgb = null;                  // 현재 선택된 From 프로빈스의 RGB [r,g,b]
  let toRgb = null;
  // 편집 상태: null=신규 입력, int=해당 인덱스의 항목을 편집 중
  let editingIndex = null;
  // Through 사용자 수동 편집 여부. true면 자동 채움이 일어나지 않음.
  let throughManuallyEdited = false;

  function cache() {
    if (svg) return;
    svg = document.getElementById('adj-svg');
    hint = document.getElementById('adj-hint');
    fromEl = document.getElementById('adj-step-1');
    toEl = document.getElementById('adj-step-2');
    fromDisplay = document.getElementById('adj-from-display');
    toDisplay = document.getElementById('adj-to-display');
    typeSel = document.getElementById('adj-type');
    throughInput = document.getElementById('adj-through');
    throughRefreshBtn = document.getElementById('adj-through-refresh');
    ruleInput = document.getElementById('adj-rule');
    ruleValidity = document.getElementById('adj-rule-validity');
    commentInput = document.getElementById('adj-comment');
    addBtn = document.getElementById('adj-add-btn');
    saveBtn = document.getElementById('adj-save-btn');
    deleteBtn = document.getElementById('adj-delete-btn');
    clearBtn = document.getElementById('adj-clear-btn');
    listPanel = document.getElementById('adjacency-list-panel');
    listBody = document.getElementById('adj-list-body');
    listCount = document.getElementById('adj-list-count');
    listClose = document.getElementById('adj-list-close');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, c => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;',
      '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  function updateStepStyles() {
    if (!fromEl) return;
    // step 1
    fromEl.classList.toggle('active', fromId === null);
    fromEl.classList.toggle('filled', fromId !== null);
    fromDisplay.textContent = (fromId !== null) ? String(fromId) : '-';
    // step 2
    toEl.classList.toggle('active', fromId !== null && toId === null);
    toEl.classList.toggle('filled', toId !== null);
    toDisplay.textContent = (toId !== null) ? String(toId) : '-';
  }

  function updateHint() {
    if (!hint) return;
    hint.classList.remove('warn', 'ok');
    if (fromId === null) {
      hint.textContent = '캔버스에서 첫 프로빈스를 클릭하세요.';
    } else if (toId === null) {
      hint.textContent = '두번째 프로빈스를 클릭하세요. (같은 ID는 불가)';
    } else {
      hint.textContent = `${fromId} → ${toId} 준비됨. 옵션 입력 후 [추가]를 누르세요.`;
      hint.classList.add('ok');
    }
  }

  function updateAddBtn() {
    if (!addBtn) return;
    // Rule은 select라 항상 OK
    const ready = (fromId !== null && toId !== null && fromId !== toId);
    addBtn.disabled = !ready;
  }

  function validateRuleLive() {
    // Rule이 select로 바뀌어 옵션 외 값이 들어올 수 없음. 검증은 항상 성공.
    if (!ruleInput) return;
    ruleInput.classList.remove('invalid');
    if (ruleValidity) ruleValidity.textContent = '';
    updateAddBtn();
  }

  function render() {
    cache();
    if (!svg) return;
    if (typeof state === 'undefined' || !state.loaded) {
      svg.innerHTML = '';
      return;
    }
    // 인접 모드가 아니면 아무것도 그리지 않음 (다른 모드 영향 방지)
    if (state.mode !== 'adjacency') {
      svg.innerHTML = '';
      return;
    }
    const z = state.zoom;
    const px0 = state.panX;
    const py0 = state.panY;
    const parts = [];

    function toScreen(imgX, imgY) {
      return [(imgX + 0.5) * z + px0, (imgY + 0.5) * z + py0];
    }

    // ── (1) 영구 인접 선: 모든 기존 adjacency를 type 별 색으로 ──
    //    각 선마다 보이는 라인 + 투명 두꺼운 hit-line(클릭 영역 확보)을 같이 그림.
    if (centroidsById && allAdjacencies.length > 0) {
      for (const a of allAdjacencies) {
        const c1 = centroidsById[a.fromId];
        const c2 = centroidsById[a.toId];
        if (!c1 || !c2) continue;
        const [x1, y1] = toScreen(c1[0], c1[1]);
        const [x2, y2] = toScreen(c2[0], c2[1]);
        // 화면 클리핑 (성능)
        const W = svg.clientWidth, H = svg.clientHeight;
        const minX = Math.min(x1, x2), maxX = Math.max(x1, x2);
        const minY = Math.min(y1, y2), maxY = Math.max(y1, y2);
        if (maxX < -10 || maxY < -10 || minX > W + 10 || minY > H + 10) continue;

        let cls = 'adj-perm-line';
        if (a.type === 'sea') cls += ' kind-sea';
        else if (a.type === 'impassable') cls += ' kind-impassable';
        else if (a.type === 'river') cls += ' kind-river';
        else cls += ' kind-strait';
        const isSel = (editingIndex !== null && a.index === editingIndex);
        if (isSel) cls += ' selected';
        const dotCls = isSel ? 'adj-perm-dot selected' : 'adj-perm-dot';
        const idx = a.index;
        parts.push(
          // 클릭 hit area (두께 10, 투명)
          `<line class="adj-perm-hit" data-idx="${idx}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>` +
          // 시각 라인
          `<line class="${cls}" data-idx="${idx}" x1="${x1.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}"/>` +
          `<circle class="${dotCls} ${cls.replace('adj-perm-line','').trim()}" cx="${x1.toFixed(1)}" cy="${y1.toFixed(1)}" r="2.5"/>` +
          `<circle class="${dotCls} ${cls.replace('adj-perm-line','').trim()}" cx="${x2.toFixed(1)}" cy="${y2.toFixed(1)}" r="2.5"/>`
        );
      }
    }

    // ── (2) 현재 선택 중인 임시 선 (From-To 점선) ──
    function pushTempLine(a, b) {
      if (!a || !b) return;
      const [ax, ay] = toScreen(a[0], a[1]);
      const [bx, by] = toScreen(b[0], b[1]);
      parts.push(`<line class="adj-link-line" x1="${ax.toFixed(1)}" y1="${ay.toFixed(1)}" x2="${bx.toFixed(1)}" y2="${by.toFixed(1)}"/>`);
    }
    if (fromXY && toXY) pushTempLine(fromXY, toXY);
    svg.innerHTML = parts.join('');
  }

  let prevAdjMaskRects = [];

  function paintAdjRectMask(rx0, ry0, rx1, ry1, useFrom, fr, fg, fb, useTo, tr, tg, tb) {
    const src = state.imageData.data;
    const W = state.width;
    const rw = rx1 - rx0 + 1;
    const rh = ry1 - ry0 + 1;
    if (rw <= 0 || rh <= 0) return;
    const sub = overlayCtx.createImageData(rw, rh);
    const out = sub.data;
    for (let y = ry0; y <= ry1; y++) {
      let srcOff = (y * W + rx0) * 4;
      let dstOff = (y - ry0) * rw * 4;
      for (let x = rx0; x <= rx1; x++, srcOff += 4, dstOff += 4) {
        const r = src[srcOff], g = src[srcOff + 1], b = src[srcOff + 2];
        if (useFrom && r === fr && g === fg && b === fb) {
          out[dstOff] = 255; out[dstOff + 1] = 140; out[dstOff + 2] = 0; out[dstOff + 3] = 140;
        } else if (useTo && r === tr && g === tg && b === tb) {
          out[dstOff] = 0; out[dstOff + 1] = 200; out[dstOff + 2] = 220; out[dstOff + 3] = 140;
        }
      }
    }
    overlayCtx.putImageData(sub, rx0, ry0);
    prevAdjMaskRects.push({ x: rx0, y: ry0, w: rw, h: rh });
  }

  // ── 프로빈스 영역 색칠 (overlay-canvas) ──
  // 선택된 프로빈스 RGB와 일치하는 모든 픽셀을 반투명으로 칠한다.
  // From=주황, To=청록. 캔버스 좌표는 이미지 픽셀 그대로 (transform이 알아서 적용).
  function repaintProvinceMask() {
    if (!overlayCanvas || !overlayCtx) return;
    if (typeof state === 'undefined' || !state.loaded) return;

    // 인접 모드 아닐 때는 손대지 않음 (다른 모드의 overlay 잔상 보호)
    if (state.mode !== 'adjacency') return;

    if (!fromRgb && !toRgb) {
      prevAdjMaskRects = [];
      releaseCanvasSurface(overlayCanvas);
      return;
    }
    if (!state.imageData) return;

    const W = state.width, H = state.height;
    const resized = ensureCanvasSize(overlayCanvas, W, H);
    if (!resized && prevAdjMaskRects.length > 0) {
      for (const rect of prevAdjMaskRects) {
        overlayCtx.clearRect(rect.x, rect.y, rect.w, rect.h);
      }
    }
    prevAdjMaskRects = [];

    const [fr, fg, fb] = fromRgb || [-1, -1, -1];
    const [tr, tg, tb] = toRgb || [-1, -1, -1];
    const bFrom = (fromRgb && fromId !== null) ? getProvincePixelBounds(fromId) : null;
    const bTo = (toRgb && toId !== null) ? getProvincePixelBounds(toId) : null;

    if ((fromRgb && !bFrom) || (toRgb && !bTo)) {
      paintAdjRectMask(0, 0, W - 1, H - 1, Boolean(fromRgb), fr, fg, fb, Boolean(toRgb), tr, tg, tb);
      return;
    }
    if (bFrom && bTo) {
      const overlaps =
        bFrom.minX <= bTo.maxX && bTo.minX <= bFrom.maxX &&
        bFrom.minY <= bTo.maxY && bTo.minY <= bFrom.maxY;
      if (overlaps) {
        paintAdjRectMask(
          Math.min(bFrom.minX, bTo.minX),
          Math.min(bFrom.minY, bTo.minY),
          Math.max(bFrom.maxX, bTo.maxX),
          Math.max(bFrom.maxY, bTo.maxY),
          true, fr, fg, fb, true, tr, tg, tb,
        );
      } else {
        paintAdjRectMask(bFrom.minX, bFrom.minY, bFrom.maxX, bFrom.maxY, true, fr, fg, fb, false, -1, -1, -1);
        paintAdjRectMask(bTo.minX, bTo.minY, bTo.maxX, bTo.maxY, false, -1, -1, -1, true, tr, tg, tb);
      }
    } else if (bFrom) {
      paintAdjRectMask(bFrom.minX, bFrom.minY, bFrom.maxX, bFrom.maxY, true, fr, fg, fb, false, -1, -1, -1);
    } else if (bTo) {
      paintAdjRectMask(bTo.minX, bTo.minY, bTo.maxX, bTo.maxY, false, -1, -1, -1, true, tr, tg, tb);
    }
  }

  async function handleClick(x, y) {
    cache();
    if (x < 0 || y < 0 || x >= state.width || y >= state.height) return;
    // 편집 중에는 두 칸이 모두 차 있으면 캔버스 클릭 무시 (의도치 않은 손실 방지).
    // 단, FROM/TO 칩 클릭으로 한쪽을 비운 상태(재선택 시작)라면 클릭을 받는다.
    if (editingIndex !== null && fromId !== null && toId !== null) {
      hint.textContent = '편집 중입니다. FROM/TO 칩을 눌러 재선택하거나 [↺]/[저장]/[삭제]를 사용하세요.';
      hint.classList.add('warn');
      return;
    }
    // 프론트엔드 로컬 매핑에서 즉시 조회하고 없을 때만 백엔드로 폴백
    let pid = provinceIdAtPixel(x, y);
    if (pid === null) {
      try {
        const r = await window.pywebview.api.get_province_id_at_pixel(x, y);
        if (r && r.ok) pid = r.provinceId;
      } catch (_) {}
    }
    if (pid === null || pid === undefined) {
      hint.textContent = '해당 픽셀에서 프로빈스 ID를 찾을 수 없습니다.';
      hint.classList.add('warn');
      return;
    }

    // 클릭 픽셀의 RGB도 같이 얻기 (state.imageData에서 직접)
    const [r0, g0, b0] = getPixel(x, y);
    const clickedRgb = [r0, g0, b0];
    // centroid 좌표 (영구 선 표시용은 centroid가 자연스럽지만, 임시 선은 클릭점 그대로)
    const c = (centroidsById && centroidsById[pid]) || state.supplyCentroids?.[pid] || null;
    const xy = c ? [c[0], c[1]] : [x, y];

    if (fromId === null) {
      fromId = pid;
      fromXY = xy;
      fromRgb = clickedRgb;
    } else if (toId === null) {
      if (pid === fromId) {
        hint.textContent = 'From과 같은 프로빈스입니다. 다른 프로빈스를 클릭하세요.';
        hint.classList.add('warn');
        return;
      }
      toId = pid;
      toXY = xy;
      toRgb = clickedRgb;
    } else {
      // 둘 다 차 있으면 다시 처음부터 (사용자가 마음을 바꿈)
      fromId = pid;
      fromXY = xy;
      fromRgb = clickedRgb;
      toId = null;
      toXY = null;
      toRgb = null;
    }
    updateStepStyles();
    updateHint();
    updateAddBtn();
    render();
    repaintProvinceMask();
    // From과 To가 모두 정해지면 Through 자동 추론(수동 편집 안 했을 때만)
    if (fromId !== null && toId !== null) {
      autoFillThrough(false);
    } else if (throughRefreshBtn) {
      throughRefreshBtn.disabled = true;
    }
  }

  function cancel() {
    // 신규/편집 모두 동일하게: 선택과 입력을 모두 해제 (단 입력 필드값은 유지)
    cache();
    clearSelection();
  }

  async function add() {
    cache();
    if (fromId === null || toId === null) return;
    const ruleVal = ruleInput.value.trim();
    if (ruleVal && !RULE_RE.test(ruleVal)) {
      validateRuleLive();
      return;
    }
    addBtn.disabled = true;
    const origText = addBtn.textContent;
    addBtn.textContent = '추가 중…';
    try {
      const r = await window.pywebview.api.add_adjacency(
        fromId, toId,
        typeSel.value || '',
        parseInt(throughInput.value, 10),
        ruleVal,
        commentInput.value.trim(),
      );
      if (!r || !r.ok) {
        hint.textContent = '추가 실패: ' + (r && r.error ? r.error : 'unknown');
        hint.classList.add('warn');
        return;
      }
      // 성공 → 다음 입력 준비. 옵션 값은 유지(연속 작업 편의).
      hint.textContent = `✓ ${fromId} ↔ ${toId} 추가됨 (총 ${r.count}개). 다음 프로빈스를 클릭하세요.`;
      hint.classList.add('ok');
      fromId = toId = null;
      fromXY = toXY = null;
      fromRgb = toRgb = null;
      throughManuallyEdited = false;
      if (throughRefreshBtn) {
        throughRefreshBtn.disabled = true;
        throughRefreshBtn.classList.remove('auto-filled');
      }
      updateStepStyles();
      updateAddBtn();
      // 마스크 클리어 및 캔버스 백킹 서피스 해제
      if (overlayCanvas) releaseCanvasSurface(overlayCanvas);
      // 인접 목록 즉시 갱신해서 영구 선 표시
      await refreshList();
      render();
    } catch (e) {
      hint.textContent = '추가 중 예외: ' + e.message;
      hint.classList.add('warn');
    } finally {
      addBtn.disabled = false;
      addBtn.textContent = origText;
      updateAddBtn();
    }
  }

  // 이전 버전의 기능 패널 badge는 제거됨. 호환을 위해 no-op로 유지.
  function updateCountBadge(_n) { /* no-op */ }

  async function refreshList() {
    cache();
    if (!listBody) return;
    try {
      const r = await window.pywebview.api.list_adjacencies();
      if (!r || !r.ok) {
        listBody.innerHTML = `<p style="padding:12px;color:var(--muted)">불러오기 실패: ${r && r.error ? escapeHtml(r.error) : 'unknown'}</p>`;
        return;
      }
      const items = r.items || [];
      allAdjacencies = items;  // 캐시: render()가 영구 선 그릴 때 사용
      listCount.textContent = `${items.length}개`;
      // 영구 선 다시 그리기
      render();
      if (!items.length) {
        listBody.innerHTML = '<p style="padding:12px;color:var(--muted)">아직 등록된 인접이 없습니다.</p>';
        return;
      }
      const html = items.map(it => {
        const route = `${it.fromId} ↔ ${it.toId}`;
        const typeBadge = it.type ? it.type : '(strait/canal)';
        const through = (it.through !== null && it.through !== -1) ? `through ${it.through}` : '';
        const rule = it.ruleName ? `rule: ${it.ruleName}` : '';
        const cmt = it.comment || '';
        const metaParts = [
          `<span class="badge-mini">${escapeHtml(typeBadge)}</span>`,
          through ? escapeHtml(through) : '',
          rule ? escapeHtml(rule) : '',
          cmt ? escapeHtml(cmt) : '',
        ].filter(Boolean).join(' · ');
        return `
          <div class="adj-item" data-index="${it.index}">
            <div class="adj-item-main">
              <div class="adj-item-route">${escapeHtml(route)}</div>
              <div class="adj-item-meta">${metaParts}</div>
            </div>
            <button class="adj-item-del" data-index="${it.index}" title="삭제">×</button>
          </div>`;
      }).join('');
      listBody.innerHTML = html;
    } catch (e) {
      listBody.innerHTML = `<p style="padding:12px;color:var(--muted)">예외: ${escapeHtml(e.message)}</p>`;
    }
  }

  function toggleList() {
    cache();
    if (!listPanel) return;
    const wasHidden = listPanel.classList.contains('hidden');
    listPanel.classList.toggle('hidden');
    if (wasHidden) refreshList();
  }

  // 모드별 버튼 표시: 신규(creating) vs 편집(editing)
  function updateModeButtons() {
    cache();
    const editing = (editingIndex !== null);
    if (addBtn) addBtn.hidden = editing;
    if (saveBtn) saveBtn.hidden = !editing;
    if (deleteBtn) deleteBtn.hidden = !editing;
  }

  // 선택 진입: index의 항목 값들을 하단 바에 채우고 편집 모드로
  function selectAdjacency(index) {
    cache();
    const item = allAdjacencies.find(x => x.index === index);
    if (!item) return;

    editingIndex = index;
    fromId = item.fromId;
    toId = item.toId;
    // RGB는 백엔드에서 가져와 마스크에 사용
    refreshSelectedProvinceRgbs(item.fromId, item.toId);

    // centroid → 임시 좌표 (선 표시용 / 신규 모드와 동일 처리)
    const c1 = centroidsById ? centroidsById[item.fromId] : null;
    const c2 = centroidsById ? centroidsById[item.toId] : null;
    fromXY = c1 ? [c1[0], c1[1]] : null;
    toXY = c2 ? [c2[0], c2[1]] : null;

    // 필드 값 채움
    typeSel.value = item.type || '';
    throughInput.value = (item.through !== undefined && item.through !== null) ? String(item.through) : '-1';
    // 편집 진입 시 through는 "이미 저장된 사용자 결정"으로 간주 → 자동 채움 안 함
    throughManuallyEdited = true;
    if (throughRefreshBtn) {
      throughRefreshBtn.disabled = false;
      throughRefreshBtn.classList.remove('auto-filled');
    }
    // rule이 현재 옵션 목록에 없으면(다른 모드에서 이식 등) 임시 옵션으로 추가
    if (item.ruleName) {
      const has = Array.from(ruleInput.options).some(o => o.value === item.ruleName);
      if (!has) {
        const opt = document.createElement('option');
        opt.value = item.ruleName;
        opt.textContent = item.ruleName + ' (외부)';
        ruleInput.appendChild(opt);
      }
    }
    ruleInput.value = item.ruleName || '';
    commentInput.value = item.comment || '';

    updateStepStyles();
    updateModeButtons();
    validateRuleLive();
    if (hint) {
      hint.textContent = `편집 중: ${item.fromId} ↔ ${item.toId}. 값 수정 후 [저장] 또는 [삭제].`;
      hint.classList.remove('warn');
      hint.classList.add('ok');
    }
    // 목록 항목 selected 갱신
    if (listBody) {
      listBody.querySelectorAll('.adj-item').forEach(el => {
        const i = parseInt(el.dataset.index, 10);
        el.classList.toggle('selected', i === index);
      });
    }
    render();
  }

  async function refreshSelectedProvinceRgbs(fId, tId) {
    const localFrom = state.provinceRgbById?.get(fId) || null;
    const localTo = state.provinceRgbById?.get(tId) || null;
    if (localFrom) fromRgb = localFrom;
    else {
      try {
        const a = await window.pywebview.api.get_province_rgb(fId);
        if (a && a.ok) fromRgb = a.rgb;
      } catch (_) {}
    }
    if (localTo) toRgb = localTo;
    else {
      try {
        const b = await window.pywebview.api.get_province_rgb(tId);
        if (b && b.ok) toRgb = b.rgb;
      } catch (_) {}
    }
    repaintProvinceMask();
  }

  // 편집 저장
  async function saveEdit() {
    cache();
    if (editingIndex === null) return;
    if (fromId === null || toId === null) {
      hint.textContent = 'From/To가 비어있습니다.';
      hint.classList.add('warn');
      return;
    }
    const ruleVal = ruleInput.value.trim();
    if (ruleVal && !RULE_RE.test(ruleVal)) {
      validateRuleLive();
      return;
    }
    saveBtn.disabled = true;
    try {
      const r = await window.pywebview.api.update_adjacency(
        editingIndex,
        fromId, toId,
        typeSel.value || '',
        parseInt(throughInput.value, 10),
        ruleVal,
        commentInput.value.trim(),
      );
      if (!r || !r.ok) {
        hint.textContent = '저장 실패: ' + (r && r.error ? r.error : 'unknown');
        hint.classList.add('warn');
        return;
      }
      hint.textContent = `✓ 저장됨 (#${editingIndex}).`;
      hint.classList.add('ok');
      await refreshList();   // allAdjacencies 갱신
      // 편집 상태는 유지 (사용자가 연속 수정 후 닫고 싶을 때 ↺)
      render();
    } catch (e) {
      hint.textContent = '저장 중 예외: ' + e.message;
      hint.classList.add('warn');
    } finally {
      saveBtn.disabled = false;
    }
  }

  // 편집 삭제
  async function deleteEdit() {
    cache();
    if (editingIndex === null) return;
    if (!confirm(`이 인접 항목 (#${editingIndex}: ${fromId} ↔ ${toId}) 을 삭제할까요?`)) return;
    const idx = editingIndex;
    deleteBtn.disabled = true;
    try {
      const r = await window.pywebview.api.delete_adjacency(idx);
      if (!r || !r.ok) {
        hint.textContent = '삭제 실패: ' + (r && r.error ? r.error : 'unknown');
        hint.classList.add('warn');
        return;
      }
      hint.textContent = `✓ #${idx} 삭제됨 (남은 ${r.count}개).`;
      hint.classList.add('ok');
      // 선택 해제 후 새 입력 대기 상태로
      clearSelection();
      await refreshList();
      render();
    } catch (e) {
      hint.textContent = '삭제 중 예외: ' + e.message;
      hint.classList.add('warn');
    } finally {
      deleteBtn.disabled = false;
    }
  }

  // Through 자동 추론. force=true면 사용자 수동편집 플래그를 무시하고 강제 실행.
  async function autoFillThrough(force) {
    cache();
    if (fromId === null || toId === null) {
      if (throughRefreshBtn) throughRefreshBtn.disabled = true;
      return;
    }
    if (throughRefreshBtn) throughRefreshBtn.disabled = false;
    if (!force && throughManuallyEdited) return;

    // 새로고침 버튼이면 회전 애니메이션
    if (throughRefreshBtn) {
      throughRefreshBtn.classList.add('spinning');
      throughRefreshBtn.disabled = true;
    }
    try {
      const r = await window.pywebview.api.pick_through_province(fromId, toId);
      if (!r || !r.ok) return;
      const v = (typeof r.through === 'number') ? r.through : -1;
      throughInput.value = String(v);
      // 자동 채워졌음을 시각으로 표시 (다음 사용자 입력 전까지)
      if (throughRefreshBtn) throughRefreshBtn.classList.toggle('auto-filled', v !== -1);
      throughManuallyEdited = false;  // 자동 채움 후엔 다시 플래그 리셋
      // 상태 메시지
      if (hint && v !== -1 && r.via) {
        hint.textContent = `Through 자동 추론: ${v} (via ${r.via})`;
      } else if (hint && v === -1) {
        hint.textContent = 'Through 자동 추론 실패 (사이에 바다/호수 없음). 수동 입력 가능.';
      }
    } catch (_) {
      // 실패는 조용히 — 사용자가 수동 입력하면 됨
    } finally {
      if (throughRefreshBtn) {
        // 다음 프레임에서 클래스 제거 (transition 트리거)
        setTimeout(() => throughRefreshBtn.classList.remove('spinning'), 350);
        throughRefreshBtn.disabled = (fromId === null || toId === null);
      }
    }
  }

  // From/To 칩 클릭 시 해당 단계만 비워 캔버스로 재선택받기.
  // 편집 모드(editingIndex != null)에서도 사용 가능 — 한쪽만 갈아끼우고 [저장]하면 됨.
  function reopenStep(stepNo) {
    cache();
    if (state.mode !== 'adjacency') return;
    if (stepNo === 1) {
      fromId = null;
      fromXY = null;
      fromRgb = null;
    } else if (stepNo === 2) {
      toId = null;
      toXY = null;
      toRgb = null;
    } else {
      return;
    }
    // 한쪽이 비워지면 Through 자동 추론 불가 → 버튼 비활성, 자동 표시 해제
    if (throughRefreshBtn) {
      throughRefreshBtn.disabled = true;
      throughRefreshBtn.classList.remove('auto-filled');
    }
    updateStepStyles();
    updateHint();
    updateAddBtn();
    repaintProvinceMask();
    render();
  }

  // 편집/선택 해제 (cancel과 분리: cancel은 신규 입력 중에도 사용)
  function clearSelection() {
    editingIndex = null;
    fromId = toId = null;
    fromXY = toXY = null;
    fromRgb = toRgb = null;
    throughManuallyEdited = false;
    if (throughRefreshBtn) {
      throughRefreshBtn.disabled = true;
      throughRefreshBtn.classList.remove('auto-filled');
    }
    updateStepStyles();
    updateHint();
    updateAddBtn();
    updateModeButtons();
    if (overlayCanvas) releaseCanvasSurface(overlayCanvas);
    if (listBody) {
      listBody.querySelectorAll('.adj-item.selected').forEach(el => el.classList.remove('selected'));
    }
    render();
  }

  function init() {
    cache();
    if (!addBtn) return;  // 패널이 없으면 작동 안 함
    addBtn.addEventListener('click', add);
    if (saveBtn) saveBtn.addEventListener('click', saveEdit);
    if (deleteBtn) deleteBtn.addEventListener('click', deleteEdit);
    clearBtn.addEventListener('click', cancel);
    ruleInput.addEventListener('input', validateRuleLive);
    // From/To 칩 클릭 → 해당 단계만 재선택
    if (fromEl) fromEl.addEventListener('click', () => reopenStep(1));
    if (toEl) toEl.addEventListener('click', () => reopenStep(2));

    // Through 사용자 직접 수정 감지 (자동 채움 비활성)
    if (throughInput) {
      throughInput.addEventListener('input', () => {
        throughManuallyEdited = true;
        if (throughRefreshBtn) throughRefreshBtn.classList.remove('auto-filled');
      });
    }
    // Through 새로고침 버튼 → 강제 재계산
    if (throughRefreshBtn) {
      throughRefreshBtn.addEventListener('click', () => autoFillThrough(true));
    }
    if (listClose) listClose.addEventListener('click', () => listPanel.classList.add('hidden'));

    // SVG 위의 영구 선 클릭으로 선택
    if (svg) {
      svg.addEventListener('click', (e) => {
        if (state.mode !== 'adjacency') return;
        const hit = e.target.closest('.adj-perm-hit, .adj-perm-line');
        if (!hit) return;
        const idx = parseInt(hit.getAttribute('data-idx'), 10);
        if (Number.isNaN(idx)) return;
        selectAdjacency(idx);
      });
    }
    if (listBody) listBody.addEventListener('click', async (e) => {
      // 삭제 버튼 클릭
      const delBtn = e.target.closest('button.adj-item-del');
      if (delBtn) {
        e.stopPropagation();
        const idx = parseInt(delBtn.dataset.index, 10);
        if (Number.isNaN(idx)) return;
        if (!confirm('이 인접 항목을 삭제할까요?')) return;
        try {
          const r = await window.pywebview.api.delete_adjacency(idx);
          if (!r || !r.ok) {
            alert('삭제 실패: ' + (r && r.error ? r.error : 'unknown'));
            return;
          }
          // 만약 삭제한 항목이 현재 편집 중이면 선택 해제
          if (editingIndex === idx) clearSelection();
          refreshList();
        } catch (err) {
          alert('삭제 중 예외: ' + err.message);
        }
        return;
      }
      // 항목 전체 클릭 → 선택 진입
      const itemEl = e.target.closest('.adj-item');
      if (!itemEl) return;
      const idx = parseInt(itemEl.dataset.index, 10);
      if (Number.isNaN(idx)) return;
      selectAdjacency(idx);
    });
    updateStepStyles();
    updateHint();
    updateAddBtn();
    updateModeButtons();
    // pywebview 준비 후 카운트 가져오기 시도 (지연 호출)
    function tryFetchCount() {
      if (window.pywebview && window.pywebview.api && window.pywebview.api.list_adjacencies) {
        window.pywebview.api.list_adjacencies().then(r => {
          if (r && r.ok) updateCountBadge((r.items || []).length);
        }).catch(() => {});
      }
    }
    window.addEventListener('pywebviewready', tryFetchCount);
    // 이미 준비된 경우 (재실행 등)
    setTimeout(tryFetchCount, 1000);
  }

  // adjacency_rules.txt 의 rule 이름들을 드롭다운에 채움.
  async function populateRuleOptions() {
    cache();
    if (!ruleInput) return;
    let names = [];
    try {
      const r = await window.pywebview.api.list_adjacency_rules();
      if (r && r.ok) names = r.names || [];
    } catch (_) {}
    const current = ruleInput.value;
    const opts = ['<option value="">(없음)</option>'];
    for (const n of names) {
      opts.push(`<option value="${n}">${n}</option>`);
    }
    ruleInput.innerHTML = opts.join('');
    // 기존 값이 옵션에 있으면 유지(편집 중 진입 안전).
    if (current && names.includes(current)) ruleInput.value = current;
  }

  function invalidateCentroids() {
    centroidsById = null;
  }

  // 인접 모드 진입: centroids 로드 + rule 목록 로드 + 영구 인접 목록 로드 → 영구 선 표시.
  async function enter() {
    cache();
    if (!centroidsById && state.supplyCentroids) {
      centroidsById = state.supplyCentroids;
    }
    const loadCentroids = !centroidsById
      ? ensureSupplyCentroids(false).then(c => { centroidsById = c || {}; })
      : Promise.resolve();
    await Promise.all([
      loadCentroids,
      populateRuleOptions(),
      refreshList(),
    ]);
    render();
  }

  document.addEventListener('DOMContentLoaded', init);

  return { handleClick, render, cancel, enter, repaintProvinceMask, invalidateCentroids };
})();

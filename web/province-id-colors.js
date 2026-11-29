'use strict';

function buildProvinceIdPixels({ width, height, pixelBuf, rgbToProvinceId }) {
  const total = width * height;
  const pixels = new Uint8ClampedArray(total * 4);
  let minimumId = Infinity, maximumId = -Infinity;
  for (const [rgb, id] of rgbToProvinceId) {
    if (id <= 0 || rgb === '0,0,0') continue;
    if (id < minimumId) minimumId = id;
    if (id > maximumId) maximumId = id;
  }
  if (minimumId === Infinity || total === 0) return pixels;

  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const packRgba32 = isLE
    ? (r, b) => ((0xff000000 | (b << 16) | r) >>> 0)
    : (r, b) => (((r << 24) | (b << 8) | 0xff) >>> 0);

  let tableSize = 65536;
  const needed = Math.max(64, rgbToProvinceId.size * 2);
  while (tableSize < needed) tableSize <<= 1;
  const mask = tableSize - 1;
  const shift = 32 - Math.round(Math.log2(tableSize));
  const tableKeys = new Int32Array(tableSize).fill(-1);
  const tableColor32 = new Uint32Array(tableSize);

  const span = maximumId > minimumId ? (maximumId - minimumId) : 0;
  for (const [rgb, id] of rgbToProvinceId) {
    if (id <= 0 || rgb === '0,0,0') continue;
    const c1 = rgb.indexOf(',');
    const c2 = rgb.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const red = Number(rgb.slice(0, c1)) & 0xff;
    const green = Number(rgb.slice(c1 + 1, c2)) & 0xff;
    const blue = Number(rgb.slice(c2 + 1)) & 0xff;
    if (red === 0 && green === 0 && blue === 0) continue;
    const ratio = span > 0 ? (id - minimumId) / span : 0;
    const outR = Math.round(255 * (1 - ratio));
    const outB = Math.round(255 * ratio);
    const key = isLE ? ((blue << 16) | (green << 8) | red) : ((red << 16) | (green << 8) | blue);
    let slot = ((key * 2654435761) >>> shift) & mask;
    while (tableKeys[slot] !== -1 && tableKeys[slot] !== key) {
      slot = (slot + 1) & mask;
    }
    tableKeys[slot] = key;
    tableColor32[slot] = packRgba32(outR, outB);
  }

  if (isLE && pixelBuf.byteOffset % 4 === 0 && pixels.byteOffset % 4 === 0) {
    const src32 = new Uint32Array(pixelBuf.buffer, pixelBuf.byteOffset, total);
    const dst32 = new Uint32Array(pixels.buffer, pixels.byteOffset, total);
    let lastKey = -1;
    let lastColor = 0;
    for (let i = 0; i < total; i++) {
      const key = src32[i] & 0x00ffffff;
      if (key === lastKey) {
        if (lastColor !== 0) dst32[i] = lastColor;
        continue;
      }
      lastKey = key;
      if (key === 0) {
        lastColor = 0;
        continue;
      }
      let slot = ((key * 2654435761) >>> shift) & mask;
      let c32 = 0;
      while (true) {
        const tk = tableKeys[slot];
        if (tk === key) {
          c32 = tableColor32[slot];
          break;
        }
        if (tk === -1) break;
        slot = (slot + 1) & mask;
      }
      lastColor = c32;
      if (c32 !== 0) dst32[i] = c32;
    }
  } else {
    for (let i = 0; i < total; i++) {
      const offset = i * 4;
      const key = isLE
        ? ((pixelBuf[offset + 2] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset])
        : ((pixelBuf[offset] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset + 2]);
      if (key === 0) continue;
      let slot = ((key * 2654435761) >>> shift) & mask;
      while (tableKeys[slot] !== -1 && tableKeys[slot] !== key) {
        slot = (slot + 1) & mask;
      }
      if (tableKeys[slot] !== key) continue;
      const c32 = tableColor32[slot];
      pixels[offset] = isLE ? (c32 & 0xff) : ((c32 >>> 24) & 0xff);
      pixels[offset + 2] = isLE ? ((c32 >>> 16) & 0xff) : ((c32 >>> 8) & 0xff);
      pixels[offset + 3] = 255;
    }
  }
  return pixels;
}

class ProvinceIdOverlay {
  constructor(canvas, getMapState) {
    this.canvas = canvas;
    this.getMapState = getMapState;
    this.revision = 0;
    this.readyRevision = -1;
    this.pending = false;
    this.worker = null;
  }

  invalidate() { this.revision++; }

  schedule() {
    const map = this.getMapState();
    const toggle = document.querySelector('#layer-province-id-colors-toggle');
    this.canvas.style.display = 'none';
    if (!toggle.checked || !map.loaded || !map.pixelBuf) return;
    if (this.readyRevision === this.revision) {
      this.canvas.style.transform = `translate(${map.panX}px, ${map.panY}px) scale(${map.zoom})`;
      this.canvas.style.display = 'block';
      return;
    }
    if (this.pending) return;
    try {
      if (!this.worker) {
        this.worker = new Worker('map-overlay-worker.js');
        this.worker.onmessage = ({ data }) => {
          this.pending = false;
          if (data.revision !== this.revision) { this.schedule(); return; }
          if (data.error) { this.fail(data.error); return; }
          const current = this.getMapState();
          this.canvas.width = current.width;
          this.canvas.height = current.height;
          this.canvas.getContext('2d').putImageData(new ImageData(data.fillPixels, current.width, current.height), 0, 0);
          this.readyRevision = data.revision;
          this.schedule();
        };
        this.worker.onerror = event => this.fail(event.message);
      }
      this.pending = true;
      this.worker.postMessage({ kind: 'province', revision: this.revision, map: {
        width: map.width, height: map.height, pixelBuf: map.pixelBuf, rgbToProvinceId: map.rgbToProvinceId,
      } }); // Do not transfer the editable source buffer: it must stay attached.
    } catch (error) { this.fail(error.message); }
  }

  fail(message) {
    this.pending = false;
    this.worker?.terminate();
    this.worker = null;
    document.querySelector('#layer-province-id-colors-toggle').checked = false;
    this.canvas.style.display = 'none';
    setStatus(`프로빈스 번호 색상 표시 실패: ${message}`);
  }
}

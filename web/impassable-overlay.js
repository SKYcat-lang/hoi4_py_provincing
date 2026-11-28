'use strict';

function buildImpassablePixels({ width, height, pixelBuf, rgbToProvinceId,
  assignments, stateById, seaRgbSet, lakeRgbSet }) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const blockedBits = new Uint8Array(1 << 21);
  let hasBlocked = false;

  for (const [rgb, provinceId] of rgbToProvinceId) {
    if (provinceId <= 0 || rgb === '0,0,0' || seaRgbSet.has(rgb) || lakeRgbSet.has(rgb)) continue;
    const sid = assignments.get(provinceId);
    if (sid === undefined || !stateById.get(sid)?.impassable) continue;
    const c1 = rgb.indexOf(',');
    const c2 = rgb.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const red = Number(rgb.slice(0, c1)) & 0xff;
    const green = Number(rgb.slice(c1 + 1, c2)) & 0xff;
    const blue = Number(rgb.slice(c2 + 1)) & 0xff;
    const key = isLE ? ((blue << 16) | (green << 8) | red) : ((red << 16) | (green << 8) | blue);
    blockedBits[key >>> 3] |= 1 << (key & 7);
    hasBlocked = true;
  }

  if (!hasBlocked) return pixels;

  const total = width * height;
  if (isLE && pixelBuf.byteOffset % 4 === 0 && pixels.byteOffset % 4 === 0) {
    const src32 = new Uint32Array(pixelBuf.buffer, pixelBuf.byteOffset, total);
    const dst32 = new Uint32Array(pixels.buffer, pixels.byteOffset, total);
    const dark32 = ((190 << 24) | (30 << 16) | (30 << 8) | 30) >>> 0;
    const light32 = ((160 << 24) | (255 << 16) | (255 << 8) | 255) >>> 0;
    for (let y = 0; y < height; y++) {
      const rowBase = y * width;
      let stripe = y % 12;
      for (let x = 0; x < width; x++) {
        if (stripe < 4) {
          const idx = rowBase + x;
          const key = src32[idx] & 0x00ffffff;
          if (blockedBits[key >>> 3] & (1 << (key & 7))) {
            dst32[idx] = stripe < 2 ? dark32 : light32;
          }
        }
        stripe++;
        if (stripe === 12) stripe = 0;
      }
    }
  } else {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const stripe = (x + y) % 12;
        if (stripe >= 4) continue;
        const offset = (y * width + x) * 4;
        const key = isLE
          ? ((pixelBuf[offset + 2] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset])
          : ((pixelBuf[offset] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset + 2]);
        if (!(blockedBits[key >>> 3] & (1 << (key & 7)))) continue;
        const shade = stripe < 2 ? 30 : 255;
        pixels[offset] = pixels[offset + 1] = pixels[offset + 2] = shade;
        pixels[offset + 3] = stripe < 2 ? 190 : 160;
      }
    }
  }
  return pixels;
}

class ImpassableOverlay {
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
    this.canvas.style.display = 'none';
    if (!document.querySelector('#layer-impassable-toggle').checked || !map.loaded || !map.pixelBuf) return;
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
          try {
            const current = this.getMapState();
            this.canvas.width = current.width;
            this.canvas.height = current.height;
            this.canvas.getContext('2d').putImageData(
              new ImageData(data.fillPixels, current.width, current.height), 0, 0,
            );
            this.readyRevision = data.revision;
            this.schedule();
          } catch (error) { this.fail(error.message); }
        };
        this.worker.onerror = event => this.fail(event.message);
      }
      this.pending = true;
      this.worker.postMessage({ kind: 'impassable', revision: this.revision, map: {
        width: map.width, height: map.height, pixelBuf: map.pixelBuf,
        rgbToProvinceId: map.rgbToProvinceId, assignments: map.assignments,
        stateById: map.stateById, seaRgbSet: map.seaRgbSet, lakeRgbSet: map.lakeRgbSet,
      } }); // Keep the editable source buffer attached to the main thread.
    } catch (error) { this.fail(error.message); }
  }

  fail(message) {
    this.pending = false;
    this.worker?.terminate();
    this.worker = null;
    document.querySelector('#layer-impassable-toggle').checked = false;
    this.canvas.style.display = 'none';
    setStatus(`통행 불가 사선 표시 실패: ${message}`);
  }
}

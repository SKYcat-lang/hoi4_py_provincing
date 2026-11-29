'use strict';

function collectImpassableRgbs({ rgbToProvinceId, assignments, stateById, seaRgbSet, lakeRgbSet }) {
  const impassableStates = new Set();
  if (stateById) {
    for (const [sid, st] of stateById) {
      if (st?.impassable) impassableStates.add(sid);
    }
  }
  if (impassableStates.size === 0) return new Uint32Array(0);

  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const keys = [];
  for (const [rgb, provinceId] of rgbToProvinceId) {
    if (provinceId <= 0 || rgb === '0,0,0' || seaRgbSet.has(rgb) || lakeRgbSet.has(rgb)) continue;
    const sid = assignments.get(provinceId);
    if (sid === undefined || !impassableStates.has(sid)) continue;
    const c1 = rgb.indexOf(',');
    const c2 = rgb.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const red = Number(rgb.slice(0, c1)) & 0xff;
    const green = Number(rgb.slice(c1 + 1, c2)) & 0xff;
    const blue = Number(rgb.slice(c2 + 1)) & 0xff;
    const key = isLE ? ((blue << 16) | (green << 8) | red) : ((red << 16) | (green << 8) | blue);
    keys.push(key >>> 0);
  }
  return Uint32Array.from(keys);
}

function buildImpassableData(map) {
  const { width, height, pixelBuf } = map;
  const pixels = new Uint8ClampedArray(width * height * 4);
  const blockedKeys = map.blockedRgbs instanceof Uint32Array
    ? map.blockedRgbs
    : collectImpassableRgbs(map);
  if (blockedKeys.length === 0) {
    return { fillPixels: pixels, bounds: null };
  }

  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const blockedBits = new Uint8Array(1 << 21);
  for (let i = 0; i < blockedKeys.length; i++) {
    const key = blockedKeys[i];
    blockedBits[key >>> 3] |= 1 << (key & 7);
  }

  let minX = width, minY = height, maxX = -1, maxY = -1;
  const total = width * height;
  if (isLE && pixelBuf.byteOffset % 4 === 0 && pixels.byteOffset % 4 === 0) {
    const src32 = new Uint32Array(pixelBuf.buffer, pixelBuf.byteOffset, total);
    const dst32 = new Uint32Array(pixels.buffer, pixels.byteOffset, total);
    const dark32 = ((190 << 24) | (30 << 16) | (30 << 8) | 30) >>> 0;
    const light32 = ((160 << 24) | (255 << 16) | (255 << 8) | 255) >>> 0;
    for (let y = 0; y < height; y++) {
      const rowBase = y * width;
      let stripe = y % 12;
      let rowHit = false;
      for (let x = 0; x < width; x++) {
        if (stripe < 4) {
          const idx = rowBase + x;
          const key = src32[idx] & 0x00ffffff;
          if (blockedBits[key >>> 3] & (1 << (key & 7))) {
            dst32[idx] = stripe < 2 ? dark32 : light32;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            rowHit = true;
          }
        }
        stripe++;
        if (stripe === 12) stripe = 0;
      }
      if (rowHit) {
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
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
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const bounds = maxX >= minX
    ? { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 }
    : null;
  return { fillPixels: pixels, bounds };
}

function buildImpassablePixels(map) {
  return buildImpassableData(map).fillPixels;
}

function mergeOverlayRects(a, b) {
  if (!a) return b ? { x: b.x, y: b.y, w: b.w, h: b.h } : null;
  if (!b) return { x: a.x, y: a.y, w: a.w, h: a.h };
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

class ImpassableOverlay {
  constructor(canvas, getMapState) {
    this.canvas = canvas;
    this.getMapState = getMapState;
    this.revision = 0;
    this.readyRevision = -1;
    this.pending = false;
    this.worker = null;
    this.imageData = null;
    this.pendingPatchBounds = null;
    this.drawnBounds = null;
    this.emptyResult = false;
  }

  invalidate() {
    this.revision++;
    this.imageData = null;
    this.pendingPatchBounds = null;
    this.emptyResult = false;
  }

  _mergePendingBounds(bounds) {
    if (!this.pendingPatchBounds) {
      this.pendingPatchBounds = {
        minX: bounds.minX,
        minY: bounds.minY,
        maxX: bounds.maxX,
        maxY: bounds.maxY,
      };
      return;
    }
    if (bounds.minX < this.pendingPatchBounds.minX) this.pendingPatchBounds.minX = bounds.minX;
    if (bounds.minY < this.pendingPatchBounds.minY) this.pendingPatchBounds.minY = bounds.minY;
    if (bounds.maxX > this.pendingPatchBounds.maxX) this.pendingPatchBounds.maxX = bounds.maxX;
    if (bounds.maxY > this.pendingPatchBounds.maxY) this.pendingPatchBounds.maxY = bounds.maxY;
  }

  _applyPatchToImageData(bounds, map) {
    if (!bounds || !this.imageData || !this.imageData.data) return null;
    const width = map.width;
    const height = map.height;
    const x0 = Math.max(0, bounds.minX);
    const y0 = Math.max(0, bounds.minY);
    const x1 = Math.min(width - 1, bounds.maxX);
    const y1 = Math.min(height - 1, bounds.maxY);
    if (x0 > x1 || y0 > y1) return null;

    const dst = this.imageData.data;
    const src = map.pixelBuf;
    const rgbToPid = map.rgbToProvinceId;
    const assignments = map.assignments;
    const stateById = map.stateById;
    const seaRgbSet = map.seaRgbSet;
    const lakeRgbSet = map.lakeRgbSet;

    let cMinX = width, cMinY = height, cMaxX = -1, cMaxY = -1;
    let lastPacked = -1;
    let lastBlocked = false;

    for (let y = y0; y <= y1; y++) {
      const rowBase = y * width;
      for (let x = x0; x <= x1; x++) {
        const stripe = (x + y) % 12;
        const offset = (rowBase + x) * 4;
        let nr = 0, ng = 0, nb = 0, na = 0;
        if (stripe < 4) {
          const r = src[offset];
          const g = src[offset + 1];
          const b = src[offset + 2];
          const packed = (r << 16) | (g << 8) | b;
          let blocked;
          if (packed === lastPacked) {
            blocked = lastBlocked;
          } else {
            lastPacked = packed;
            if (packed === 0) {
              blocked = false;
            } else {
              const rgb = `${r},${g},${b}`;
              const pid = rgbToPid.get(rgb);
              const sid = (pid !== undefined && pid > 0 && !seaRgbSet.has(rgb) && !lakeRgbSet.has(rgb))
                ? assignments.get(pid)
                : undefined;
              blocked = Boolean(sid !== undefined && stateById.get(sid)?.impassable);
            }
            lastBlocked = blocked;
          }
          if (blocked) {
            nr = ng = nb = stripe < 2 ? 30 : 255;
            na = stripe < 2 ? 190 : 160;
          }
        }
        if (dst[offset] !== nr || dst[offset + 1] !== ng ||
            dst[offset + 2] !== nb || dst[offset + 3] !== na) {
          dst[offset] = nr;
          dst[offset + 1] = ng;
          dst[offset + 2] = nb;
          dst[offset + 3] = na;
          if (x < cMinX) cMinX = x;
          if (y < cMinY) cMinY = y;
          if (x > cMaxX) cMaxX = x;
          if (y > cMaxY) cMaxY = y;
        }
      }
    }
    return cMaxX >= cMinX ? { x: cMinX, y: cMinY, w: cMaxX - cMinX + 1, h: cMaxY - cMinY + 1 } : null;
  }

  patchBounds(bounds) {
    const toggle = document.querySelector('#layer-impassable-toggle');
    const map = this.getMapState();
    if (!bounds || !toggle || !toggle.checked || !map.loaded || !map.pixelBuf) {
      this.invalidate();
      return;
    }
    if (this.pending) {
      this._mergePendingBounds(bounds);
      return;
    }
    if (this.emptyResult && this.readyRevision === this.revision) {
      return;
    }
    if (this.readyRevision !== this.revision || !this.imageData || !this.imageData.data) {
      this.invalidate();
      return;
    }
    const changed = this._applyPatchToImageData(bounds, map);
    if (changed) {
      this.canvas.getContext('2d').putImageData(
        this.imageData, 0, 0, changed.x, changed.y, changed.w, changed.h,
      );
      this.drawnBounds = mergeOverlayRects(this.drawnBounds, changed);
    }
  }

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
      const blockedRgbs = collectImpassableRgbs(map);
      if (blockedRgbs.length === 0) {
        if (this.drawnBounds) {
          const ctx = this.canvas.getContext('2d');
          if (ctx?.clearRect) {
            ctx.clearRect(this.drawnBounds.x, this.drawnBounds.y, this.drawnBounds.w, this.drawnBounds.h);
          }
          this.drawnBounds = null;
        }
        this.imageData = null;
        this.emptyResult = true;
        this.readyRevision = this.revision;
        this.canvas.style.transform = `translate(${map.panX}px, ${map.panY}px) scale(${map.zoom})`;
        this.canvas.style.display = 'block';
        return;
      }
      if (!this.worker) {
        this.worker = new Worker('map-overlay-worker.js');
        this.worker.onmessage = ({ data }) => {
          this.pending = false;
          if (data.revision !== this.revision) { this.schedule(); return; }
          if (data.error) { this.fail(data.error); return; }
          try {
            const current = this.getMapState();
            let resized = false;
            if (this.canvas.width !== current.width) {
              this.canvas.width = current.width;
              resized = true;
            }
            if (this.canvas.height !== current.height) {
              this.canvas.height = current.height;
              resized = true;
            }
            this.imageData = new ImageData(data.fillPixels, current.width, current.height);
            let uploadRect = data.bounds;
            if (this.pendingPatchBounds) {
              const pendingBounds = this.pendingPatchBounds;
              this.pendingPatchBounds = null;
              const patchRect = this._applyPatchToImageData(pendingBounds, current);
              if (uploadRect !== undefined) {
                uploadRect = mergeOverlayRects(uploadRect, patchRect);
              }
            }
            const ctx = this.canvas.getContext('2d');
            if (uploadRect === undefined) {
              ctx.putImageData(this.imageData, 0, 0);
              this.drawnBounds = { x: 0, y: 0, w: current.width, h: current.height };
            } else {
              if (!resized && this.drawnBounds && ctx?.clearRect) {
                ctx.clearRect(this.drawnBounds.x, this.drawnBounds.y, this.drawnBounds.w, this.drawnBounds.h);
              }
              if (uploadRect) {
                ctx.putImageData(
                  this.imageData, 0, 0,
                  uploadRect.x, uploadRect.y, uploadRect.w, uploadRect.h,
                );
                this.drawnBounds = uploadRect;
              } else {
                this.drawnBounds = null;
              }
            }
            this.emptyResult = false;
            this.readyRevision = data.revision;
            this.schedule();
          } catch (error) { this.fail(error.message); }
        };
        this.worker.onerror = event => this.fail(event.message);
      }
      this.pending = true;
      this.worker.postMessage({ kind: 'impassable', revision: this.revision, map: {
        width: map.width, height: map.height, pixelBuf: map.pixelBuf, blockedRgbs,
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

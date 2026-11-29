'use strict';

// Worker-only map scans. Pan/zoom only reuse the resulting GPU buffer.
function buildCountryOverlayData(mapState, { includeBorders = true, includeColors = true } = {}) {
  const { width, height, pixelBuf } = mapState;
  const total = width * height;
  const fillPixels = includeColors ? new Uint8ClampedArray(total * 4) : null;

  const isLE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
  const packRgba32 = isLE
    ? (r, g, b) => ((0xff000000 | (b << 16) | (g << 8) | r) >>> 0)
    : (r, g, b) => (((r << 24) | (g << 16) | (b << 8) | 0xff) >>> 0);

  let tableSize = 65536;
  const needed = Math.max(64, mapState.rgbToProvinceId.size * 2);
  while (tableSize < needed) tableSize <<= 1;
  const mask = tableSize - 1;
  const shift = 32 - Math.round(Math.log2(tableSize));
  const tableKeys = new Int32Array(tableSize).fill(-1);
  const tableIds = new Uint32Array(tableSize);
  const tableColor32 = includeColors ? new Uint32Array(tableSize) : null;
  const tableMissingIdx = includeColors ? new Int32Array(tableSize).fill(-1) : null;

  const countryIdByTag = new Map();
  const missingTagList = [];
  const missingTagIdx = new Map();
  let hasAnyCountry = false;

  for (const [rgbKey, provinceId] of mapState.rgbToProvinceId) {
    const stateId = mapState.assignments.get(provinceId);
    if (stateId === undefined) continue;
    const owner = mapState.stateById.get(stateId)?.owner;
    if (!owner || mapState.seaRgbSet.has(rgbKey) || mapState.lakeRgbSet.has(rgbKey)) continue;
    const c1 = rgbKey.indexOf(',');
    const c2 = rgbKey.indexOf(',', c1 + 1);
    if (c1 < 0 || c2 < 0) continue;
    const red = Number(rgbKey.slice(0, c1)) & 0xff;
    const green = Number(rgbKey.slice(c1 + 1, c2)) & 0xff;
    const blue = Number(rgbKey.slice(c2 + 1)) & 0xff;
    if (red === 0 && green === 0 && blue === 0) continue;

    let cid = countryIdByTag.get(owner);
    if (cid === undefined) {
      cid = countryIdByTag.size + 1;
      countryIdByTag.set(owner, cid);
    }
    const key = isLE ? ((blue << 16) | (green << 8) | red) : ((red << 16) | (green << 8) | blue);
    let slot = ((key * 2654435761) >>> shift) & mask;
    while (tableKeys[slot] !== -1 && tableKeys[slot] !== key) {
      slot = (slot + 1) & mask;
    }
    tableKeys[slot] = key;
    tableIds[slot] = cid;
    hasAnyCountry = true;

    if (includeColors) {
      const color = mapState.countryColors.get(owner);
      if (color) {
        tableColor32[slot] = packRgba32(color[0], color[1], color[2]);
      } else {
        let mIdx = missingTagIdx.get(owner);
        if (mIdx === undefined) {
          mIdx = missingTagList.length;
          missingTagIdx.set(owner, mIdx);
          missingTagList.push(owner);
        }
        tableMissingIdx[slot] = mIdx;
      }
    }
  }

  const maxCid = countryIdByTag.size;
  const countryIds = includeBorders
    ? (maxCid <= 65535 ? new Uint16Array(total) : new Uint32Array(total))
    : null;
  const seenMissing = includeColors && missingTagList.length
    ? new Uint8Array(missingTagList.length)
    : null;

  if (hasAnyCountry && total > 0) {
    if (isLE && pixelBuf.byteOffset % 4 === 0 && (!fillPixels || fillPixels.byteOffset % 4 === 0)) {
      const src32 = new Uint32Array(pixelBuf.buffer, pixelBuf.byteOffset, total);
      const dst32 = fillPixels ? new Uint32Array(fillPixels.buffer, fillPixels.byteOffset, total) : null;
      let lastKey = -1;
      let lastId = 0;
      let lastColor = 0;
      let lastMiss = -1;

      for (let pixel = 0; pixel < total; pixel++) {
        const key = src32[pixel] & 0x00ffffff;
        if (key === lastKey) {
          if (lastId !== 0) {
            if (countryIds) countryIds[pixel] = lastId;
            if (dst32 && lastColor !== 0) dst32[pixel] = lastColor;
          }
          continue;
        }
        lastKey = key;
        if (key === 0) {
          lastId = 0;
          lastColor = 0;
          lastMiss = -1;
          continue;
        }
        let slot = ((key * 2654435761) >>> shift) & mask;
        let cid = 0;
        let c32 = 0;
        let mIdx = -1;
        while (true) {
          const tk = tableKeys[slot];
          if (tk === key) {
            cid = tableIds[slot];
            if (tableColor32) {
              c32 = tableColor32[slot];
              mIdx = tableMissingIdx[slot];
            }
            break;
          }
          if (tk === -1) break;
          slot = (slot + 1) & mask;
        }
        lastId = cid;
        lastColor = c32;
        lastMiss = mIdx;
        if (cid !== 0) {
          if (countryIds) countryIds[pixel] = cid;
          if (dst32) {
            if (c32 !== 0) dst32[pixel] = c32;
            else if (seenMissing && lastMiss >= 0) seenMissing[lastMiss] = 1;
          }
        }
      }
    } else {
      for (let pixel = 0; pixel < total; pixel++) {
        const offset = pixel * 4;
        const key = isLE
          ? ((pixelBuf[offset + 2] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset])
          : ((pixelBuf[offset] << 16) | (pixelBuf[offset + 1] << 8) | pixelBuf[offset + 2]);
        if (key === 0) continue;
        let slot = ((key * 2654435761) >>> shift) & mask;
        while (tableKeys[slot] !== -1 && tableKeys[slot] !== key) {
          slot = (slot + 1) & mask;
        }
        if (tableKeys[slot] !== key) continue;
        const cid = tableIds[slot];
        if (countryIds) countryIds[pixel] = cid;
        if (fillPixels) {
          const mIdx = tableMissingIdx[slot];
          if (mIdx >= 0) {
            if (seenMissing) seenMissing[mIdx] = 1;
            continue;
          }
          const c32 = tableColor32[slot];
          fillPixels[offset] = isLE ? (c32 & 0xff) : ((c32 >>> 24) & 0xff);
          fillPixels[offset + 1] = isLE ? ((c32 >>> 8) & 0xff) : ((c32 >>> 16) & 0xff);
          fillPixels[offset + 2] = isLE ? ((c32 >>> 16) & 0xff) : ((c32 >>> 8) & 0xff);
          fillPixels[offset + 3] = 255;
        }
      }
    }
  }

  let borderSegments = null;
  if (countryIds) {
    let segBuf = new Float32Array(32768);
    let segLen = 0;
    const verticalStarts = new Int32Array(width + 1).fill(-1);

    const pushSeg = (x1, y1, x2, y2) => {
      if (segLen + 4 > segBuf.length) {
        const grown = new Float32Array(segBuf.length * 2);
        grown.set(segBuf);
        segBuf = grown;
      }
      segBuf[segLen++] = x1;
      segBuf[segLen++] = y1;
      segBuf[segLen++] = x2;
      segBuf[segLen++] = y2;
    };

    if (width > 0 && height > 0) {
      for (let y = 0; y < height; y++) {
        let horizontalStart = -1;
        const row = y * width;
        const aboveRow = row - width;

        // x === 0 (world seam wraps to width - 1)
        let below = countryIds[row];
        const above0 = y > 0 ? countryIds[aboveRow] : 0;
        if (above0 !== below) horizontalStart = 0;
        const left0 = countryIds[row + width - 1];
        if (left0 !== below) {
          if (verticalStarts[0] < 0) verticalStarts[0] = y;
        } else if (verticalStarts[0] >= 0) {
          pushSeg(0, verticalStarts[0], 0, y);
          verticalStarts[0] = -1;
        }
        let prevBelow = below;

        if (y === 0) {
          for (let x = 1; x < width; x++) {
            below = countryIds[row + x];
            if (below !== 0) {
              if (horizontalStart < 0) horizontalStart = x;
            } else if (horizontalStart >= 0) {
              pushSeg(horizontalStart, 0, x, 0);
              horizontalStart = -1;
            }
            if (prevBelow !== below) {
              if (verticalStarts[x] < 0) verticalStarts[x] = 0;
            }
            prevBelow = below;
          }
        } else {
          for (let x = 1; x < width; x++) {
            below = countryIds[row + x];
            const above = countryIds[aboveRow + x];
            if (above !== below) {
              if (horizontalStart < 0) horizontalStart = x;
            } else if (horizontalStart >= 0) {
              pushSeg(horizontalStart, y, x, y);
              horizontalStart = -1;
            }
            const vs = verticalStarts[x];
            if (prevBelow !== below) {
              if (vs < 0) verticalStarts[x] = y;
            } else if (vs >= 0) {
              pushSeg(x, vs, x, y);
              verticalStarts[x] = -1;
            }
            prevBelow = below;
          }
        }

        // x === width: flush horizontal run + world seam right edge
        if (horizontalStart >= 0) {
          pushSeg(horizontalStart, y, width, y);
        }
        const rightSeam = countryIds[row];
        const vsW = verticalStarts[width];
        if (prevBelow !== rightSeam) {
          if (vsW < 0) verticalStarts[width] = y;
        } else if (vsW >= 0) {
          pushSeg(width, vsW, width, y);
          verticalStarts[width] = -1;
        }
      }

      // y === height: bottom map edge + flush any open vertical segments
      let horizontalStart = -1;
      const lastRow = (height - 1) * width;
      for (let x = 0; x < width; x++) {
        if (countryIds[lastRow + x] !== 0) {
          if (horizontalStart < 0) horizontalStart = x;
        } else if (horizontalStart >= 0) {
          pushSeg(horizontalStart, height, x, height);
          horizontalStart = -1;
        }
        const vs = verticalStarts[x];
        if (vs >= 0) {
          pushSeg(x, vs, x, height);
          verticalStarts[x] = -1;
        }
      }
      if (horizontalStart >= 0) {
        pushSeg(horizontalStart, height, width, height);
      }
      if (verticalStarts[width] >= 0) {
        pushSeg(width, verticalStarts[width], width, height);
      }
    }
    borderSegments = segBuf.slice(0, segLen);
  }

  const missingColors = [];
  if (seenMissing) {
    for (let i = 0; i < seenMissing.length; i++) {
      if (seenMissing[i]) missingColors.push(missingTagList[i]);
    }
    missingColors.sort();
  }
  return { fillPixels, borderSegments, missingColors };
}

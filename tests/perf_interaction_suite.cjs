'use strict';
/**
 * Full-scale (5632x2048) real-browser (Edge/WebView2 Chromium) + live Python Api()
 * benchmark for real-time drawing strokes, stroke-end blocking, and all 12 editor modes.
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const PYTHON = path.join(ROOT, '.venv', 'Scripts', 'python.exe');
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

function findEdgeBinary() {
  for (const p of EDGE_CANDIDATES) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Microsoft Edge binary not found');
}

function waitForLine(stream, prefix, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for "${prefix}". Output so far:\n${buffer}`));
    }, timeoutMs);
    const onData = chunk => {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      for (const line of lines) {
        if (line.includes(prefix)) {
          clearTimeout(timer);
          stream.off('data', onData);
          resolve(line.trim());
          return;
        }
      }
    };
    stream.on('data', onData);
  });
}

class CdpSession {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', event => {
      const msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  async evaluate(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Browser exception: ${res.exceptionDetails.text} ` +
        `${res.exceptionDetails.exception?.description || ''}`,
      );
    }
    return res.result?.value;
  }

  close() {
    try { this.ws.close(); } catch (_) {}
  }
}

async function run() {
  const edgeBin = findEdgeBinary();
  const edgeUserDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoi4_edge_cdp_'));
  let pyProc = null;
  let edgeProc = null;
  let cdp = null;

  try {
    // 1) Start disposable 5632x2048 fixture server
    pyProc = spawn(
      PYTHON,
      ['-B', path.join(ROOT, 'tests', 'perf_interaction_server.py')],
      {
        cwd: ROOT,
        env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    let pyErr = '';
    pyProc.stderr.on('data', d => { pyErr += d.toString(); });
    const readyLine = await waitForLine(pyProc.stdout, 'READY ', 60000);
    const serverUrl = readyLine.slice(readyLine.indexOf('READY ') + 6).trim();

    // 2) Start Headless Edge (same Chromium/WebView2 engine as pywebview on Windows)
    edgeProc = spawn(
      edgeBin,
      [
        '--headless=new',
        '--remote-debugging-port=0',
        `--user-data-dir=${edgeUserDir}`,
        '--window-size=1440,1000',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--disable-hang-monitor',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    const wsLine = await waitForLine(edgeProc.stderr, 'DevTools listening on ws://', 30000);
    const browserWsUrl = wsLine.slice(wsLine.indexOf('ws://')).trim();
    const portMatch = browserWsUrl.match(/:(\d+)\//);
    const debugPort = portMatch[1];

    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json());
    const pageTarget = targets.find(t => t.type === 'page');
    if (!pageTarget) throw new Error('No page target found in Edge');

    cdp = new CdpSession(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');

    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        window.pywebview = {
          api: new Proxy({}, {
            get: (_, method) => (...args) =>
              fetch('/api/' + method, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(args),
              }).then(r => r.json())
          })
        };
      `,
    });

    await cdp.send('Page.navigate', { url: `${serverUrl}/index.html` });

    // Wait for page DOM + scripts ready, then fire pywebviewready and load 5632x2048 map
    await cdp.evaluate(`
      (async () => {
        while (typeof onOpenClick !== 'function') {
          await new Promise(r => setTimeout(r, 20));
        }
        window.dispatchEvent(new Event('pywebviewready'));
      })()
    `);

    const openMs = await cdp.evaluate(`
      (async () => {
        const t0 = performance.now();
        await onOpenClick();
        return Number((performance.now() - t0).toFixed(2));
      })()
    `);

    // Execute the full in-browser benchmark script
    const metrics = await cdp.evaluate(`
      (async () => {
        const round2 = v => Number(v.toFixed(2));
        const stats = arr => {
          const sorted = [...arr].sort((a, b) => a - b);
          const mean = arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
          const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] || 0;
          const max = sorted[sorted.length - 1] || 0;
          const dropped = arr.filter(t => t > 16.67).length;
          return {
            mean: round2(mean),
            p95: round2(p95),
            max: round2(max),
            dropped,
          };
        };
        const nextFrame = () => new Promise(r => requestAnimationFrame(() => r()));

        const coords = await window.pywebview.api.__find_sample_coords();
        if (!coords || !coords.ok || !coords.land1) {
          throw new Error('Failed to locate sample coordinates: ' + JSON.stringify(coords));
        }
        const L1 = coords.land1;
        const L2 = coords.land2;
        const L3 = coords.land3;
        const SEA = coords.sea;

        // Center viewport zoomed-in (zoom = 4) around L1 so strokes happen in realistic zoomed view
        const centerOn = (mx, my, z = 4) => {
          const wrap = document.querySelector('#canvas-area');
          state.zoom = z;
          state.panX = wrap.clientWidth / 2 - mx * z;
          state.panY = wrap.clientHeight / 2 - my * z;
          applyTransform();
        };
        const mapToClient = (mx, my) => {
          const rect = canvas.getBoundingClientRect();
          return [
            rect.left + (mx + 0.5) * state.zoom,
            rect.top + (my + 0.5) * state.zoom,
          ];
        };

        const out = {
          map_size: state.width + 'x' + state.height,
          open_map_e2e_ms: ${openMs},
        };

        // Enable both province & state borders during stroke benchmarks (common user setup!)
        document.querySelector('#layer-province-border-toggle').checked = true;
        document.querySelector('#layer-state-border-toggle').checked = true;
        refreshProvinceBorders(true);
        await nextFrame();

        // ---------------- 1. Province Mode & Real-Time Brush Stroke ----------------
        setMode('province');
        setTool('brush');
        centerOn(L1.x, L1.y, 4);
        await onPickColorClick();
        await nextFrame();

        // 60-step brush stroke inside L1 (zig-zagging within a 10x6 box of L1)
        {
          const stepTimes = [];
          const [sx, sy] = mapToClient(L1.x, L1.y);
          const tDown0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          stepTimes.push(performance.now() - tDown0);

          for (let i = 1; i <= 60; i++) {
            const dx = i % 11;
            const dy = Math.floor(i / 11) % 3;
            const [cx, cy] = mapToClient(L1.x + dx, L1.y + dy);
            const t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            stepTimes.push(performance.now() - t0);
          }
          const st = stats(stepTimes);
          out.province_stroke_step_mean_ms = st.mean;
          out.province_stroke_step_p95_ms = st.p95;
          out.province_stroke_step_max_ms = st.max;
          out.province_stroke_dropped_frames = st.dropped;

          const tUp0 = performance.now();
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          if (provinceBorderFrame) {
            await nextFrame();
          }
          out.province_stroke_end_ms = round2(performance.now() - tUp0);

          // Undo & Redo of that stroke
          let t0 = performance.now();
          await undo();
          if (provinceBorderFrame) await nextFrame();
          out.province_undo_ms = round2(performance.now() - t0);

          t0 = performance.now();
          await redo();
          if (provinceBorderFrame) await nextFrame();
          out.province_redo_ms = round2(performance.now() - t0);

          await undo();
          if (provinceBorderFrame) await nextFrame();
        }

        // Province stroke while Country Colors overlay is enabled!
        {
          const ccToggle = document.querySelector('#layer-country-colors-toggle');
          ccToggle.checked = true;
          refreshMapBase();
          countryOverlay.schedule();
          const waitStart = performance.now();
          while (countryOverlay.fillRevision !== countryOverlay.revision && performance.now() - waitStart < 5000) {
            await new Promise(r => setTimeout(r, 15));
          }
          await onPickColorClick();
          const stepTimes = [];
          const [sx, sy] = mapToClient(L1.x, L1.y);
          let t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          stepTimes.push(performance.now() - t0);
          for (let i = 1; i <= 30; i++) {
            const dx = i % 10;
            const dy = Math.floor(i / 10) % 2;
            const [cx, cy] = mapToClient(L1.x + dx, L1.y + dy);
            t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            stepTimes.push(performance.now() - t0);
          }
          out.province_stroke_country_colors_step_mean_ms = stats(stepTimes).mean;
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          await undo();
          ccToggle.checked = false;
          refreshMapBase();
          await nextFrame();
        }

        // Eyedropper, Flood Fill, Delete/Absorb
        {
          const [sx, sy] = mapToClient(L1.x, L1.y);
          let t0 = performance.now();
          onMouseDown({ button: 2, clientX: sx, clientY: sy });
          await onMouseUp({ button: 2, clientX: sx, clientY: sy });
          out.province_eyedropper_ms = round2(performance.now() - t0);

          await onPickColorClick();
          t0 = performance.now();
          await performFloodFill(L1.x, L1.y);
          out.province_flood_fill_e2e_ms = round2(performance.now() - t0);
          await undo();

          // Paint a small 8x8 custom province inside L1 and absorb it via Delete
          await onPickColorClick();
          const [nr, ng, nb] = state.currentRgb;
          const patchPixels = [];
          const patchChanges = [];
          for (let dy = 0; dy < 8; dy++) {
            for (let dx = 0; dx < 8; dx++) {
              const px = L1.x + dx, py = L1.y + dy;
              const cur = getPixel(px, py);
              patchChanges.push([px, py, cur[0], cur[1], cur[2]]);
              patchPixels.push([px, py]);
              setPixelRaw(px, py, nr, ng, nb);
            }
          }
          flushCanvas();
          await window.pywebview.api.apply_stroke(patchPixels, state.currentRgb, false, false);
          state.lastCursorXY = [L1.x + 2, L1.y + 2];
          t0 = performance.now();
          await deleteProvinceUnderCursor();
          out.province_delete_absorb_e2e_ms = round2(performance.now() - t0);
          // Restore original pixels cleanly
          await syncPixelGroupToBackend(patchChanges);
          for (const [px, py, r, g, b] of patchChanges) setPixelRaw(px, py, r, g, b);
          flushCanvas();
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- Global Viewport: Pan, Pan+Markers, Zoom, Hover ----------------
        {
          const [sx, sy] = mapToClient(L1.x, L1.y);
          onMouseDown({ button: 2, clientX: sx, clientY: sy });
          const panTimes = [];
          for (let i = 1; i <= 30; i++) {
            const t0 = performance.now();
            onMouseMove({ clientX: sx + i * 6, clientY: sy + i * 3 });
            panTimes.push(performance.now() - t0);
          }
          await onMouseUp({ button: 2, clientX: sx + 180, clientY: sy + 90 });
          out.pan_step_mean_ms = stats(panTimes).mean;

          // Pan with 400 visible X-crossing markers in viewport
          centerOn(L1.x, L1.y, 2);
          const fakeMarkers = [];
          for (let i = 0; i < 400; i++) {
            fakeMarkers.push([L1.x - 100 + (i % 25) * 8, L1.y - 60 + Math.floor(i / 25) * 8]);
          }
          setXcrossings(fakeMarkers);
          onMouseDown({ button: 2, clientX: sx, clientY: sy });
          const panMarkerTimes = [];
          for (let i = 1; i <= 30; i++) {
            const t0 = performance.now();
            onMouseMove({ clientX: sx + i * 4, clientY: sy + i * 2 });
            panMarkerTimes.push(performance.now() - t0);
          }
          await onMouseUp({ button: 2, clientX: sx + 120, clientY: sy + 60 });
          out.pan_with_markers_mean_ms = stats(panMarkerTimes).mean;
          setXcrossings([]);

          centerOn(L1.x, L1.y, 2);
          const zoomTimes = [];
          for (let i = 0; i < 20; i++) {
            const t0 = performance.now();
            onWheel({
              target: canvas,
              clientX: sx,
              clientY: sy,
              deltaY: i % 2 === 0 ? -100 : 100,
              preventDefault() {},
            });
            zoomTimes.push(performance.now() - t0);
          }
          out.zoom_wheel_mean_ms = stats(zoomTimes).mean;

          centerOn(L1.x, L1.y, 4);
          const hoverTimes = [];
          for (let i = 0; i < 60; i++) {
            const [cx, cy] = mapToClient(L1.x + (i % 15), L1.y + (i % 7));
            const t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            hoverTimes.push(performance.now() - t0);
          }
          out.hover_mousemove_mean_ms = stats(hoverTimes).mean;
        }

        // ---------------- 2. Split Mode ----------------
        {
          let t0 = performance.now();
          setMode('split');
          out.tab_split_enter_ms = round2(performance.now() - t0);

          const [sx, sy] = mapToClient(L1.x, L1.y);
          t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          out.split_select_click_ms = round2(performance.now() - t0);

          document.querySelector('#split-avg-input').value = '80';
          t0 = performance.now();
          await runAutoSplit();
          out.split_run_e2e_ms = round2(performance.now() - t0);

          if (state.undoStack.length > 0) {
            t0 = performance.now();
            await undo();
            out.split_undo_e2e_ms = round2(performance.now() - t0);
          } else {
            out.split_undo_e2e_ms = 0;
          }
          document.querySelector('#split-avg-input').value = '5000';
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 3. Province Move Mode ----------------
        {
          let t0 = performance.now();
          setMode('move');
          out.tab_move_enter_ms = round2(performance.now() - t0);

          t0 = performance.now();
          selectProvinceForMove(L1.x, L1.y);
          renderSelectionOverlay();
          out.move_select_province_ms = round2(performance.now() - t0);

          t0 = performance.now();
          beginProvinceMoveDrag(L1.x, L1.y);
          out.move_drag_begin_ms = round2(performance.now() - t0);

          const dragTimes = [];
          for (let i = 1; i <= 20; i++) {
            const ts = performance.now();
            updateProvinceMoveDrag(L1.x + (i % 5) + 1, L1.y + (i % 3) + 1);
            dragTimes.push(performance.now() - ts);
          }
          out.move_drag_step_mean_ms = stats(dragTimes).mean;

          updateProvinceMoveDrag(L1.x + 2, L1.y + 1);
          t0 = performance.now();
          await finishProvinceMoveDrag();
          out.move_drag_commit_e2e_ms = round2(performance.now() - t0);

          await undo();
          clearProvinceMoveSelection();
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 4. State Mode ----------------
        {
          let t0 = performance.now();
          setMode('state');
          out.tab_state_enter_ms = round2(performance.now() - t0);

          t0 = performance.now();
          await handleStateModeClick(L1.x, L1.y, false);
          out.state_click_select_e2e_ms = round2(performance.now() - t0);

          // Unassign L2 then Shift+click assign L2 to L1's state, then restore
          const origL2State = state.assignments.get(L2.id);
          t0 = performance.now();
          await handleStateModeClick(L2.x, L2.y, true);
          out.state_shift_assign_e2e_ms = round2(performance.now() - t0);

          t0 = performance.now();
          await unassignAreaAtPixel(L2.x, L2.y, 'state');
          out.state_right_unassign_e2e_ms = round2(performance.now() - t0);

          if (origL2State !== undefined) {
            await window.pywebview.api.assign_province_to_state(L2.id, origL2State);
            state.assignments.set(L2.id, origL2State);
            refreshStateImageIfActive();
          }

          t0 = performance.now();
          await openStateHistoryEditor();
          out.state_history_open_e2e_ms = round2(performance.now() - t0);
          closeStateHistoryEditor();
        }

        // ---------------- 5. Strategic Region Mode ----------------
        {
          let t0 = performance.now();
          setMode('region');
          out.tab_region_enter_ms = round2(performance.now() - t0);

          t0 = performance.now();
          await handleStrategicRegionModeClick(L1.x, L1.y, false);
          out.region_click_select_e2e_ms = round2(performance.now() - t0);

          const origReg = state.regionAssignments.get(L2.id);
          if (state.selectedRegionId !== null) {
            t0 = performance.now();
            await handleStrategicRegionModeClick(L2.x, L2.y, true);
            out.region_shift_assign_e2e_ms = round2(performance.now() - t0);

            t0 = performance.now();
            await unassignAreaAtPixel(L2.x, L2.y, 'region');
            out.region_right_unassign_e2e_ms = round2(performance.now() - t0);

            if (origReg !== undefined) {
              await window.pywebview.api.assign_province_to_strategic_region(L2.id, origReg);
              state.regionAssignments.set(L2.id, origReg);
              refreshRegionImageIfActive();
            }
          } else {
            out.region_shift_assign_e2e_ms = 0;
            out.region_right_unassign_e2e_ms = 0;
          }
        }

        // Tab switch back to province from region vs from split
        {
          let t0 = performance.now();
          setMode('province');
          out.tab_province_from_region_ms = round2(performance.now() - t0);

          setMode('split');
          t0 = performance.now();
          setMode('province');
          out.tab_province_from_split_ms = round2(performance.now() - t0);
        }

        // ---------------- 6. Reference Image Layer Mode ----------------
        {
          let t0 = performance.now();
          setMode('reference');
          out.tab_reference_enter_ms = round2(performance.now() - t0);

          // Add a tiny synthetic PNG blob as reference layer and drag/transform it 30 steps
          const tmpCnv = document.createElement('canvas');
          tmpCnv.width = 128;
          tmpCnv.height = 128;
          const blob = await new Promise(r => tmpCnv.toBlob(r, 'image/png'));
          const file = new File([blob], 'ref_test.png', { type: 'image/png' });
          await addReferenceImage(file, L1.x, L1.y);
          const layer = state.referenceLayers[0];
          state.referenceTransform = {
            layerId: layer.id,
            handle: 'move',
            startMapX: L1.x,
            startMapY: L1.y,
            startCenterX: layer.centerX,
            startCenterY: layer.centerY,
            startWidth: layer.width,
            startHeight: layer.height,
            startRotation: 0,
            startCenterAngle: 0,
          };
          const [sx, sy] = mapToClient(L1.x, L1.y);
          const refTimes = [];
          for (let i = 1; i <= 30; i++) {
            const ts = performance.now();
            updateReferenceTransform(sx + i * 3, sy + i * 2);
            refTimes.push(performance.now() - ts);
          }
          out.reference_drag_step_mean_ms = stats(refTimes).mean;
          state.referenceTransform = null;
          clearReferenceLayers();
        }

        // ---------------- 7. Adjacency Mode ----------------
        {
          let t0 = performance.now();
          setMode('adjacency');
          await window.AdjMode.enter();
          out.tab_adjacency_enter_ms = round2(performance.now() - t0);

          window.AdjMode.cancel();
          t0 = performance.now();
          await window.AdjMode.handleClick(L1.x, L1.y);
          await window.AdjMode.handleClick(L2.x, L2.y);
          out.adjacency_click_pair_e2e_ms = round2(performance.now() - t0);
          window.AdjMode.cancel();
        }

        // ---------------- 8. Terrain Mode & Brush Stroke ----------------
        if (state.terrainEditable) {
          let t0 = performance.now();
          setMode('terrain');
          out.tab_terrain_enter_ms = round2(performance.now() - t0);

          setTool('brush');
          const origIdx = getTerrainIndex(L1.x, L1.y);
          const nextIdx = (origIdx + 1) % 8;
          selectTerrainIndex(nextIdx, false);

          const stepTimes = [];
          const [sx, sy] = mapToClient(L1.x, L1.y);
          t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          stepTimes.push(performance.now() - t0);
          for (let i = 1; i <= 60; i++) {
            const [cx, cy] = mapToClient(L1.x + (i % 12), L1.y + (Math.floor(i / 12) % 4));
            t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            stepTimes.push(performance.now() - t0);
          }
          const st = stats(stepTimes);
          out.terrain_stroke_step_mean_ms = st.mean;
          out.terrain_stroke_step_p95_ms = st.p95;

          t0 = performance.now();
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          out.terrain_stroke_end_ms = round2(performance.now() - t0);
          await undo();

          // Terrain flood fill
          t0 = performance.now();
          await performTerrainFloodFill(L1.x, L1.y);
          out.terrain_flood_fill_e2e_ms = round2(performance.now() - t0);
          await undo();

          // Terrain lasso move (20x20 square)
          setTool('lasso');
          beginSupportLassoDrawing(L1.x, L1.y);
          appendSupportLassoPoint(L1.x + 20, L1.y);
          appendSupportLassoPoint(L1.x + 20, L1.y + 20);
          appendSupportLassoPoint(L1.x, L1.y + 20);
          finishSupportLassoDrawing();
          beginSupportLassoDrag(L1.x + 5, L1.y + 5);
          updateSupportLassoDrag(L1.x + 7, L1.y + 6);
          t0 = performance.now();
          await finishSupportLassoDrag();
          out.terrain_lasso_move_e2e_ms = round2(performance.now() - t0);
          await undo();
          setTool('brush');
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 9. Heightmap Mode & Soft Brush Stroke ----------------
        if (state.heightmapEditable) {
          let t0 = performance.now();
          setMode('heightmap');
          out.tab_heightmap_enter_ms = round2(performance.now() - t0);

          // Hue display toggle
          const hueToggle = document.querySelector('#toggle-heightmap-hue');
          t0 = performance.now();
          hueToggle.checked = true;
          state.heightmapHueDisplay = true;
          refreshHeightmapDisplay();
          out.heightmap_hue_toggle_ms = round2(performance.now() - t0);
          hueToggle.checked = false;
          state.heightmapHueDisplay = false;
          refreshHeightmapDisplay();

          // Soft brush stroke (size = 64px, 40 steps)
          setTool('brush');
          document.querySelector('#height-brush-size').value = '64';
          document.querySelector('#height-brush-strength').value = '30';
          document.querySelector('#height-brush-value').value = '180';

          const stepTimes = [];
          const [sx, sy] = mapToClient(L1.x, L1.y);
          t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          stepTimes.push(performance.now() - t0);
          for (let i = 1; i <= 40; i++) {
            const [cx, cy] = mapToClient(L1.x + i * 2, L1.y + (i % 5));
            t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            stepTimes.push(performance.now() - t0);
          }
          const st = stats(stepTimes);
          out.heightmap_stroke_step_mean_ms = st.mean;
          out.heightmap_stroke_step_p95_ms = st.p95;

          t0 = performance.now();
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          out.heightmap_stroke_end_ms = round2(performance.now() - t0);
          await undo();

          // Large 128px soft brush (20 steps)
          document.querySelector('#height-brush-size').value = '128';
          const step128Times = [];
          t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          step128Times.push(performance.now() - t0);
          for (let i = 1; i <= 20; i++) {
            const [cx, cy] = mapToClient(L1.x + i * 4, L1.y + (i % 4));
            t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            step128Times.push(performance.now() - t0);
          }
          out.heightmap_large_brush_128_step_mean_ms = stats(step128Times).mean;
          t0 = performance.now();
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          out.heightmap_large_brush_128_end_ms = round2(performance.now() - t0);
          await undo();
          document.querySelector('#height-brush-size').value = '32';

          // Coast smooth
          if (SEA) {
            document.querySelector('#height-coast-width').value = '8';
            t0 = performance.now();
            await performHeightmapCoastSmooth(SEA.x, SEA.y);
            out.heightmap_coast_smooth_e2e_ms = round2(performance.now() - t0);
            if (state.undoStack.length) await undo();
          }

          // Heightmap province fill
          t0 = performance.now();
          await performHeightmapProvinceFill(L1.x, L1.y);
          out.heightmap_province_fill_e2e_ms = round2(performance.now() - t0);
          if (state.undoStack.length) await undo();
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 10. Rivers Mode & Orthogonal Brush ----------------
        if (state.riversEditable) {
          let t0 = performance.now();
          setMode('rivers');
          out.tab_rivers_enter_ms = round2(performance.now() - t0);

          setTool('brush');
          state.currentRiverIndex = 4;
          const stepTimes = [];
          const [sx, sy] = mapToClient(L1.x, L1.y);
          t0 = performance.now();
          onMouseDown({ button: 0, clientX: sx, clientY: sy, shiftKey: false });
          stepTimes.push(performance.now() - t0);
          for (let i = 1; i <= 60; i++) {
            const [cx, cy] = mapToClient(L1.x + i, L1.y + (i >> 2));
            t0 = performance.now();
            onMouseMove({ clientX: cx, clientY: cy });
            stepTimes.push(performance.now() - t0);
          }
          const st = stats(stepTimes);
          out.rivers_stroke_step_mean_ms = st.mean;
          out.rivers_stroke_step_p95_ms = st.p95;

          t0 = performance.now();
          await onMouseUp({ button: 0, clientX: sx, clientY: sy });
          out.rivers_stroke_end_ms = round2(performance.now() - t0);
          await undo();

          // Rivers province fill
          t0 = performance.now();
          await performRiversProvinceFill(L1.x, L1.y);
          out.rivers_province_fill_e2e_ms = round2(performance.now() - t0);
          if (state.undoStack.length) await undo();

          // Rivers lasso move (20x20 square)
          setTool('lasso');
          beginSupportLassoDrawing(L1.x, L1.y);
          appendSupportLassoPoint(L1.x + 20, L1.y);
          appendSupportLassoPoint(L1.x + 20, L1.y + 20);
          appendSupportLassoPoint(L1.x, L1.y + 20);
          finishSupportLassoDrawing();
          beginSupportLassoDrag(L1.x + 5, L1.y + 5);
          updateSupportLassoDrag(L1.x + 7, L1.y + 6);
          t0 = performance.now();
          await finishSupportLassoDrag();
          out.rivers_lasso_move_e2e_ms = round2(performance.now() - t0);
          if (state.undoStack.length) await undo();
          setTool('brush');

          t0 = performance.now();
          await runRiverTopologyValidation();
          out.rivers_validate_e2e_ms = round2(performance.now() - t0);
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 11. Supply Mode ----------------
        if (state.supplyEditable) {
          state.supplyCentroids = null;
          let t0 = performance.now();
          setMode('supply');
          await ensureSupplyCentroids();
          await refreshSupplyWarnings();
          out.tab_supply_enter_ms = round2(performance.now() - t0);

          // Hub add + delete on a land province without an existing hub
          const targetHubProv = state.supplyNodes.some(n => n.province === L3.id) ? L2 : L3;
          const hadHub = state.supplyNodes.some(n => n.province === targetHubProv.id);
          t0 = performance.now();
          if (!hadHub) {
            await handleSupplyHubClick(targetHubProv.x, targetHubProv.y, false, targetHubProv.id);
            await handleSupplyHubClick(targetHubProv.x, targetHubProv.y, true, targetHubProv.id);
          } else {
            await handleSupplyHubClick(targetHubProv.x, targetHubProv.y, true, targetHubProv.id);
            await handleSupplyHubClick(targetHubProv.x, targetHubProv.y, false, targetHubProv.id);
          }
          out.supply_hub_add_delete_e2e_ms = round2(performance.now() - t0);

          if (state.railways.length > 0) {
            t0 = performance.now();
            beginSupplyRailEdit(0);
            cancelSupplyRailway(false);
            out.supply_rail_edit_select_ms = round2(performance.now() - t0);

            const origLv = state.railways[0].level;
            const delta = origLv < 5 ? 1 : -1;
            t0 = performance.now();
            await changeSupplyRailLevel(0, delta);
            out.supply_rail_level_change_e2e_ms = round2(performance.now() - t0);
            await changeSupplyRailLevel(0, -delta);
          }
          // Wheel zoom steps while in supply mode (tests SVG railway/hub/warning zoom rescale)
          const [sxSup, sySup] = mapToClient(L1.x, L1.y);
          const supZoomTimes = [];
          for (let i = 0; i < 16; i++) {
            const ts = performance.now();
            onWheel({
              target: canvas,
              clientX: sxSup,
              clientY: sySup,
              deltaY: i % 2 === 0 ? -100 : 100,
              preventDefault() {},
            });
            supZoomTimes.push(performance.now() - ts);
          }
          out.supply_zoom_step_mean_ms = stats(supZoomTimes).mean;
          state.undoStack = [];
          state.redoStack = [];
        }

        // ---------------- 12. Buildings Mode ----------------
        {
          let t0 = performance.now();
          setMode('buildings');
          const waitB = performance.now();
          while (buildingEditor.busy && performance.now() - waitB < 15000) {
            await new Promise(r => setTimeout(r, 15));
          }
          buildingEditor.view.draw();
          out.tab_buildings_enter_e2e_ms = round2(performance.now() - t0);

          // Select by state click
          document.querySelector('#building-selection-mode').value = 'state';
          t0 = performance.now();
          buildingEditor.onMapClick(null, [L1.x + 0.5, L1.y + 0.5], false, [400, 300]);
          buildingEditor.view.draw();
          out.buildings_select_state_click_ms = round2(performance.now() - t0);

          // Nudge preview 20 steps on first record if any
          const firstId = buildingEditor.records.keys().next().value;
          if (firstId !== undefined) {
            buildingEditor.select(firstId, [400, 300]);
            const rec = buildingEditor.records.get(firstId);
            const nudgeTimes = [];
            for (let i = 1; i <= 20; i++) {
              const ts = performance.now();
              buildingEditor.preview = { ...rec, x: rec.x + i * 0.05 };
              buildingEditor.validatePreview();
              buildingEditor.view.draw();
              nudgeTimes.push(performance.now() - ts);
            }
            out.buildings_nudge_preview_mean_ms = stats(nudgeTimes).mean;
            buildingEditor.closePopup();
          }

          setMode('province');
        }

        return out;
      })()
    `);

    if (!metrics && pyErr) {
      throw new Error(`Empty metrics. Server stderr:\n${pyErr}`);
    }
    console.log(JSON.stringify(metrics, null, 2));
  } finally {
    if (cdp) cdp.close();
    if (edgeProc) {
      try { edgeProc.kill(); } catch (_) {}
    }
    if (pyProc) {
      try { pyProc.kill(); } catch (_) {}
    }
    setTimeout(() => {
      try { fs.rmSync(edgeUserDir, { recursive: true, force: true }); } catch (_) {}
    }, 300);
  }
}

run().catch(err => {
  console.error(err);
  process.exitCode = 1;
});

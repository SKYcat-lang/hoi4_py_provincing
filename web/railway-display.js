'use strict';

// Assign contrasting colors to nearby routes and separate shared edges visually.
function buildRailwayDisplay(railways, pointForProvince, zoom) {
  const routes = railways.map((railway, index) => {
    const segments = [];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let step = 1; step < railway.provinces.length; step++) {
      const from = railway.provinces[step - 1], to = railway.provinces[step];
      const start = pointForProvince(from), end = pointForProvince(to);
      if (!start || !end || from === to) continue;
      if (start[0] < minX) minX = start[0];
      if (start[1] < minY) minY = start[1];
      if (start[0] > maxX) maxX = start[0];
      if (start[1] > maxY) maxY = start[1];
      if (end[0] < minX) minX = end[0];
      if (end[1] < minY) minY = end[1];
      if (end[0] > maxX) maxX = end[0];
      if (end[1] > maxY) maxY = end[1];
      const lo = from < to ? from : to;
      const hi = from < to ? to : from;
      segments.push({from, to, start, end, key: `${lo}:${hi}`});
    }
    return {
      index,
      level: railway.level,
      segments,
      bounds: segments.length ? [minX - 20, minY - 20, maxX + 20, maxY + 20] : null,
    };
  });
  const sharedEdges = new Map();
  const nearbyHues = [];
  for (let rIdx = 0; rIdx < routes.length; rIdx++) {
    const route = routes[rIdx];
    nearbyHues.length = 0;
    const right = route.bounds;
    if (right) {
      const r0 = right[0], r1 = right[1], r2 = right[2], r3 = right[3];
      for (let prev = 0; prev < rIdx; prev++) {
        const left = routes[prev].bounds;
        if (left && left[0] <= r2 && r0 <= left[2] && left[1] <= r3 && r1 <= left[3]) {
          nearbyHues.push(routes[prev].hue);
        }
      }
    }
    route.hue = 40;
    if (nearbyHues.length > 0) {
      nearbyHues.sort((left, rightVal) => left - rightVal);
      let largestGap = 0;
      for (let index = 0; index < nearbyHues.length; index++) {
        const nextHue = nearbyHues[index + 1] ?? nearbyHues[0] + 360;
        const gap = nextHue - nearbyHues[index];
        if (gap > largestGap) {
          largestGap = gap;
          route.hue = (nearbyHues[index] + gap / 2) % 360;
        }
      }
    }
    route.color = `hsl(${route.hue} 85% 65%)`;
    for (const segment of route.segments) {
      let indices = sharedEdges.get(segment.key);
      if (!indices) {
        indices = [];
        sharedEdges.set(segment.key, indices);
      }
      if (!indices.includes(route.index)) indices.push(route.index);
    }
  }
  for (const route of routes) for (const segment of route.segments) {
    const indices = sharedEdges.get(segment.key);
    const offset = (indices.indexOf(route.index) - (indices.length - 1) / 2) * 14 / zoom;
    // Use canonical edge direction, so reversed routes still occupy different lanes.
    const direction = segment.from < segment.to ? 1 : -1;
    const deltaX = (segment.end[0] - segment.start[0]) * direction;
    const deltaY = (segment.end[1] - segment.start[1]) * direction;
    const length = Math.hypot(deltaX, deltaY) || 1;
    const shift = [-deltaY / length * offset, deltaX / length * offset];
    segment.originalStart = segment.start;
    segment.originalEnd = segment.end;
    segment.screenShift = [shift[0] * zoom, shift[1] * zoom];
    segment.hasShift = offset !== 0;
    segment.start = [segment.start[0] + shift[0], segment.start[1] + shift[1]];
    segment.end = [segment.end[0] + shift[0], segment.end[1] + shift[1]];
  }
  return routes;
}

function renderRailwayDisplay(svg, railways, pointForProvince, zoom, selectedIndex, onRailPointer, hostSvg = svg) {
  const namespace = 'http://www.w3.org/2000/svg';
  const frag = document.createDocumentFragment();
  const shiftedLines = [];
  const routeGroups = new Map();
  if (hostSvg?.style?.setProperty) {
    hostSvg.style.setProperty('--supply-inv-zoom', String(1 / zoom));
  }
  for (const route of buildRailwayDisplay(railways, pointForProvince, zoom)) {
    const group = document.createElementNS(namespace, 'g');
    group.dataset.railwayIndex = String(route.index);
    group.setAttribute('class', 'supply-rail-route');
    group.addEventListener('mousedown', event => onRailPointer(event, route.index));
    const title = document.createElementNS(namespace, 'title');
    title.textContent = `철도 ${route.index + 1} · Lv.${route.level} · 좌클릭 +1 / 우클릭 −1 · Shift+좌클릭 삭제`;
    group.appendChild(title);
    const lines = [];
    const labels = [];
    let previousSegment = null;
    const strokeWidthStr = String(2 + route.level * 0.5);
    const labelText = `Lv.${route.level}`;
    const selectedFilter = route.index === selectedIndex ? 'drop-shadow(0 0 2px white)' : '';
    for (const segment of route.segments) {
      const line = document.createElementNS(namespace, 'polyline');
      line.setAttribute('class', 'supply-rail');
      const joinsPrevious = previousSegment?.to === segment.from;
      const points = joinsPrevious ? [previousSegment.end, segment.start, segment.end] : [segment.start, segment.end];
      line.setAttribute('points', points.map(point => `${point[0]},${point[1]}`).join(' '));
      line.style.stroke = route.color;
      line.style.strokeWidth = strokeWidthStr;
      if (selectedFilter) line.style.filter = selectedFilter;
      group.appendChild(line);
      const label = document.createElementNS(namespace, 'text');
      const centerX = (segment.start[0] + segment.end[0]) / 2;
      const centerY = (segment.start[1] + segment.end[1]) / 2;
      const needsDynamicZoom = Boolean(segment.hasShift || (joinsPrevious && previousSegment.hasShift));
      if (needsDynamicZoom) {
        label.setAttribute('class', 'supply-rail-level');
        label.setAttribute('transform', `translate(${centerX} ${centerY}) scale(${1 / zoom})`);
      } else {
        label.setAttribute('class', 'supply-rail-level unshifted');
        label.style.translate = `${centerX}px ${centerY}px`;
      }
      label.style.fill = route.color;
      label.textContent = labelText;
      group.appendChild(label);
      line.railwaySegment = segment;
      line.levelLabel = label;
      line.previousSegment = joinsPrevious ? previousSegment : null;
      lines.push(line);
      labels.push(label);
      if (needsDynamicZoom) shiftedLines.push(line);
      previousSegment = segment;
    }
    group._titleEl = title;
    group._lines = lines;
    group._labels = labels;
    routeGroups.set(route.index, group);
    frag.appendChild(group);
  }
  svg.appendChild(frag);
  if (hostSvg) {
    hostSvg._shiftedLines = shiftedLines;
    hostSvg._routeGroups = routeGroups;
  }
}

function updateRailwayDisplayZoom(svg, zoom) {
  if (svg?.style?.setProperty) {
    svg.style.setProperty('--supply-inv-zoom', String(1 / zoom));
  }
  const lines = Array.isArray(svg?._shiftedLines)
    ? svg._shiftedLines
    : svg.querySelectorAll('.supply-rail-route .supply-rail');
  for (const line of lines) {
    const segment = line.railwaySegment;
    const startX = segment.originalStart[0] + segment.screenShift[0] / zoom;
    const startY = segment.originalStart[1] + segment.screenShift[1] / zoom;
    const endX = segment.originalEnd[0] + segment.screenShift[0] / zoom;
    const endY = segment.originalEnd[1] + segment.screenShift[1] / zoom;
    let ptsStr;
    if (line.previousSegment) {
      const previous = line.previousSegment;
      const prevX = previous.originalEnd[0] + previous.screenShift[0] / zoom;
      const prevY = previous.originalEnd[1] + previous.screenShift[1] / zoom;
      ptsStr = `${prevX},${prevY} ${startX},${startY} ${endX},${endY}`;
    } else {
      ptsStr = `${startX},${startY} ${endX},${endY}`;
    }
    line.setAttribute('points', ptsStr);
    line.levelLabel.setAttribute(
      'transform',
      `translate(${(startX + endX) / 2} ${(startY + endY) / 2}) scale(${1 / zoom})`,
    );
  }
}

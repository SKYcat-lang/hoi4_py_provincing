'use strict';

// Assign contrasting colors to nearby routes and separate shared edges visually.
function buildRailwayDisplay(railways, pointForProvince, zoom) {
  const routes = railways.map((railway, index) => {
    const segments = [];
    for (let step = 1; step < railway.provinces.length; step++) {
      const from = railway.provinces[step - 1], to = railway.provinces[step];
      const start = pointForProvince(from), end = pointForProvince(to);
      if (!start || !end || from === to) continue;
      segments.push({from, to, start, end, key: [Math.min(from, to), Math.max(from, to)].join(':')});
    }
    const points = segments.flatMap(segment => [segment.start, segment.end]);
    return {index, level: railway.level, segments, bounds: points.length ? [
      Math.min(...points.map(point => point[0])) - 20,
      Math.min(...points.map(point => point[1])) - 20,
      Math.max(...points.map(point => point[0])) + 20,
      Math.max(...points.map(point => point[1])) + 20,
    ] : null};
  });
  const sharedEdges = new Map();
  for (const route of routes) {
    const nearbyHues = routes.slice(0, route.index).filter(previous => {
      const left = previous.bounds, right = route.bounds;
      return left && right && left[0] <= right[2] && right[0] <= left[2] &&
        left[1] <= right[3] && right[1] <= left[3];
    }).map(previous => previous.hue);
    route.hue = 40;
    nearbyHues.sort((left, right) => left - right);
    let largestGap = 0;
    for (let index = 0; index < nearbyHues.length; index++) {
      const nextHue = nearbyHues[index + 1] ?? nearbyHues[0] + 360;
      const gap = nextHue - nearbyHues[index];
      if (gap > largestGap) {
        largestGap = gap;
        route.hue = (nearbyHues[index] + gap / 2) % 360;
      }
    }
    route.color = `hsl(${route.hue} 85% 65%)`;
    for (const segment of route.segments) {
      if (!sharedEdges.has(segment.key)) sharedEdges.set(segment.key, []);
      const indices = sharedEdges.get(segment.key);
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
    segment.screenShift = shift.map(value => value * zoom);
    segment.start = [segment.start[0] + shift[0], segment.start[1] + shift[1]];
    segment.end = [segment.end[0] + shift[0], segment.end[1] + shift[1]];
  }
  return routes;
}

function renderRailwayDisplay(svg, railways, pointForProvince, zoom, selectedIndex, onRailPointer) {
  const namespace = 'http://www.w3.org/2000/svg';
  for (const route of buildRailwayDisplay(railways, pointForProvince, zoom)) {
    const group = document.createElementNS(namespace, 'g');
    group.dataset.railwayIndex = String(route.index);
    group.setAttribute('class', 'supply-rail-route');
    group.addEventListener('mousedown', event => onRailPointer(event, route.index));
    const title = document.createElementNS(namespace, 'title');
    title.textContent = `철도 ${route.index + 1} · Lv.${route.level} · 좌클릭 +1 / 우클릭 −1 · Shift+좌클릭 삭제`;
    group.appendChild(title);
    let previousSegment = null;
    for (const segment of route.segments) {
      const line = document.createElementNS(namespace, 'polyline');
      line.setAttribute('class', 'supply-rail');
      const joinsPrevious = previousSegment?.to === segment.from;
      const points = joinsPrevious ? [previousSegment.end, segment.start, segment.end] : [segment.start, segment.end];
      line.setAttribute('points', points.map(point => point.join(',')).join(' '));
      line.style.stroke = route.color;
      line.style.strokeWidth = String(2 + route.level * 0.5);
      if (route.index === selectedIndex) line.style.filter = 'drop-shadow(0 0 2px white)';
      group.appendChild(line);
      const label = document.createElementNS(namespace, 'text');
      const centerX = (segment.start[0] + segment.end[0]) / 2;
      const centerY = (segment.start[1] + segment.end[1]) / 2;
      label.setAttribute('class', 'supply-rail-level');
      label.setAttribute('transform', `translate(${centerX} ${centerY}) scale(${1 / zoom})`);
      label.style.fill = route.color;
      label.textContent = `Lv.${route.level}`;
      group.appendChild(label);
      line.railwaySegment = segment;
      line.levelLabel = label;
      line.previousSegment = joinsPrevious ? previousSegment : null;
      previousSegment = segment;
    }
    svg.appendChild(group);
  }
}

function updateRailwayDisplayZoom(svg, zoom) {
  // Reuse topology/colors on wheel zoom; only screen-sized offsets and text change.
  for (const line of svg.querySelectorAll('.supply-rail-route .supply-rail')) {
    const segment = line.railwaySegment;
    const start = segment.originalStart.map((value, axis) => value + segment.screenShift[axis] / zoom);
    const end = segment.originalEnd.map((value, axis) => value + segment.screenShift[axis] / zoom);
    const points = [start, end];
    if (line.previousSegment) {
      const previous = line.previousSegment;
      points.unshift(previous.originalEnd.map((value, axis) => value + previous.screenShift[axis] / zoom));
    }
    line.setAttribute('points', points.map(point => point.join(',')).join(' '));
    line.levelLabel.setAttribute('transform',
      `translate(${(start[0] + end[0]) / 2} ${(start[1] + end[1]) / 2}) scale(${1 / zoom})`);
  }
}

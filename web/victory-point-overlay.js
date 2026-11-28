'use strict';

class VictoryPointOverlay {
  constructor({canvas, toggle, folderButton, feedback, viewport, getMapState, load, report}) {
    Object.assign(this, {canvas, toggle, folderButton, feedback, viewport, getMapState, load, report});
    this.context = canvas.getContext('2d');
    this.markers = null;
    this.revision = 0;
    this.busy = false;
    this.frame = 0;
    toggle.addEventListener('change', () => {
      if (toggle.checked && this.markers === null && !this.busy) this.loadMarkers(false);
      this.schedule();
    });
    folderButton.addEventListener('click', () => {
      toggle.checked = true;
      this.loadMarkers(true);
    });
    new ResizeObserver(() => this.schedule()).observe(viewport);
  }

  reset() {
    this.revision++;
    this.markers = null;
    this.busy = false;
    this.folderButton.disabled = false;
    this.feedback.textContent = '';
    this.feedback.title = '';
    this.canvas.hidden = true;
  }

  mapLoaded() {
    if (this.toggle.checked) this.loadMarkers(false);
  }

  async loadMarkers(pickFolder) {
    if (this.busy) return;
    if (!this.getMapState().loaded) {
      this.feedback.textContent = '먼저 맵을 열어주세요.';
      return;
    }
    const revision = ++this.revision;
    this.busy = true;
    this.folderButton.disabled = true;
    this.feedback.textContent = '바닐라 승점 읽는 중…';
    try {
      const result = await this.load(pickFolder);
      if (revision !== this.revision) return;
      if (!result.ok) {
        if (result.cancelled) {
          this.feedback.textContent = '폴더 선택을 취소했습니다.';
          return;
        }
        throw new Error(result.error);
      }
      this.markers = result.markers;
      const missing = result.missingProvinceIds.length;
      this.feedback.textContent = `${this.markers.length.toLocaleString()}개 · ○ 승점` +
        (missing ? ` · 위치 없음 ${missing}개` : '');
      this.feedback.title = `${result.gameRoot}\n초기 승점 · 바닐라 프로빈스 내부 위치` +
        (missing ? `\n위치 없는 프로빈스: ${result.missingProvinceIds.join(', ')}` : '');
      this.report(`바닐라 승점 ${this.markers.length.toLocaleString()}개 로드 완료` +
        (missing ? ` (위치 없는 프로빈스 ${missing}개 제외)` : ''));
    } catch (error) {
      if (revision !== this.revision) return;
      this.markers = null;
      this.feedback.textContent = error.message || String(error);
      this.feedback.title = this.feedback.textContent;
      this.report(this.feedback.textContent);
    } finally {
      if (revision === this.revision) {
        this.busy = false;
        this.folderButton.disabled = false;
        this.schedule();
      }
    }
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.render(); });
  }

  render() {
    const map = this.getMapState();
    const visible = map.loaded && this.toggle.checked && this.markers !== null && map.mode !== 'buildings';
    this.canvas.hidden = !visible;
    if (!visible) return;
    const width = this.viewport.clientWidth, height = this.viewport.clientHeight;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(width * ratio), pixelHeight = Math.round(height * ratio);
    if (this.canvas.width !== pixelWidth || this.canvas.height !== pixelHeight) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
    }
    const context = this.context;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.font = 'bold 12px sans-serif';
    context.textBaseline = 'middle';
    context.lineJoin = 'round';
    for (const marker of this.markers) {
      const x = map.panX + marker.x * map.zoom;
      const y = map.panY + marker.y * map.zoom;
      if (x < -80 || y < -12 || x > width + 8 || y > height + 12) continue;
      context.beginPath();
      context.arc(x, y, 3.5, 0, Math.PI * 2);
      context.strokeStyle = '#18212b';
      context.lineWidth = 4;
      context.stroke();
      context.strokeStyle = '#ffe082';
      context.lineWidth = 2;
      context.stroke();
      const label = String(marker.value);
      context.strokeStyle = '#18212b';
      context.lineWidth = 3;
      context.strokeText(label, x + 8, y);
      context.fillStyle = '#ffe082';
      context.fillText(label, x + 8, y);
    }
  }
}

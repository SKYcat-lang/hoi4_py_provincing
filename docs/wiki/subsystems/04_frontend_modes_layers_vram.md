# 04. 페이지 전환·레이어 토글·프론트엔드 RAM/VRAM (`subsystems/04_frontend_modes_layers_vram.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* `web/app.js` — 탭/모드 전환(`setMode`), 스테이트/전략구역 렌더링(`buildAreaImageData`), 비활성 캔버스/버퍼 VRAM·RAM 관리
* `web/country-overlay-data.js`, `web/impassable-overlay.js`, `web/province-id-colors.js` — 백그라운드 워커 픽셀 루프 가속 및 레이어 해제 시 캔버스 백킹 스토어 반환

## 주요 실험 후보
1. **E13 (`buildAreaImageData` & `pixelProvinceIds` 캐시)**:
   * `pixelBuf`에서 각 픽셀의 프로빈스 ID를 담는 `Uint16Array`/`Uint32Array` 캐시(`pixelProvinceIds`)를 유지하고 편집 픽셀만 증분 갱신하여, `state`/`region` 탭 전환 및 스테이트 클릭 리컬러를 ~200ms → ~10ms 미만으로 단축.
2. **E14 (워커 오버레이 3종 가속)**:
   * `impassable-overlay.js`: `Set` 대신 24비트 비트셋(`Uint8Array(1 << 21)`) + `Uint32Array` 쓰기.
   * `province-id-colors.js` & `country-overlay-data.js`: JS `Map.get` 천만 회 호출을 고정 크기 TypedArray 해시/룩업 테이블 + `Uint32Array` 쓰기로 교체.
3. **E15 (유휴 VRAM·RAM 대폭 절감)**:
   * 비활성 편집 모드 전용 캔버스(`#supply-selection-canvas`, `#province-move-hole-canvas`, `#province-move-canvas`, `#support-lasso-canvas`, `#heightmap-layer-canvas` 비활성 시, 토글 OFF 상태의 `#impassable-overlay-canvas`·`#province-id-colors-canvas`·`#protect-canvas` 등)를 평소 `1×1`로 유지하고 활성화 시점에만 `width × height`로 확장하여 수백 MB의 유휴 VRAM 절감.
   * `riversFullImageData`(`44 MiB`), `heightmapImageData`(`44 MiB`), `supplySelectionImageData`(`44 MiB`), `stateBorderImageData`(`44 MiB` 누수) 지연 생성 및 즉시 해제로 유휴 JS RAM 절감.

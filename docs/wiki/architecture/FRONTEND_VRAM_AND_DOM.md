# 프론트엔드 DOM·RAM·VRAM 구조 (`architecture/FRONTEND_VRAM_AND_DOM.md`)

`5632 × 2048` 지도에서 풀사이즈 2D `<canvas>` 1장은 브라우저 컴포지터/GPU 백킹 스토어에 약 **44 MiB (46.14 MB) VRAM**을 점유하며, 같은 크기의 `ImageData` 1벌은 V8/JS 힙(외부 `ArrayBuffer`)에 **44 MiB RAM**을 점유합니다.

## 1. 초기 로드 직후(`province` 모드) 점유 현황 (Baseline)

### 2D `<canvas>` 백킹 스토어 (총 10장 즉시 `5632×2048` 할당 = ~440 MiB VRAM)
1. `#map-canvas`: 메인 프로빈스/스테이트/전략구역 표시 (**필수**)
2. `#overlay-canvas`: **44 MiB** — 실제로는 사용 빈도가 극히 낮거나 비어 있음 (확인 필요!)
3. `#protect-canvas`: 호수/바다 보호 검정 마스크 (보호 ON일 때만 필요, 둘 다 OFF면 `1×1` 축소 가능)
4. `#heightmap-layer-canvas`: `heightmap` 편집 모드에서만 `opacity: 1`로 보임! 평소(`opacity: 0`)에는 `1×1`로 축소 가능!
5. `#terrain-layer-canvas`: 지형 레이어 토글 ON 또는 `terrain` 편집 모드일 때만 보임! 평소 OFF 상태에서는 `1×1` 축소 가능!
6. `#rivers-layer-canvas`: 강 레이어 토글 ON 또는 `rivers` 편집 모드일 때만 보임! 평소 OFF 상태에서는 `1×1` 축소 가능!
7. `#supply-selection-canvas`: `supply` 모드에서 철도 드래프트 선택 시에만 필요! 평소엔 `1×1` 유지 가능!
8. `#province-move-hole-canvas`: `move` 모드 드래그 중에만 필요! 평소엔 `1×1` 유지 가능!
9. `#province-move-canvas`: `move` 모드에서만 필요! 평소엔 `1×1` 유지 가능!
10. `#support-lasso-canvas`: 보조 편집 올가미 선택 시에만 필요! 평소엔 `1×1` 유지 가능!
* 추가 오버레이 캔버스: `#impassable-overlay-canvas`, `#province-id-colors-canvas` — 토글 해제 시 `display: none`만 걸고 `width/height`를 줄이지 않으면 한 번 켰다 끈 뒤 88 MiB VRAM이 계속 남음! 토글 OFF 시 `width = 1; height = 1`로 해제 가능.

### JS `ImageData` / `TypedArray` 버퍼
1. `state.imageData` (`44 MiB`): 메인 편집 픽셀 버퍼 (**필수**)
2. `state.terrainImageData` (`44 MiB`) + `state.terrainIndexBuf` (`11 MiB`): `terrainPalette`(256색)와 `terrainIndexBuf`(11 MiB)가 있으면 `terrainImageData`는 필요 시 팔레트 룩업으로 즉시 복원하거나 유지 여부 선택 가능. (단, 8비트 인덱스 없는 RGB 전용 terrain.bmp 폴백은 보존!)
3. `state.riversImageData` (`44 MiB`) + `state.riversFullImageData` (`44 MiB`) + `state.riversIndexBuf` (`11 MiB`):
   * **`riversFullImageData` (`44 MiB`)는 오직 `강 편집`(`rivers`) 탭 진입 시에만 쓰임!** `riversIndexBuf` + `riversPalette`에서 15ms 만에 생성 가능하므로 평소에는 할당하지 않고 `rivers` 모드 이탈 시 해제하면 즉시 **44 MiB RAM 절약**!
4. `state.heightmapImageData` (`44 MiB`) + `state.heightmapValueBuf` (`11 MiB`):
   * `heightmapValueBuf`(`11 MiB`)만 있으면 `heightmap` 모드 진입 시에만 `heightmapImageData`를 생성하고 모드 이탈 시 해제하면 **44 MiB RAM 절약**!
5. `state.supplySelectionImageData` (`44 MiB`):
   * 초기 로드 시 무조건 생성하던 것을 `supply` 모드에서 실제 선택이 생길 때 지연 생성 후 이탈 시 해제하면 **44 MiB RAM 절약**!
6. `state.stateBorderImageData` (`44 MiB`):
   * WebGL `stateTexture` 업로드 직후 참조를 해제(`null`)하지 않아 44 MiB가 영구 누수되던 버그 수정 가능.

## 2. 픽셀 루프 핫패스
* `buildAreaImageData` (`state` / `region` 탭 전환 및 스테이트 클릭 시): 매번 1,153만 픽셀에 대해 JS `Map.get` 수행 (~200ms). `pixelProvinceIds` (`Uint32Array` 또는 `Uint16Array`) 캐시 + `Uint32Array` 32비트 단일 쓰기로 전환하면 스테이트 클릭 리컬러가 **~6~10ms**로 단축됨!
* `country-overlay-data.js`, `impassable-overlay.js`, `province-id-colors.js`: JS `Map`/`Set` 대신 TypedArray LUT / Bitset + `Uint32Array` 픽셀 쓰기 적용 가능.

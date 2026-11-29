# 프론트엔드 DOM·RAM·VRAM 구조 (`architecture/FRONTEND_VRAM_AND_DOM.md`)

[← INDEX로 돌아가기](../INDEX.md)

`5632 × 2048` 지도에서 풀사이즈 2D `<canvas>` 1장은 브라우저 컴포지터/GPU 백킹 스토어에 약 **44 MiB (46.14 MB) VRAM**을 점유하며, 같은 크기의 `ImageData` 1벌은 V8 외부 `ArrayBuffer`에 **44 MiB RAM**을 점유합니다.

---

## 1. 서피스 및 버퍼 수명주기 아키텍처 (`E16` 적용 후)

### 2D `<canvas>` 백킹 스토어 (`ensureCanvasSize` / `releaseCanvasSurface`)
* **상시 할당 (`44 MiB`)**: `#map-canvas` 1장만 `applyLoadedMap`에서 즉시 `width × height`로 설정된다.
* **조건부 온디맨드 확장 (비활성 시 `1×1` = ~0 MB VRAM)**:
  * `#protect-canvas`: 호수/바다 보호 토글 중 하나라도 켜져 있을 때만 확장, 둘 다 해제되면 즉시 `1×1` 반환.
  * `#terrain-layer-canvas`: `#layer-terrain-toggle` 체크(불투명도 > 0) 또는 `terrain` 편집 모드 진입 시에만 확장, 해제 시 즉시 `1×1` 반환.
  * `#rivers-layer-canvas`: `#layer-rivers-toggle` 체크(불투명도 > 0) 또는 `rivers` 편집 모드 진입 시에만 확장, 해제 시 즉시 `1×1` 반환.
  * `#heightmap-layer-canvas`: `heightmap` 편집 모드 진입 시에만 확장, 모드 이탈 시 즉시 `1×1` 반환.
  * `#supply-selection-canvas`: `supply` 편집 모드 진입 시에만 확장, 모드 이탈 시 즉시 `1×1` 반환.
  * `#province-move-canvas` / `#province-move-hole-canvas`: `move` 모드 드래그 프리뷰 중에만 확장, 모드 이탈 시 즉시 `1×1` 반환.
  * `#support-lasso-canvas`: 보조 올가미 드래그 중에만 확장, 해제 시 즉시 `1×1` 반환.
  * `#overlay-canvas`: `adjacency` 모드에서 From/To 프로빈스 하이라이트 중에만 확장, 선택 해제 시 즉시 `1×1` 반환.

### WebGL2 경계 렌더러 (`#province-border-canvas`)
* 초기에는 프로빈스 경계용 `provinceTexture`(`RGBA8`) + `maskTexture`(`R8`)만 풀사이즈로 생성하고, 스테이트 경계용 `stateTexture` + `stateMaskTexture`(`~59 MiB` GPU VRAM)는 `#layer-state-border-toggle`이 켜질 때까지 `1×1` 플레이스홀더로 유지한다 (`ensureStateBorderTextures`).
* `uploadStateBorderPixels` 업로드 직후 `state.stateBorderImageData = null`로 해제하며, `selectedStateId === null`이고 `stateImageData`가 최신이면 재계산 없이 재사용한다.

### JS `ImageData` 및 `TypedArray` 수명주기
* **상시 유지 (즉시 편집·오버레이 토글 응답 보장)**:
  * `state.imageData` (`44 MiB`) — 메인 프로빈스 RGBA 버퍼
  * `state.terrainImageData` (`44 MiB`) + `state.terrainIndexBuf` (`11 MiB`)
  * `state.riversImageData` (`44 MiB`, 투명 배경 강 오버레이) + `state.riversIndexBuf` (`11 MiB`)
  * `state.heightmapValueBuf` (`11 MiB`, 8비트 고도 원본)
* **모드 진입 시 생성 · 이탈 시 즉시 해제 (`-132 MiB` 유휴 RAM 절감)**:
  * `state.heightmapImageData` (`44 MiB`) — `heightmap` 모드에서만 유지
  * `state.riversFullImageData` (`44 MiB`) — `rivers` 모드에서만 유지
  * `state.supplySelectionImageData` (`44 MiB`) — `supply` 모드에서만 유지
  * `state.regionImageData` (`44 MiB`) — `region` 모드 이탈 시 즉시 해제

---

## 2. V8/Worker 고속 픽셀 연산 아키텍처 (`E14`, `E15`, `E17`)

1. **엔디언 정렬 32비트 픽셀 뷰 (`Uint32Array`)**:
   * `Uint8ClampedArray`를 `new Uint32Array(buf.buffer, buf.byteOffset, total)`로 감싸 `src32[i] & 0x00ffffff`로 비트 시프트 없이 24비트 색상을 읽고 픽셀당 1회의 32비트 쓰기로 RGBA를 기록한다.
2. **L2 캐시 상주 평탄 오픈 어드레싱 해시 테이블 (`65,536` 슬롯)**:
   * 천만 번의 JS `Map.get` 호출 대신 `Int32Array` 키 배열 + `Uint32Array` 값 배열과 Knuth 곱셈 해시(`(key * 2654435761) >>> shift`)를 사용한다.
3. **수평 런 1레지스터 캐시 (`if (key === lastKey)`)**:
   * HOI4 지도는 인접 수평 픽셀의 98.4%가 동일 프로빈스에 속하므로 직전 픽셀 키/결과를 지역 변수에 캐시하면 해시 테이블 조회 횟수가 `11.53M → ~180K`로 급감한다.

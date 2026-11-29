# 05. 실시간 드로잉 및 12개 전체 편집 모드 세부 인터랙션 최적화

## 1. 실브라우저 + 실백엔드 인터랙션 벤치마크 환경 (`E18_infra` — `b0be6bb`)

단위 함수 마이크로벤치마크만으로는 **실제 브러시 스트로크 도중의 프레임 드랍(`putImageData` 44 MiB 업로드, DOM 레이아웃 강제 재계산, WebGL 밉맵 재생성, 백그라운드 워커 직렬화 블로킹)**을 포착할 수 없다. 이를 정량 계측하기 위해 PyWebView와 동일한 Chromium(Headless Microsoft Edge WebSocket CDP)과 실제 Python `main.Api()` 브리지를 직결한 `5632 × 2048` (`11,534,336` 픽셀) 통합 벤치마크 스위트를 구축했다.

* **`tests/perf_interaction_server.py`**: 바닐라 맵 데이터를 `tempfile.TemporaryDirectory()` 내부로 복사해 원본을 절대 건드리지 않고 실제 `Api` 인스턴스를 구동하는 로컬 브리지 서버.
* **`tests/perf_interaction_suite.cjs`**: 외부 패키지 의존성 없이 Node 내장 WebSocket CDP로 실제 브라우저를 띄워 12개 전 모드(`province`, `split`, `move`, `state`, `region`, `reference`, `adjacency`, `terrain`, `heightmap`, `rivers`, `supply`, `buildings`)의 세부 인터랙션 70개 지표를 측정.

---

## 2. 실시간 브러시 드로잉 스터터 제거 (`E18`, `E19`, `E20`, `E24`)

### 2.1 더티 렉트(Dirty-Rect) 부분 캔버스 업로드 (`E18` — `5228d7a`)
* **원인**: `onMouseMove` 매 스텝마다 `ctx.putImageData(imageData, 0, 0)`가 전체 `5632 × 2048` (`46.1 MiB`) 버퍼를 GPU로 복사하여 프로빈스 브러시는 스텝당 `8.47 ms`, 국가 색상 활성 시 `36.15 ms`, 강 브러시는 `14.55 ms`가 소요됨. 또한 `riversLayerCtx`에 `{ willReadFrequently: true }`가 누락되어 GPU 리드백 폴백이 발생함.
* **해결**:
  * 4대 페인트 레이어(`dirtyRects.province / terrain / heightmap / rivers`)에 픽셀 단위 더티 바운딩 박스를 누적하고 `putImageData(img, 0, 0, dirtyX, dirtyY, dirtyW, dirtyH)` 7인자 부분 업로드로 교체.
  * `CountryOverlay.drawProvinceBase(ctx, imageData, dirtyRect)`가 더티 사각형 내부 픽셀만 합성·업로드하도록 개선 (**국가 색상 중 드로잉 `36.15 ms → 0.44 ms`, `82.2배` 가속**).
  * `state.mapCanvasBase` 리비전 추적으로 `ensureProvinceBaseOnCanvas()`가 불필요한 `44 MiB` 전체 재업로드를 건너뜀 (`split`/`reference` 탭 전환 `5.9 ms → 0.1~0.4 ms`).

### 2.2 제로 할당(Zero-Allocation) 브러시 핫루프 및 뷰포트 팬/줌 (`E19` — `ded17fe`)
* **원인**: 브러시 스텝마다 `rgbKey` 문자열 생성·`Set.has` 조회·배열 할당이 반복되고, `screenToPixel`이 매 마우스 이동마다 `getBoundingClientRect()` 레이아웃 측정을 호출하며, 팬/줌 시 마커 SVG 전체를 문자열로 재조립함.
* **해결**:
  * 호수/바다 보호 색상을 `2 MiB` 24비트 비트셋(`lakeRgbBits`, `seaRgbBits`)으로 캐싱해 문자열 생성 없이 비트 연산으로 즉시 판정.
  * 높이맵·강 브러시 원본 값 기록을 `Map<number, number>` + 문자열 키 대신 재사용 `Int16Array(width * height)` 스탬프 버퍼(`strokeOrigValues`) + 인덱스 스택으로 교체 (**128px 대형 높이맵 브러시 `7.32 ms → 0.32 ms`, `22.9배` 가속**).
  * `ResizeObserver` 기반 `#canvas-area` 좌표 캐시 및 `<g id="marker-pan-group">` 변환으로 마커 팬 중 DOM 재빌드 제거 (**마커 표시 중 팬 `7.57 ms → 0.02 ms`, `378배` 가속**).

### 2.3 스트로크 종료(`mouseup`), WebGL 경계, Undo/Redo, 통행불가 오버레이 (`E20` — `d4da2f5`, `E24` — `f401fc8`)
* **원인**:
  1. 스트로크 종료마다 스테이트 경계 텍스처가 전체 `5632 × 2048` 영역을 재업로드하고, 확대 상태(`zoom >= 1.25`)에서도 `gl.generateMipmap`을 매번 호출하며, 화면 셰이더가 경계에서 먼 내부 픽셀에서도 8이웃 텍스처 페치를 수행함.
  2. 기본 활성화된 `#layer-impassable-toggle` 때문에 `markProvinceBordersDirty`가 매 스트로크마다 `ImpassableOverlay` 전체를 무효화하여 메인 스레드에서 `46.1 MiB` 버퍼 + 수만 개 `Map`/`Set` 엔트리를 워커로 구조화 복제(Structured Clone)함.
  3. Undo/Redo가 색상별로 수십 회 IPC를 직렬 호출함.
* **해결**:
  * `uploadStateBorderPixels(renderer, bounds)` 서브 사각형 `gl.texSubImage2D` 업로드, `physicalZoom >= 1.25`에서 `generateMipmap` 지연(`maskMipmapDirty`), `screenFragment` 내부 픽셀 조기 컷오프 적용.
  * `ImpassableOverlay.patchBounds(bounds)`로 스트로크 바운딩 박스만 동기 부분 패치하고, 전체 재계산 시에도 통행 불가 스테이트 RGB만 `Uint32Array`로 사전 추출해 전달하며 결과 바운딩 박스만 `putImageData` 수행 (통행 불가 스테이트가 없는 맵은 워커 호출 자체를 생략).
  * `Api.apply_province_changes` 단일 배치 IPC 및 `Api._ensure_province_index()` $O(1)$ 인덱스 도입 (**분할 실행 취소 `131.8 ms → 14.5 ms` `9.1배`, 프로빈스 다시실행 `91.2 ms → 21.3 ms` `4.3배`, 스포이드 `17.1 ms → 3.0 ms` `5.7배`**).

---

## 3. 12개 전 모드 세부 인터랙션 최적화 (`E21`, `E22`, `E23`)

| 모드 | 핵심 병목 | 적용된 해법 | 실측 개선 (`Baseline → Final`) |
| --- | --- | --- | --- |
| **1. `province`** | 풀캔버스 업로드, 문자열 키 할당, 다중 Undo IPC | 더티 렉트 업로드, 24비트 수역 비트셋, 배치 Undo IPC | 스텝 `8.47 → 0.38 ms` (`22배`), 국가색상 스텝 `36.15 → 0.44 ms` (`82배`), 스포이드 `17.1 → 3.0 ms` |
| **2. `split`** | 탭 진입 시 풀캔버스 플러시, 색상별 개별 Undo IPC | 베이스 리비전 캐시, 단일 배치 `apply_province_changes` | 탭 진입 `5.9 → 0.4 ms`, 분할 Undo `131.8 → 14.5 ms` (`9.1배`), 분할 실행 `174.7 → 124.8 ms` |
| **3. `move`** | 프로빈스 선택/이동마다 `11.53M` 픽셀 2회 전체 스캔 + `11.5 MiB` R8 마스크 전체 업로드 | `ensureProvincePixelBounds()` 바운딩 박스 캐시 + 서브 사각형 R8 `texSubImage2D` | 선택 `195.2 → 54.4 ms` (`3.6배`), 드래그 확정 `273.4 → 63.6 ms` (`4.3배`), 드래그 스텝 `0.01 ms` |
| **4. `state`** | 클릭마다 프로빈스 조회 IPC, 단일 프로빈스 변경에도 전체 맵 리컬러, 히스토리 열기 시 `11.53M` 픽셀 전체 패킹 | 로컬 `provinceIdAtPixel`, 단일 프로빈스 `recolorProvinceInAreaImage`, ROI 수평 런 `rank_adjacent_states` | 우클릭 해제 `138.7 → 20.0 ms` (`6.9배`), Shift 할당 `77.2 → 26.4 ms` (`2.9배`), 히스토리 열기 `756.2 → 167.1 ms` (`4.5배`) |
| **5. `region`** | 클릭/할당 시 전체 `regionImageData` 재빌드 | 바운딩 박스 기반 단일 프로빈스 부분 리컬러 + 서브 사각형 업로드 | 클릭 `34.2 → 21.8 ms`, Shift 할당 `35.2 → 18.4 ms`, 우클릭 해제 `36.8 → 18.7 ms` |
| **6. `reference`** | 모드 전환 시 불필요한 베이스 캔버스 전체 플러시 | `ensureProvinceBaseOnCanvas()` 스킵 + CSS 변수 기반 변형 | 탭 진입 `5.7 → 0.2 ms` (`28.5배`), 변형 스텝 `0.05 → 0.01 ms` |
| **7. `adjacency`** | 진입 직렬 IPC, 클릭마다 IPC + `46.1 MiB` 전체 오버레이 스캔 | `supplyCentroids` 공유 + `Promise.all`, 로컬 ID/RGB 조회, 겹침 안전 서브 사각형 마스크 | 클릭 쌍 선택 `137.2 → 7.8 ms` (`17.6배`), 탭 진입 `196.3 → 122.3 ms` |
| **8. `terrain`** | 풀캔버스 브러시 업로드, 256개 팔레트 버튼 전체 순회 | 더티 렉트 업로드, 활성 팔레트 인덱스 $O(1)$ 토글 | 브러시 스텝 `6.24 → 0.02 ms` (`312배`), 종료 `16.9 → 7.8 ms`, 탭 진입 `38.0 → 21.0 ms` |
| **9. `heightmap`** | 소프트 브러시 `Map`/문자열 할당, 색상 모드 토글 바이트 루프 | `Int16Array` 스탬프 버퍼, `HEIGHTMAP_HUE_LUT32` 32비트 룩업 | 스텝 `6.04 → 0.37 ms` (`16.3배`), 128px 브러시 `7.32 → 0.32 ms` (`22.9배`), 색상 토글 `88.1 → 20.6 ms` (`4.3배`) |
| **10. `rivers`** | `willReadFrequently` 누락, 올가미 이동 시 전체 맵 수역 패킹(`290 ms`) | 더티 렉트 업로드, `RIVERS_LUT32`, 선택 픽셀 한정 `empty_lookup` 벡터 이동 | 브러시 스텝 `14.55 → 0.01 ms` (`1,455배`), 올가미 이동 `290.8 → 23.6 ms` (`12.3배`) |
| **11. `supply`** | 모든 조작마다 3만 개 철도 SVG 전체 재빌드 + `11.53M` 픽셀 전체 검증 + `88 MiB` 빈 선택 서피스 즉시 할당 | `#supply-svg` 4계층 분리(`routes`/`draft`/`hubs`/`warnings`), CSS `--supply-inv-zoom` 줌 스케일링, 선택 서피스 지연 할당, 소수 프로빈스 ROI 인접 검증 | 철도 편집 선택 `580.6 → 11.7 ms` (`49.6배`), 줌 스텝 `121.78 → 6.07 ms` (`20.1배`), 레벨 변경 `221.3 → 90.1 ms` (`2.5배`), 탭 콜드 진입 `1,240.8 → 310.7 ms` (`4.0배`) |
| **12. `buildings`** | 스테이트 클릭마다 `11.53M` 픽셀 `rgbKey` 문자열 루프 + 풀캔버스 업로드 | `owner === stateId` 선필터링 + `ensurePixelProvinceIdBuffer` & 프로빈스 바운딩 박스 서브 사각형 업로드 | 스테이트 클릭 선택 `103.0 → 2.8 ms` (`36.8배`), 슬라이더 미세 이동 프리뷰 `0.30 ms` |

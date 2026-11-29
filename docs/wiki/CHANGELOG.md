# 최적화 변경 이력 (CHANGELOG)

이 문서는 `perf/experimental-optimization` 브랜치에서 **실측 벤치마크 및 전체 회귀 테스트(Python 104+187건, Node 36건) 통과가 입증되어 커밋된 변경 사항**만 시간순으로 기록합니다. 기각·롤백된 시도는 [EXPERIMENTS.md](./EXPERIMENTS.md)를 참조하세요.

---

## Baseline (`aa8ebf6` — 브랜치 분기 시점)
* 초기 병렬 BMP 로더, 단일 패스 스테이트 파서, 모드 승점 자동 연동, 경계 보기 2D 컬러 팔레트 반영 상태.
* 전 구간 정밀 벤치마크 하네스(`tests/perf_backend_suite.py`, `tests/perf_frontend_suite.cjs`) 및 초기 위키 트리 구축 (`012c9c9`).

## `63db867` — Perf(E01): 앱 실행 지연 임포트 및 팔레트 DOM 지연 생성
* `main.py` 및 `core/building_api.py`에서 `webview`(CLR/.NET WinForms)와 3D 건물 편집기(`BuildingEditor`/`BuildingModels`) 임포트를 실제 호출 시점으로 지연.
* `web/app.js`의 경계 색상 드로어 3종의 내부 캔버스·DOM 생성을 최초 클릭 시점으로 지연.
* **측정 결과**: 초기 임포트 `343.02 ms → 259.37 ms` (`-24.4%`), 초기 RSS `37.27 MB → 29.90 MB` (`-19.8%`).

## `f2a5e5a` — Perf(E02): 8비트 PLTE/tRNS PNG 직렬 인코딩 및 인플레이스 RGB 패킹
* `terrain.bmp` 컬러 오버레이 생성 시 24비트 RGB 확장 없이 8비트 `P` 모드 PLTE PNG로 직렬 저장, `rivers.bmp` 투명 오버레이 생성 시 32비트 RGBA(`44 MiB`) + RGB(`33 MiB`) 확장 대신 256바이트 `tRNS` 투명도 테이블 PNG로 직렬 저장(디코딩 픽셀 100% 동일 검증 완료).
* `rgb_to_int` 및 `_pack_rgb_uint32`의 다중 임시 배열 할당을 단일 버퍼 인플레이스 시프트로 교체.
* **측정 결과**: `load_map_folder` `795.22 ms → 715.70 ms`, **피크 RAM `468.74 MB → 215.81 MB` (`-54.0%`, `-252.9 MB`)**, IPC 페이로드 `10.65 MB → 9.19 MB` (`-13.7%`), 승점 해석 `212.20 ms → 147.24 ms` (`-30.6%`).

## `2cee5f1` — Perf(E05): 해수면 경계 다듬기(`smooth_heightmap_coast`) 로컬 ROI 슬라이싱 및 벡터화
* 전체 지도(`5632×2048`) 대상 `np.isin` 및 전체 해상도 반복 팽창 대신 수역 바운딩박스 `±(ramp_width+1)` 로컬 ROI에서만 연산하고 smoothstep 보간을 벡터화.
* **측정 결과**: 폭 2px `509.40 ms → 37.28 ms` (`13.7배`), 폭 24px `949.69 ms → 29.79~32.16 ms` (`29.5~31.9배`), 수정 픽셀 수(`1,753`) 100% 일치.

## `38dc645` — Perf(E06): 페인트통(`flood_fill_rgb_connected` / `fill_scalar_layer_in_province`) 온디맨드 스캔라인 전환
* 전체 맵 3D 마스크(`33 MiB`) 및 `visited`(`11 MiB`) 할당을 제거하고 도달 행만 계산하는 스캔라인 Flood Fill(`_scanline_connected_spans`)로 교체.
* **측정 결과**: 프로빈스 페인트통 `178.14 ms → 1.08 ms` (`165배`), 지형 페인트통 `184.46 ms → 0.30 ms` (`615배`).

## `facaf97` — Perf(E07): 월드 노멀맵 256행 스트립 파이프라인
* `generate_world_normal`: `np.roll` 제거 및 256행 단위 L3 캐시 상주 `float32` 버퍼 재사용으로 ~350 MB 임시 배열 제거.
* **측정 결과**: `572.22 ms → 216.38 ms` (`2.64배` 가속).

## `85f31c7` — Perf(E08): 강 토폴로지 검증(`validate_river_topology`) 1D `bytearray` 전환
* 좌표 튜플 리스트 생성을 제거하고 1D `bytearray` 방문 배열과 스칼라 카운터로 순회.
* **측정 결과**: `206.00 ms → 85.92 ms` (`2.40배` 가속).

## `4f7a77e` — Perf(E09): 1픽셀 프로빈스·월경지·X-crossing 검증기 알고리즘 개편
* `find_one_pixel_provinces`: 순수 파이썬 전체 BFS를 4방향 이웃 불일치 단일 벡터 연산으로 교체 (`17,335.81 ms → 98.42 ms`, **`176배` 가속**).
* `find_exclaves`: 1,153만 픽셀 BFS 및 컴포넌트별 전체 맵 스캔을 수평 런(Run-Length) Union-Find + 런 역인덱스로 교체 (`18,840.38 ms → 355.42 ms`, **`53.0배` 가속**).
* `find_all_xcrossings`: `tl != br` & `tr != bl` 조기 필터링으로 후보를 98% 축소 (`168.41 ms → 89.44 ms`, `1.88배` 가속).

## `609bf03` — Perf(E10): 중심점·건물 맵·프로빈스 검색·이동·흡수 최적화
* `get_province_centroids`: 수평 런 등차수열 합 공식 + 24비트 LUT 도입 (`1,154.74 ms → 96.73~106.79 ms`, **`10.8~11.9배` 가속**).
* `BuildingMap.__init__`: `np.searchsorted` 이진 탐색을 24비트 LUT 인덱싱으로 교체 (`648.77 ms → 79.61~86.61 ms`, **`7.5~8.1배` 가속**).
* `absorb_province` / `find_best_absorber_rgb`: 로컬 ROI 크롭 (`231.81 ms → 47.14 ms`, **`4.92배` 가속**).
* `move_province_group`: 채널 쇼트서킷 및 평탄화 인덱싱 (`131.01 ms → 22.65 ms`, **`5.78배` 가속**).
* `locate_province`: 채널 0 `flatnonzero` 조기 필터링 (`47.72 ms → 23.80 ms`, **`2.01배` 가속**).

## `224e8f7` — Perf(E11): 저장 파이프라인(`preview_save` & `commit_save`) 일괄 추론 및 병렬 I/O
* `find_dominant_terrains_batch`: 신규 프로빈스 $K$개의 지형 추론을 $O(K \cdot N)$에서 단일 패스 $O(N)$으로 전환.
* `find_adjacent_colors`: 희소 신규 픽셀 직접 4이웃 탐색 + 단일 `packed` 버퍼 공유 및 `commit_save` 내 `adjacency` 재사용.
* `group_desired_by_area` + `area_file_changes_from_desired`: 스테이트/전략구역별 전체 `assignments` 반복 스캔을 $O(P)$ 단일 그룹화로 단축.
* `apply_absorption_to_all`: 바이트 정규식 사전 필터(`quick_bytes_re`) + `ThreadPoolExecutor` 도입, 더티 BMP 및 `definition.csv` 병렬 기록.
* **측정 결과**: `preview_save_40new_ms` `1,645.89 ms → 216.86 ms` (**`7.59배` 가속**), `commit_save_all_dirty_ms` `2,458.97 ms → 602.77 ms` (**`4.08배` 가속**).

## `0328bd4` — Perf(E12): 자동 분할(`split_region` & `split_province_at`) 로컬 ROI 및 플랫 버퍼 전환
* 전체 지도(`5632×2048`) 대신 대상 프로빈스 바운딩 박스 ROI 내부에서만 시드 평등화·경쟁 성장·경계 곡선화·소조각 병합을 수행하고, 핫 루프를 플랫 버퍼 + 1D LUT 리매핑으로 가속. `split_province_at`에서 `return_full_labels=False`로 44 MB 전체 맵 라벨 할당 생략.
* **측정 결과**: `split_30k_px_ms` `784.48 ms → 152.02 ms` (**`5.16배` 가속**).

## `0da0d52` — Perf(E13b): 승점(`victory_points`) 수평 런 닫힌 해 최근접 픽셀 앵커링
* 전체 프로빈스 `ProvincePixelIndex` 구축 및 서브 사각형 스캔 대신 수평 런 압축 + 24비트 `bool` LUT + 구간 클램핑 닫힌 해(`clip(floor(cx), col_start, col_end)`)로 좌표 배열 확장 없이 최근접 육지 픽셀 계산.
* **측정 결과**: `load_victory_points_ms` `212.20 ms` (E02 후 `147.24 ms`) → **`82.45 ms`** (**`2.57배` 가속**), 직후 피크 RSS `-86.7 MB` 절감.

## `6e1374a` — Perf(E14): 프론트엔드 평탄 해시 픽셀-프로빈스 캐시 및 32비트 영역 렌더링
* `ensurePixelProvinceIdBuffer`: L2 캐시 상주 오픈 어드레싱 `TypedArray` 해시 테이블 + 수평 런 1레지스터 캐시로 `Uint16Array` 픽셀-프로빈스 버퍼 생성 및 브러시 편집 시 $O(1)$ 증분 갱신.
* `buildAreaImageData` & `refreshProtectOverlay`: 프로빈스별 32비트 색상 테이블(`color32ByPid`) + `Uint32Array` 단일 워드 쓰기 및 버퍼 재사용 적용.
* **측정 결과**: 스테이트 클릭 리컬러 `198.80 ms → 23.99 ms` (**`8.29배` 가속**), 스테이트 모드 콜드 진입 `199.24 ms → 75.72 ms` (**`2.63배` 가속**), 보호 레이어 `42.35 ms → 32.34 ms`.

## `dfa3ef3` & `b379cb1` — Perf(E15, E17): 백그라운드 워커 오버레이 3종 고속화 및 경계 루프 필링
* `country-overlay-data.js`, `impassable-overlay.js`, `province-id-colors.js`에서 천만 회 호출되던 JS `Map`/`Set`을 평탄 `TypedArray` 해시 테이블과 2MB 비트셋, 수평 런 레지스터 캐시, `Uint32Array` 쓰기로 교체하고 국가 경계 추출 루프의 경계 분기를 제거(`prevBelow` 재사용).
* **측정 결과**: `province_id_overlay` `211.43 ms → 54.01 ms` (**`3.91배`**), `country_overlay_borders` `229.81 ms → 84.16 ms` (**`2.73배`**), `impassable_overlay` `65.75 ms → 31.30 ms` (**`2.10배`**), `country_overlay_both` `305.02 ms → 154.11 ms` (**`1.98배`**).

## `702c292` — Perf(E16): 유휴 2D 캔버스·WebGL 텍스처 및 JS `ImageData` 지연 할당/즉시 반환
* 초기 로드 시 무조건 `5632×2048`로 잡던 비활성 보조 2D 캔버스 9장(`overlay`, `heightmap`, `terrain`, `rivers`, `supplySelection`, `provinceMove`, `provinceMoveHole`, `supportLasso`, 조건부 `protect`)을 비활성/토글 해제 상태에서는 `1×1`로 유지하고 활성화 시에만 확장.
* `heightmapImageData`, `riversFullImageData`, `supplySelectionImageData`를 해당 편집 모드 진입 시에만 생성 후 이탈 시 해제하며, WebGL 스테이트 경계 텍스처 지연 생성(`-59 MB` VRAM) 및 `state.stateBorderImageData` 참조 누수(`44 MB` RAM) 수정.
* **측정 결과**: 초기 2D 캔버스 VRAM **`440.0 MB → 44.0 MB` (`-90.0%`, 보호 활성 시 `88.0 MB`로 `-80.0%`)**, 초기 JS RGBA 버퍼 RAM **`264.0 MB → 132.0 MB` (`-50.0%`)**.

## `b0be6bb` — Perf(Infra): 12개 전 모드 실브라우저 + 실백엔드 인터랙션 벤치마크 스위트 구축
* `tests/perf_interaction_server.py` + `tests/perf_interaction_suite.cjs`: Headless Edge WebSocket CDP + 실제 `main.Api()`를 연결해 `5632×2048` 맵에서 실시간 브러시 프레임 타임, `mouseup` 블로킹, Undo/Redo, 팬/줌, 12개 전 모드 70개 지표를 일괄 계측하는 환경 구축.

## `5228d7a` — Perf(E18): 4대 페인트 레이어 더티 렉트 업로드 및 국가 색상 부분 합성
* `province`, `terrain`, `heightmap`, `rivers` 브러시 스트로크에 더티 바운딩 박스 `putImageData` 7인자 부분 업로드를 도입하고 `riversLayerCtx`에 `{ willReadFrequently: true }` 추가.
* `CountryOverlay.drawProvinceBase`가 더티 사각형만 합성·업로드하도록 개선하고 `ensureProvinceBaseOnCanvas()` 리비전 추적으로 불필요한 `44 MiB` 플러시 생략.
* **측정 결과**: 프로빈스 브러시 스텝 `8.47 ms → 0.43 ms` (**`19.7배`**), 국가 색상 활성 브러시 스텝 `36.15 ms → 0.44~0.63 ms` (**`57~82배`**), 지형 스텝 `6.24 ms → 0.02 ms` (**`312배`**), 강 스텝 `14.55 ms → 0.01~0.02 ms` (**`727~1,455배`**).

## `ded17fe` — Perf(E19): 제로 할당 브러시 핫루프 및 뷰포트 팬/줌 가속
* 수역 보호 판정을 24비트 비트셋(`lakeRgbBits`, `seaRgbBits`)으로 전환하고 높이맵·강 원본 버퍼를 `Int16Array` 스탬프 배열로 교체.
* `ResizeObserver` 기반 뷰포트 좌표 캐시 및 `<g id="marker-pan-group">` 변환으로 마커 표시 중 팬 DOM 재조립 제거.
* **측정 결과**: 128px 높이맵 대형 브러시 `7.32 ms → 0.30~0.32 ms` (**`23~24배`**), 마커 표시 중 팬 `7.57 ms → 0.02 ms` (**`378배`**).

## `d4da2f5` — Perf(E20): 스트로크 종료 WebGL 경계·통행불가 패치·배치 Undo/Redo 최적화
* `uploadStateBorderPixels` 서브 사각형 업로드, `zoom >= 1.25` 밉맵 지연, GLSL 내부 픽셀 거리 컷오프 적용.
* `ImpassableOverlay.patchBounds` 부분 패치 큐, 단일 IPC `apply_province_changes` 배치 Undo/Redo, `Api._ensure_province_index()` $O(1)$ 조회 적용.
* **측정 결과**: 분할 Undo `131.8 ms → 13.6~15.0 ms` (**`8.8~9.7배`**), 프로빈스 Redo `91.2 ms → 21.3~35.9 ms` (**`2.5~4.3배`**), 스포이드 `17.1 ms → 3.0~3.9 ms` (**`4.4~5.7배`**), 프로빈스 흡수 삭제 `94.2 ms → 45.2~48.3 ms` (**`2.0배`**).

## `4085512` — Perf(E21): 스테이트·전략구역·분할·이동 인터랙션 최적화
* `rank_adjacent_states` 로컬 ROI 수평 런 스캔, `ensureProvincePixelBounds()` 프로빈스 바운딩 박스 캐시, 스테이트/전략구역 클릭 시 단일 프로빈스 부분 리컬러, 이동 모드 R8 선택 마스크 서브 사각형 업로드 도입.
* **측정 결과**: 스테이트 히스토리 열기 `756.2 ms → 167.1~177.8 ms` (**`4.3~4.5배`**), 스테이트 우클릭 해제 `138.7 ms → 20.0~24.5 ms` (**`5.7~6.9배`**), 이동 프로빈스 선택 `195.2 ms → 45.0~54.4 ms` (**`3.6~4.3배`**), 이동 드래그 확정 `273.4 ms → 63.3~64.6 ms` (**`4.2~4.3배`**).

## `5db1d12` — Perf(E22): 지형·높이맵·강 보조 에디터 최적화
* `move_scalar_selection` 선택 픽셀 한정 `empty_lookup` 벡터화로 강 올가미 이동 시 전체 맵 수역 패킹 제거, 높이맵/강 디스플레이 32비트 `Uint32Array(256)` LUT 도입, 지형 팔레트 버튼 $O(1)$ 활성 전환.
* **측정 결과**: 강 올가미 이동 `290.8 ms → 20.9~23.6 ms` (**`12.3~13.9배`**), 높이맵 색상 토글 `88.1 ms → 19.0~20.6 ms` (**`4.3~4.6배`**), 강 탭 진입 `77.6 ms → 44.3~46.9 ms`.

## `8024820` — Perf(E23): 보급망·인접·건물 탭 레이어 분리 및 ROI 검증 최적화
* `#supply-svg` 4계층 분리, 미오프셋 철도 레벨 라벨 CSS `--supply-inv-zoom` 스케일링, 빈 보급 선택 캔버스 지연 할당(`-88 MiB`), 소수 프로빈스 보급망 검증 ROI 스캔, `AdjMode` 로컬 조회 및 서브 사각형 마스크, `BuildingView.updateSelection` 바운딩 박스 부분 업로드 적용.
* **측정 결과**: 철도 편집 선택 `580.6 ms → 11.7~12.4 ms` (**`46.8~49.6배`**), 건물 스테이트 클릭 `103.0 ms → 2.7~2.9 ms` (**`35.5~38.1배`**), 보급망 줌 스텝 `121.78 ms → 6.06~6.27 ms` (**`19.4~20.1배`**), 인접 프로빈스 쌍 클릭 `137.2 ms → 7.3~8.4 ms` (**`16.3~18.8배`**), 보급망 탭 콜드 진입 `1,240.8 ms → 310.7~329.1 ms` (**`3.8~4.0배`**).

## `f401fc8` — Perf(E24): 통행불가 오버레이 워커 직렬화 경량화 및 서브 사각형 업로드
* `ImpassableOverlay.schedule()`에서 수만 개 `Map`/`Set` 및 전체 스테이트 객체를 구조화 복제하는 대신 통행 불가 RGB만 `Uint32Array`로 사전 추출해 전달하고, 통행 불가 스테이트가 없는 맵은 워커 호출 자체를 즉시 생략하며 결과 바운딩 박스만 부분 업로드.
* **측정 결과**: 통합 브라우저 맵 열기 E2E `1,508.3 ms → 1,316.3~1,407.4 ms` 단축 및 워커 직렬화 메인 스레드 부하 제거.

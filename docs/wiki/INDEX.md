# HOI4 Province Painter — 성능·자원 최적화 위키 트리 (`docs/wiki/`)

> **브랜치**: `perf/experimental-optimization` (기준 커밋: `main` @ `aa8ebf6`)
> **목적**: 전 구간(앱 실행, 프로젝트 로드, 페이지/탭 전환, 레이어 토글, 모든 저장 경로, 해수면 경계 다듬기, 분할/이동/흡수/검증/건물 배치)의 **속도 향상**과 **CPU·RAM·VRAM 자원 절감**을 실험 루프(측정 → 가설 → 구현 → 테스트·벤치마크 → 유의미한 향상 시 커밋 / 하락·무의미 시 즉시 롤백)로 달성하고, 장기 작업에서도 맥락이 유실되지 않도록 핵심 불변식과 모든 실험 결과를 트리 형태로 관리한다.

---

## 1. 위키 트리 사이트맵 (Wiki Tree Sitemap)

* **[INDEX.md](./INDEX.md)** — 전체 개요, 절대 불변식(Invariants), 실험 프로토콜, 종합 성적표(Master Scoreboard)
* **[CHANGELOG.md](./CHANGELOG.md)** — 채택(Commit)된 최적화 내역 및 커밋별 전후 수치 기록
* **[EXPERIMENTS.md](./EXPERIMENTS.md)** — 채택(KEEP) 및 기각/롤백(ROLLBACK)된 모든 실험(`E01`~`E24`)의 가설·수치·원인 분석 로그 (같은 실패 재시도 방지)
* **아키텍처 참조 (`architecture/`)**
  * **[BACKEND_HOTPATHS.md](./architecture/BACKEND_HOTPATHS.md)** — Python/NumPy/Pillow 백엔드 핫패스, 배열 메모리 구조, 최적화 결과 아키텍처
  * **[FRONTEND_VRAM_AND_DOM.md](./architecture/FRONTEND_VRAM_AND_DOM.md)** — Canvas/WebGL/ImageData/Worker 메모리·VRAM 구조 및 지연 서피스 할당 전략
* **서브시스템별 상세 문서 (`subsystems/`)**
  * **[01_startup_and_load.md](./subsystems/01_startup_and_load.md)** — 앱 실행(지연 모듈 임포트), 맵 프로젝트 로드·8비트 PLTE/tRNS PNG 인코딩, 승점 수평 런 앵커링
  * **[02_coast_and_support_editors.md](./subsystems/02_coast_and_support_editors.md)** — 해수면 경계 다듬기(`smooth_heightmap_coast`), 월드 노멀맵, 스캔라인 페인트통, 강 검증기
  * **[03_saving_and_validators.md](./subsystems/03_saving_and_validators.md)** — `preview_save`, `commit_save`, 외부 파일 병렬 치환, 1px/월경지/X-crossing 검증, 자동 분할·이동·흡수·건물
  * **[04_frontend_modes_layers_vram.md](./subsystems/04_frontend_modes_layers_vram.md)** — 탭/모드 전환, 스테이트 선택 리컬러, 레이어 토글 워커, 캔버스/WebGL 유휴 VRAM·RAM 절감
  * **[05_realtime_drawing_and_12modes.md](./subsystems/05_realtime_drawing_and_12modes.md)** — 실시간 브러시 드로잉 스터터 제거(더티 렉트·제로 할당·WebGL 경계 서브업로드) 및 12개 전 탭 세부 인터랙션 지연 최적화

---

## 2. 절대 잊어버리면 안 되는 핵심 제약 및 불변식 (Critical Invariants)

1. **사용자 확정 아키텍처 원칙 (절대 위반 금지)**
   * **초기 코어 데이터 지연 로딩 금지**: 맵 폴더를 열 때 `provinces`/`terrain`/`rivers`/`heightmap`/메타데이터를 한 번에 로드하는 직관적 일괄 구조를 유지한다.
   * **로컬 바이너리 스트리밍 서버 도입 금지**: 가독성을 해치는 별도 바이너리 스트리밍 프로토콜 대신 깔끔한 `window.pywebview.api.*` JSON/DataURL 인터페이스를 유지한다.
   * **레이어 겹쳐보기 보존**: `terrain.bmp` / `rivers.bmp` 컬러 오버레이 합성 기능을 온전히 유지한다.
   * **바닐라 설치 폴더 절대 수정 금지**: `d:\SteamLibrary\steamapps\common\Hearts of Iron IV`는 읽기 전용 참조만 허용하며, 쓰기 벤치마크·테스트는 반드시 `tempfile.TemporaryDirectory()`에서만 수행한다.
   * **임시 바이트코드/캐시 오염 금지**: Python 실행 시 `PYTHONDONTWRITEBYTECODE=1` / `-B`를 사용하여 작업 트리를 깨끗하게 유지한다.

2. **게임 데이터 무결성 불변식**
   * `provinces.bmp`는 안티앨리어싱·색공간 변환 없는 **정확한 RGB 정수 일치**가 생명이다 (`imageSmoothingEnabled = false`, `premultiplyAlpha: 'none'`, `colorSpaceConversion: 'none'`).
   * `terrain.bmp`와 `rivers.bmp` 저장 시 **원본 256 엔트리 팔레트와 인덱스 값**이 보존되어야 하며, `rivers.bmp` 헤더 오프셋 `46`·`50`(`biClrUsed`, `biClrImportant`)은 `0`으로 기록되어야 한다.
   * `definition.csv`는 행 번호 = 프로빈스 ID 불변식을 지키며 빈 슬롯은 `id;0;0;0;land;false;unknown;0` placeholder로 채운다.
   * 기존 전체 회귀 테스트(`unittest discover` 104건, `tests.test_core` 187건, `node --test tests/*.cjs` 36건)가 **매 실험마다 100% 통과**해야만 커밋 자격이 주어진다.

3. **실험 및 측정 위생 규칙 (Benchmark Hygiene)**
   * Python의 `tracemalloc`은 활성화되어 있는 동안 모든 `PyMem_Malloc`에 훅을 걸어 순수 실행 시간을 수 배 왜곡시킨다. 대신 제로 오버헤드 Win32 `K32GetProcessMemoryInfo`로 실제 프로세스 RSS/PeakWorkingSet을 측정한다.
   * 노이즈 범위나 역효과 변경(`E03`, `E04`, `E13a`)은 즉시 `git checkout --`으로 **롤백**하고 `EXPERIMENTS.md`에 `ROLLBACK`으로 기록한다.

---

## 3. 종합 성능·자원 성적표 (Master Scoreboard)

> 표준 `5632 × 2048` (`11,534,336` 픽셀) HOI4 맵 기준 실측 수치 (`tests/perf_backend_suite.py` & `tests/perf_frontend_suite.cjs`).

| 구분 | 지표 | Baseline (`v0` @ `aa8ebf6`) | 최종 (`Current`) | 향상 배율 / 절감율 |
| --- | --- | ---: | ---: | ---: |
| **앱 실행** | `startup_import_ms` / `startup_rss_mb` | 343.02 ms / 37.27 MB | **285.18 ms / 31.01 MB** | **-16.9% 시간 / -16.8% 초기 RAM** (`E01`: 최저 259.4ms / 29.9MB) |
| **맵 로드** | `load_map_folder_ms` (5632×2048 전체) | 795.22 ms | **702.70 ms** | **-11.6% 단축** |
| **맵 로드** | `load_peak_rss_mb` / `load_payload_mb` | 468.74 MB / 10.65 MB | **215.81~257.41 MB / 9.19 MB** | **피크 RAM 최대 -54.0% (-252.9 MB) / 페이로드 -13.7%** |
| **승점** | `load_victory_points_ms` (1,502개) | 212.20 ms | **82.45 ms** | **2.57배 가속 (-61.1%)** |
| **수변 다듬기** | `coast_smooth_w2_ms` / `w24_ms` | 509.40 ms / 949.69 ms | **37.16 ms / 29.79 ms** | **13.7배 / 31.9배 가속** |
| **노멀맵** | `world_normal_ms` | 572.22 ms | **216.38 ms** | **2.64배 가속 (-62.2%)** |
| **페인트통** | `flood_fill_rgb_ms` / `terrain_ms` | 178.14 ms / 184.46 ms | **1.08 ms / 0.30 ms** | **165배 / 615배 가속** |
| **검색/중심점** | `locate_province_ms` / `centroids_ms` | 47.72 ms / 1,154.74 ms | **23.80 ms / 106.79 ms** | **2.01배 / 10.8배 가속** |
| **검증기** | `xcrossing_ms` / `rivers_ms` | 168.41 ms / 206.00 ms | **89.44 ms / 85.92 ms** | **1.88배 / 2.40배 가속** |
| **검증기** | `one_pixel_ms` / `exclaves_ms` | 17,335.81 ms / 18,840.38 ms | **98.42 ms / 355.42 ms** | **176배 / 53.0배 가속** |
| **편집 도구** | `split_30k_px_ms` / `move_ms` / `absorb_ms` | 784.48 / 131.01 / 231.81 ms | **152.02 / 22.65 / 47.14 ms** | **5.16배 / 5.78배 / 4.92배 가속** |
| **건물 편집** | `building_map_init_ms` (5632×2048) | 648.77 ms | **86.61 ms** | **7.49배 가속 (-86.6%)** |
| **저장** | `preview_save_40new_ms` / `commit_save_ms` | 1,645.89 ms / 2,458.97 ms | **216.86 ms / 602.77 ms** | **7.59배 / 4.08배 가속** |
| **탭 전환** | `mode_switch_state_cold_ms` | 199.24 ms | **75.72 ms** | **2.63배 가속 (-62.0%)** |
| **스테이트 클릭** | `state_select_recolor_warm_ms` | 198.80 ms | **23.99 ms** | **8.29배 가속 (-87.9%)** |
| **레이어 워커** | `country_overlay_both_ms` / `borders_ms` | 305.02 ms / 229.81 ms | **154.11 ms / 84.16 ms** | **1.98배 / 2.73배 가속** |
| **레이어 워커** | `impassable_ms` / `province_id_ms` | 65.75 ms / 211.43 ms | **31.30 ms / 54.01 ms** | **2.10배 / 3.91배 가속** |
| **보호 레이어** | `protect_overlay_ms` | 42.35 ms | **32.34 ms** | **1.31배 가속 (-23.6%)** |
| **프론트 VRAM** | 초기 풀사이즈 2D 캔버스 VRAM | 440.0 MB (10장) | **44.0 MB (1장, 보호 활성 시 88 MB)** | **-396.0 MB (-90.0%) 즉시 절감** (+ 비활성 WebGL 스테이트 텍스처 -59 MB) |
| **프론트 RAM** | 초기 JS RGBA `ImageData` RAM | 264.0 MB (6벌 + 44MB 누수) | **132.0 MB (3벌, 누수 0)** | **-132.0 MB (-50.0%) 절감 + 44 MB 누수 해결** |

---

## 4. 실시간 드로잉 및 12개 전 모드 세부 인터랙션 성적표 (`tests/perf_interaction_suite.cjs`)

> 실제 Headless Chromium(Microsoft Edge CDP) + 실제 `main.Api()` 백엔드 기준 `5632 × 2048` (`11,534,336` 픽셀) 통합 측정 결과.

| 모드 / 카테고리 | 세부 동작 지표 | 2차 루프 전 (`b0be6bb`) | 최종 (`f401fc8`) | 향상 배율 |
| --- | --- | ---: | ---: | ---: |
| **실시간 드로잉 (`province`)** | 브러시 스텝 평균 / p95 | 8.47 ms / 12.5 ms | **0.39 ms / 0.1 ms** | **21.7배 (p95 125배)** |
| **실시간 드로잉 (국가 색상 활성)** | 국가 색상 합성 중 브러시 스텝 | 36.15 ms | **0.54 ms** (최저 0.44 ms) | **66.9~82.2배** |
| **실시간 드로잉 (`terrain`)** | 지형 브러시 스텝 평균 / 종료 | 6.24 ms / 16.9 ms | **0.01 ms / 7.5 ms** | **624배 / 2.25배** |
| **실시간 드로잉 (`heightmap`)** | 32px 스텝 / 128px 대형 브러시 스텝 | 6.04 ms / 7.32 ms | **0.37 ms / 0.30 ms** | **16.3배 / 24.4배** |
| **실시간 드로잉 (`heightmap`)** | 32px 종료 / 128px 대형 브러시 종료 | 21.2 ms / 36.3 ms | **11.9 ms / 14.7 ms** | **1.78배 / 2.47배** |
| **실시간 드로잉 (`rivers`)** | 직교 1px 브러시 스텝 평균 / p95 | 14.55 ms / 26.3 ms | **0.02 ms / 0.1 ms** | **727배 / 263배** |
| **뷰포트 팬/줌** | 마커 표시 중 팬 / 마우스 휠 줌 | 7.57 ms / 0.15 ms | **0.02 ms / 0.03 ms** | **378배 / 5.0배** |
| **1. 프로빈스 편집 (`province`)** | 스포이드 / 페인트통 / 인접 흡수 삭제 | 17.1 / 54.6 / 94.2 ms | **3.9 / 34.1 / 48.3 ms** | **4.38배 / 1.60배 / 1.95배** |
| **2. 자동 분할 (`split`)** | 탭 진입 / 분할 실행 / 분할 Undo | 5.9 / 174.7 / 131.8 ms | **0.5 / 128.5 / 15.0 ms** | **11.8배 / 1.36배 / 8.79배** |
| **3. 프로빈스 이동 (`move`)** | 탭 진입 / 프로빈스 선택 / 드래그 확정 | 27.0 / 195.2 / 273.4 ms | **10.6 / 45.0 / 64.6 ms** | **2.55배 / 4.34배 / 4.23배** |
| **4. 스테이트 할당 (`state`)** | 클릭 선택 / Shift 할당 / 우클릭 해제 | 64.9 / 77.2 / 138.7 ms | **21.4 / 29.8 / 24.5 ms** | **3.03배 / 2.59배 / 5.66배** |
| **4. 스테이트 히스토리 (`state`)** | 스테이트 히스토리 다이얼로그 열기 | 756.2 ms | **177.8 ms** (최저 167.1 ms) | **4.25~4.53배** |
| **5. 전략구역 (`region`)** | 클릭 선택 / Shift 할당 / 우클릭 해제 | 34.2 / 35.2 / 36.8 ms | **20.1 / 16.3 / 17.2 ms** | **1.70배 / 2.16배 / 2.14배** |
| **6. 참고 이미지 (`reference`)** | 탭 진입 / 이미지 드래그 변형 스텝 | 5.7 ms / 0.05 ms | **0.3 ms / 0.02 ms** | **19.0배 / 2.50배** |
| **7. 인접 (`adjacency`)** | 탭 진입 / From-To 두 프로빈스 클릭 | 196.3 ms / 137.2 ms | **137.0 ms / 7.3 ms** | **1.43배 / 18.8배** |
| **8. 지형 (`terrain`)** | 탭 진입 / 페인트통 / 올가미 이동 | 38.0 / 37.7 / 26.2 ms | **21.9 / 25.7 / 18.8 ms** | **1.74배 / 1.47배 / 1.39배** |
| **9. 높이맵 (`heightmap`)** | 탭 진입 / 색상 토글 / 프로빈스 채우기 | 78.9 / 88.1 / 20.5 ms | **46.0 / 19.0 / 15.7 ms** | **1.72배 / 4.64배 / 1.31배** |
| **10. 강 (`rivers`)** | 탭 진입 / 올가미 이동 / 토폴로지 검증 | 77.6 / 290.8 / 127.0 ms | **44.3 / 21.8 / 102.3 ms** | **1.75배 / 13.3배 / 1.24배** |
| **11. 보급망 (`supply`)** | 탭 콜드 진입 / 철도 선택 / 레벨 변경 / 줌 | 1,240.8 / 580.6 / 221.3 / 121.8 ms | **329.1 / 12.4 / 89.7 / 6.27 ms** | **3.77배 / 46.8배 / 2.47배 / 19.4배** |
| **12. 건물 배치 (`buildings`)** | 스테이트 클릭 선택 / 미세 이동 프리뷰 | 103.0 ms / - | **2.7 ms / 0.32 ms** | **38.1배** |

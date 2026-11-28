# HOI4 Province Painter — 성능·자원 최적화 위키 트리 (`docs/wiki/`)

> **브랜치**: `perf/experimental-optimization` (기준 커밋: `main` @ `aa8ebf6`)
> **목적**: 전 구간(앱 실행, 프로젝트 로드, 페이지/탭 전환, 레이어 토글, 모든 저장 경로, 해수면 경계 다듬기, 분할/이동/흡수/검증/건물 배치)의 **속도 향상**과 **CPU·RAM·VRAM 자원 절감**을 실험 루프(측정 → 가설 → 구현 → 테스트·벤치마크 → 유의미한 향상 시 커밋 / 하락·무의미 시 즉시 롤백)로 달성하고, 장기 작업에서도 맥락이 유실되지 않도록 핵심 불변식과 모든 실험 결과를 트리 형태로 관리한다.

---

## 1. 위키 트리 사이트맵 (Wiki Tree Sitemap)

* **[INDEX.md](./INDEX.md)** — 전체 개요, 절대 불변식(Invariants), 실험 프로토콜, 종합 성적표(Scoreboard)
* **[CHANGELOG.md](./CHANGELOG.md)** — 채택(Commit)된 최적화 내역 및 커밋별 전후 수치 기록
* **[EXPERIMENTS.md](./EXPERIMENTS.md)** — 채택(KEEP) 및 기각/롤백(ROLLBACK)된 모든 실험의 가설·수치·원인 분석 로그 (같은 실패 재시도 방지)
* **아키텍처 참조 (`architecture/`)**
  * **[BACKEND_HOTPATHS.md](./architecture/BACKEND_HOTPATHS.md)** — Python/NumPy/Pillow 백엔드 핫패스, 배열 메모리 구조, 복잡도 분석
  * **[FRONTEND_VRAM_AND_DOM.md](./architecture/FRONTEND_VRAM_AND_DOM.md)** — Canvas/WebGL/ImageData/Worker 메모리·VRAM 구조 및 지연 할당 전략
* **서브시스템별 상세 문서 (`subsystems/`)**
  * **[01_startup_and_load.md](./subsystems/01_startup_and_load.md)** — 앱 실행(모듈 임포트) 및 맵 프로젝트 로드·PNG 인코딩·메모리 절감
  * **[02_coast_and_support_editors.md](./subsystems/02_coast_and_support_editors.md)** — 해수면 경계 다듬기(`smooth_heightmap_coast`), 노멀맵, 페인트통, 강/지형/보급 편집
  * **[03_saving_and_validators.md](./subsystems/03_saving_and_validators.md)** — `preview_save`, `commit_save`, 외부 파일 치환, X-crossing/1px/월경지/강 검증, 분할·이동·건물
  * **[04_frontend_modes_layers_vram.md](./subsystems/04_frontend_modes_layers_vram.md)** — 탭/모드 전환, 스테이트 선택 리컬러, 레이어 토글 워커, 캔버스/WebGL VRAM 절감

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
   * 기존 전체 회귀 테스트(`unittest discover`, `tests.test_core`, `node --test tests/*.cjs`)가 **매 실험마다 100% 통과**해야만 커밋 자격이 주어진다.

3. **실험 및 측정 위생 규칙 (Benchmark Hygiene)**
   * Python의 `tracemalloc`은 활성화되어 있는 동안 모든 `PyMem_Malloc`에 훅을 걸어 순수 실행 시간을 2~5배 왜곡시킨다. 따라서 **실행 시간(Wall-clock ms) 측정과 메모리 피크 측정은 반드시 분리된 호출**로 수행한다.
   * 노이즈 범위(±2~3% 이내의 미세 변동)나 가독성만 해치고 실익이 없는 변경은 과감히 `git checkout --`으로 **롤백**하고 `EXPERIMENTS.md`에 `ROLLBACK`으로 기록한다.

---

## 3. 종합 성능·자원 성적표 (Master Scoreboard)

> 기준(`Baseline v0`, 커밋 `aa8ebf6`) 측정 완료 후 매 커밋마다 최신 수치로 갱신한다.

| 구분 | 지표 | Baseline (`v0`) | 현재 (`Current`) | 개선율 |
| --- | --- | ---: | ---: | ---: |
| **앱 실행** | `startup_import_ms` / `startup_rss_mb` | 343.02 ms / 37.27 MB | 343.02 ms / 37.27 MB | 기준 |
| **맵 로드** | `load_map_folder_ms` (5632×2048 전체) | 795.22 ms | 795.22 ms | 기준 |
| **맵 로드** | `load_peak_rss_mb` / `load_payload_mb` | 468.74 MB / 10.65 MB | 468.74 MB / 10.65 MB | 기준 |
| **승점** | `load_victory_points_ms` (1,502개) | 212.20 ms | 212.20 ms | 기준 |
| **수변 다듬기** | `coast_smooth_w2_ms` / `w24_ms` | 509.40 ms / 949.69 ms | 509.40 ms / 949.69 ms | 기준 |
| **노멀맵** | `world_normal_ms` | 572.22 ms | 572.22 ms | 기준 |
| **페인트통** | `flood_fill_rgb_ms` / `terrain_ms` | 178.14 ms / 184.46 ms | 178.14 ms / 184.46 ms | 기준 |
| **검색/중심점** | `locate_province_ms` / `centroids_ms` | 47.72 ms / 1,154.74 ms | 47.72 ms / 1,154.74 ms | 기준 |
| **검증기** | `xcrossing_ms` / `rivers_ms` | 168.41 ms / 206.00 ms | 168.41 ms / 206.00 ms | 기준 |
| **검증기** | `one_pixel_ms` / `exclaves_ms` | 17,335.81 ms / 18,840.38 ms | 17,335.81 ms / 18,840.38 ms | 기준 |
| **편집 도구** | `split_30k_px_ms` / `move_ms` / `absorb_ms` | 784.48 / 131.01 / 231.81 ms | 784.48 / 131.01 / 231.81 ms | 기준 |
| **건물 편집** | `building_map_init_ms` (5632×2048) | 648.77 ms | 648.77 ms | 기준 |
| **저장** | `preview_save_40new_ms` / `commit_save_ms` | 1,645.89 ms / 2,458.97 ms | 1,645.89 ms / 2,458.97 ms | 기준 |
| **탭 전환** | `mode_switch_state_cold_ms` | 199.24 ms | 199.24 ms | 기준 |
| **스테이트 클릭** | `state_select_recolor_warm_ms` | 198.80 ms | 198.80 ms | 기준 |
| **레이어 워커** | `country_overlay_both_ms` / `borders_ms` | 305.02 ms / 229.81 ms | 305.02 ms / 229.81 ms | 기준 |
| **레이어 워커** | `impassable_ms` / `province_id_ms` | 65.75 ms / 211.43 ms | 65.75 ms / 211.43 ms | 기준 |
| **보호 레이어** | `protect_overlay_ms` | 42.35 ms | 42.35 ms | 기준 |
| **프론트 VRAM** | 유휴 풀사이즈 2D 캔버스 VRAM | 440.0 MB (10장) | 440.0 MB (10장) | 기준 |
| **프론트 RAM** | 유휴 JS RGBA 버퍼 RAM | 264.0 MB (6벌) | 264.0 MB (6벌) | 기준 |

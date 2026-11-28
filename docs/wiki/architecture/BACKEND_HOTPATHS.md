# 백엔드 핫패스 및 메모리 구조 (`architecture/BACKEND_HOTPATHS.md`)

[← INDEX로 돌아가기](../INDEX.md)

`5632 × 2048` 표준 HOI4 지도 기준 총 픽셀 수는 **11,534,336개 (`11.53M`)**입니다.
* 8비트 단일 채널 배열(`terrain_arr`, `heightmap_arr`, `rivers_arr`, `bool` 마스크): **11.00 MiB (11.53 MB)**
* 24비트 RGB 배열(`provinces_arr`, `disk_provinces_arr`): **33.00 MiB (34.60 MB)**
* 32비트 정수/실수 배열(`int32`, `uint32`, `float32`, `RGBA`): **44.00 MiB (46.14 MB)**
* 64비트 정수/실수 배열(`int64`, `float64`): **88.00 MiB (92.27 MB)**
* 24비트 RGB 전체 공간 불리언 테이블(`np.bool_` `1 << 24`): **16.00 MiB** (L3 캐시 친화적)
* 24비트 RGB 전체 공간 정수 테이블(`np.int32` `1 << 24`): **64.00 MiB** (주의: 1,153만 픽셀 전체 랜덤 조회 시 L3 캐시 미스 유발 → 수평 런 압축 후 조회할 것!)

---

## 확립된 백엔드 고성능 패턴 (Established Optimization Patterns)

1. **8비트 인덱스 팔레트 직렬 PNG 인코딩 (`core/map_loader.py` — E02)**
   * `terrain.bmp`와 `rivers.bmp`를 24비트 RGB(`33 MiB`) / 32비트 RGBA(`44 MiB`)로 부풀리지 않고, Pillow `P` 모드 팔레트(`PLTE`)와 256바이트 투명도 청크(`info["transparency"] = bytes(256)`)로 바로 PNG 인코딩하여 로드 시 피크 메모리를 **253 MB 절감**했다.

2. **인플레이스 RGB 패킹 (`rgb_to_int` — E02)**
   * `(r.astype(int32) << 16) | (g.astype(int32) << 8) | b.astype(int32)`는 최소 5개의 `44 MiB` 중간 배열을 생성한다. 대신 `out = np.empty((H, W), dtype=np.int32)` 한 장에 대입·시프트·OR(`<<= 8`, `|=`)를 인플레이스로 수행한다.

3. **채널 0 조기 쇼트서킷 + 로컬 바운딩 박스 ROI (`E05`, `E10`, `E12`)**
   * 단일 프로빈스나 수역 하나를 조작할 때 `(arr[..., 0] == r)`로 첫 채널에서 후보를 1/256로 줄인 뒤 나머지 채널을 검사하고, `[y0:y1, x0:x1]` 로컬 ROI 슬라이스에서만 후속 연산(`smooth_heightmap_coast`, `split_region`, `find_best_absorber_rgb`)을 수행한다.

4. **온디맨드 행 스캔라인 탐색 (`_scanline_connected_spans` — E06)**
   * 페인트통(`flood_fill_rgb_connected`, `fill_scalar_layer_in_province`)은 전체 지도 마스크를 만들지 않고 시드 행에서 시작해 실제 도달한 행의 연속 구간만 따라가며 채운다 (`178ms → 1.08ms`).

5. **수평 런(Horizontal Run-Length) 기하·위상 연산 (`E09`, `E10`, `E13b`)**
   * `5632 × 2048` 프로빈스 맵은 `11.53M` 픽셀이지만 수평 연속 런은 약 `180,000`개(64배 압축)뿐이다.
   * 월경지(`find_exclaves`)는 런 단위 Union-Find로 `18.8s → 0.35s`, 전체 중심점(`get_province_centroids`)은 등차수열 합 공식($\sum x = L x_0 + L(L-1)/2$)으로 `1.15s → 0.10s`, 승점 최근접 육지 픽셀(`anchor_victory_points`)은 런 구간 클램핑으로 `212ms → 82ms`를 달성했다.

6. **단일 패스 일괄 집계 및 병렬 저장 (`E11`)**
   * 저장 시 `packed` 버퍼 1회 생성 후 `analyze_for_save`, `find_adjacent_colors`(희소 픽셀 4이웃 직접 탐색), `find_dominant_terrains_batch`(`(group << 8) | terrain` 결합 카운트)가 공유하며, 더티 BMP들과 `definition.csv`는 `ThreadPoolExecutor`로 병렬 기록한다.

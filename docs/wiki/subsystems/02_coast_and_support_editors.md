# 02. 해수면 경계 다듬기 및 보조 편집기 (`subsystems/02_coast_and_support_editors.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* [core/support_editors.py](../../core/support_editors.py) — `smooth_heightmap_coast`, `flood_fill_rgb_connected`, `fill_scalar_layer_in_province`, `validate_river_topology`
* [core/normal_map.py](../../core/normal_map.py) — `generate_world_normal`

## 적용 완료된 최적화 (`E05`, `E06`, `E07`, `E08`)
1. **해수면 경계 다듬기 로컬 ROI 슬라이싱 (`E05` — `2cee5f1`)**
   * 클릭한 수역 컴포넌트의 바운딩 박스 `± (ramp_width + 1)` 영역만 잘라내어 24비트 육지 LUT 판별, 거리 맵 팽창, 벡터화된 smoothstep 보간(`3t^2 - 2t^3`)을 수행.
   * `width=2`: `509.40 ms → 37.16 ms` (**`13.7배` 가속**), `width=24`: `949.69 ms → 29.79 ms` (**`31.9배` 가속**), 변경 픽셀 수(`1,753`) 100% 동일.
2. **온디맨드 행 스캔라인 페인트통 (`E06` — `38dc645`)**
   * 클릭 시 전체 지도 크기 마스크(`33~44 MiB`)를 만들던 구조를 제거하고 도달한 행의 연속 구간만 추적하는 `_scanline_connected_spans` 도입.
   * 프로빈스 페인트통 `178.14 ms → 1.08 ms` (**`165배`**), 지형 페인트통 `184.46 ms → 0.30 ms` (**`615배`**).
3. **월드 노멀맵 256행 스트립 파이프라인 (`E07` — `facaf97`)**
   * `np.roll` 4회 및 전체 해상도 `float32` 임시 배열들을 제거하고 256행 청크 버퍼를 재사용해 L3 캐시 내부에서 Sobel 기울기·정규화를 수행.
   * `572.22 ms → 216.38 ms` (**`2.64배` 가속**), ~350 MB 임시 메모리 절감.
4. **강 토폴로지 검증기 1D `bytearray` 순회 (`E08` — `85f31c7`)**
   * 파이썬 좌표 튜플 리스트 대신 1D `bytearray` 방문 표시와 정수 인덱스 스택으로 컴포넌트를 검사.
   * `206.00 ms → 85.92 ms` (**`2.40배` 가속**).

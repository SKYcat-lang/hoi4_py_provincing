# 02. 해수면 경계 다듬기 및 보조 편집기 (`subsystems/02_coast_and_support_editors.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* `core/support_editors.py` — `smooth_heightmap_coast` (해수면 경계 다듬기), `flood_fill_rgb_connected`, `fill_scalar_layer_in_province`, `validate_river_topology`, `apply_terrain_stroke`, `apply_heightmap_changes`
* `core/normal_map.py` — `generate_world_normal` (월드 노멀맵 생성)

## 주요 실험 후보
1. **E04 (`smooth_heightmap_coast`)**: 클릭한 수역 프로빈스의 픽셀 바운딩 박스 `[y0..y1, x0..x1]`를 먼저 구한 뒤 `± (ramp_width + 1)` 로컬 ROI에서만 `touches_water`, 인접 육지 판별(24비트 LUT), `ramp_width` 팽창 및 벡터화된 smoothstep 높이 보간을 수행.
2. **E05 (`generate_world_normal`)**: `np.roll` 제거 및 행 청크(Row-chunked) `float32` 연산으로 피크 RAM을 ~300 MiB → ~45 MiB 이하로 낮추고 L3 캐시 효율 극대화.
3. **E06 (`flood_fill_rgb_connected` / `fill_scalar_layer_in_province`)**: 3차원 `(H, W, 3)` `33 MiB` 임시 비교 배열 제거 및 스캔라인(Scanline) Flood Fill로 전환하여 페인트통 응답 속도 및 메모리 개선.
4. **E07 (`validate_river_topology`)**: 강 픽셀(`rivers <= 11`) 컴포넌트 검사를 스캔라인 런 Union-Find로 가속화.

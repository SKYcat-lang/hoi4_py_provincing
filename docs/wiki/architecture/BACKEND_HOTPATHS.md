# 백엔드 핫패스 및 메모리 구조 (`architecture/BACKEND_HOTPATHS.md`)

`5632 × 2048` 표준 HOI4 지도 기준 총 픽셀 수는 **11,534,336개 (`11.53M`)**입니다.
* 8비트 단일 채널 배열(`terrain_arr`, `heightmap_arr`, `rivers_arr`, `bool` 마스크): **11.00 MiB (11.53 MB)**
* 24비트 RGB 배열(`provinces_arr`, `disk_provinces_arr`): **33.00 MiB (34.60 MB)**
* 32비트 정수/실수 배열(`int32`, `uint32`, `float32`, `RGBA`): **44.00 MiB (46.14 MB)**
* 64비트 정수/실수 배열(`int64`, `float64`): **88.00 MiB (92.27 MB)**

## 주요 병목 지점 목록

1. **`main.py` 초기 임포트**: 프로세스 기동 시 20개 이상의 하위 모듈(건물 3D 메쉬, 노멀맵, 분할기, 압축기 등)을 즉시 임포트함.
2. **`core/map_loader.py` PNG 인코딩**:
   * `rivers.bmp` 투명 오버레이 생성 시 8비트 팔레트 이미지를 24비트 RGB(`33 MiB`) → 32비트 RGBA(`44 MiB`)로 확장 후 32비트 PNG로 압축 중. PNG 표준의 8비트 팔레트 `transparency`(tRNS 청크)를 활용하면 데이터량이 1/4로 줄어든다.
   * `terrain.bmp` 컬러 오버레이 PNG도 24비트 RGB 변환 없이 팔레트 보존 `P` 모드 PNG 인코딩 가능 여부를 검증할 가치가 있다.
3. **`core/support_editors.py` — `smooth_heightmap_coast` (해수면 경계 다듬기)**:
   * 클릭한 바다/호수 프로빈스 하나만 다듬는데도 매번 전체 지도(`5632×2048`)에 대해 `np.all(..., axis=2)`, `np.isin(packed, land_keys)`, `ramp_width`회 전체 해상도 boolean 팽창(dilation)을 수행하고 마지막에 파이썬 픽셀 루프를 돈다.
   * 해결 방향: 클릭한 수역 프로빈스의 바운딩 박스 `± (ramp_width + 1)` 로컬 ROI 슬라이스에서만 연산 + 24비트 룩업 테이블 + 벡터화된 smoothstep 보간.
4. **`core/normal_map.py` — `generate_world_normal`**:
   * `np.roll` 2회 및 다중 전체 해상도 `float32` 임시 배열 생성으로 피크 메모리 ~300MB 이상 사용 및 L3 캐시 미스 유발.
   * 해결 방향: 행 청크(Row-chunked, 예: 256행 단위) 슬라이싱으로 L3 캐시 내부에서 노멀 계산 후 리사이즈.
5. **`core/validators.py` — `find_one_pixel_provinces` & `find_exclaves`**:
   * 현재 `_find_connected_components`가 1,153만 픽셀 전체를 순수 파이썬 이중 루프 + `deque` BFS로 순회(수 초 이상 소요).
   * `find_one_pixel_provinces`는 상하좌우 4이웃과 색이 모두 다른 고립 픽셀만 벡터 비교하면 컴포넌트 생성 없이 즉시 구해진다.
   * `find_exclaves`는 스캔라인 수평 런(Run-Length) 기반 Union-Find로 노드 수를 1,153만 개 → 약 45만 개로 줄일 수 있다.
6. **`core/map_saver.py` — `build_new_provinces` / `find_dominant_terrain`**:
   * 신규 프로빈스가 $K$개일 때 `find_dominant_terrain`이 전체 `5632×2048` 배열을 $K$번 처음부터 스캔함($O(K \cdot N)$).
   * 단일 패스 인덱싱 또는 `ProvincePixelIndex` 바운딩 박스로 $O(N)$화 가능.
7. **`main.py` — `get_province_centroids` & `core/province_locator.py`**:
   * `int64`/`float64` 배열 다수 할당 + `np.unique` 정렬 대신 수평 런 공식($\sum x = L x_0 + L(L-1)/2$) 적용 가능.
8. **`core/building_editor.py` — `BuildingMap.__init__`**:
   * `np.searchsorted` 이진 탐색(1,153만 픽셀) 대신 24비트 룩업 테이블 인덱싱 가능.

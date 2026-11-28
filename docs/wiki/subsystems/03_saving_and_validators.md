# 03. 저장 경로 및 검증·분할·건물 (`subsystems/03_saving_and_validators.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* `core/map_saver.py` & `main.py` (`preview_save`, `commit_save`)
* `core/external_files.py` (`apply_absorption_to_all`)
* `core/validators.py` (`find_one_pixel_provinces`, `find_exclaves`) & `core/xcrossing.py`
* `core/province_locator.py`, `main.py` (`get_province_centroids`), `core/split.py`, `core/province_mover.py`, `core/delete.py`, `core/building_editor.py`

## 주요 실험 후보
1. **E08 (`find_one_pixel_provinces` & `find_exclaves`)**:
   * `find_one_pixel_provinces`: 전체 BFS 대신 4방향 이웃 불일치 벡터 연산으로 $O(N)$ 단일 패스 처리.
   * `find_exclaves`: 1,153만 픽셀 파이썬 BFS 및 월경지별 전체 배열 재스캔(`np.where(labels == cid)`)을 제거하고 수평 런(Run-Length) Union-Find + 런 역인덱스로 교체.
2. **E09 (`build_new_provinces` / `find_dominant_terrain`)**: 신규 프로빈스 $K$개 저장 시 전체 맵을 $K$번 스캔하던 $O(K \cdot N)$ 병목을 단일 패스 바운딩/집계로 $O(N)$화 + BMP 병렬 저장 검토.
3. **E10 (`get_province_centroids` & `locate_province`)**: 수평 런 합산 공식($\sum x = L x_0 + L(L-1)/2$) 및 단일 채널 쇼트서킷 마스크(`(arr[...,0]==r)` 먼저 필터링) 도입.
4. **E11 (`BuildingMap.__init__`)**: `np.searchsorted` 이진 탐색을 24비트 LUT 직접 인덱싱으로 교체.
5. **E12 (`apply_absorption_to_all`)**: 수백 개 스테이트/유닛/디시전 파일 갱신 시 정규식 사전 필터 및 병렬 처리 도입.

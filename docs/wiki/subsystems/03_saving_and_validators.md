# 03. 저장 경로 및 검증·분할·건물 (`subsystems/03_saving_and_validators.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* [core/map_saver.py](../../core/map_saver.py), [core/province_analyzer.py](../../core/province_analyzer.py), [core/area_assignments.py](../../core/area_assignments.py), [core/external_files.py](../../core/external_files.py), [main.py](../../main.py) (`preview_save`, `commit_save`)
* [core/validators.py](../../core/validators.py), [core/xcrossing.py](../../core/xcrossing.py)
* [core/split.py](../../core/split.py), [core/province_mover.py](../../core/province_mover.py), [core/delete.py](../../core/delete.py), [core/province_locator.py](../../core/province_locator.py), [core/building_editor.py](../../core/building_editor.py)

## 적용 완료된 최적화 (`E09`, `E10`, `E11`, `E12`)
1. **맵 무결성 검증기 전면 벡터/런화 (`E09` — `4f7a77e`)**
   * `find_one_pixel_provinces`: 4방향 이웃 불일치 단일 패스 벡터 연산 (`17,335.81 ms → 98.42 ms`, **`176배`**).
   * `find_exclaves`: 수평 런 Union-Find + 런 역인덱스 (`18,840.38 ms → 355.42 ms`, **`53.0배`**).
   * `find_all_xcrossings`: 대각 불일치 조기 필터링 (`168.41 ms → 89.44 ms`, **`1.88배`**).
2. **중심점·건물 맵·검색·이동·흡수 최적화 (`E10` — `609bf03`)**
   * `get_province_centroids`: 수평 런 등차수열 합 공식 (`1,154.74 ms → 106.79 ms`, **`10.8배`**).
   * `BuildingMap.__init__`: 24비트 LUT 직접 매핑 (`648.77 ms → 86.61 ms`, **`7.49배`**).
   * `absorb_province` / `move_province_group` / `locate_province`: 채널 0 쇼트서킷 및 로컬 ROI 크롭 (`4.92배` / `5.78배` / `2.01배`).
3. **일괄 저장 파이프라인 고속화 (`E11` — `224e8f7`)**
   * `find_dominant_terrains_batch`로 신규 프로빈스 지형 추론을 $O(K \cdot N) \to O(N)$ 단일 패스화, 희소 타겟 인접 탐색(`find_adjacent_colors`), `group_desired_by_area`로 스테이트/전략구역 비교를 $O(P)$화, 더티 BMP + `definition.csv` 병렬 쓰기 및 외부 텍스트 파일 바이트 정규식 사전 필터 적용.
   * `preview_save` `1,645.89 ms → 216.86 ms` (**`7.59배`**), `commit_save` `2,458.97 ms → 602.77 ms` (**`4.08배`**).
4. **프로빈스 자동 분할 ROI 및 플랫 버퍼화 (`E12` — `0328bd4`)**
   * 대상 프로빈스 바운딩 박스 내부에서만 시드 평등화·우선순위 성장·경계 평활화·소조각 병합을 수행하고 `split_province_at`에서 전체 지도 라벨 할당(`44 MB`)을 생략.
   * `split_30k_px_ms` `784.48 ms → 152.02 ms` (**`5.16배`**).

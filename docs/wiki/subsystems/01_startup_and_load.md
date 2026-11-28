# 01. 앱 실행 및 프로젝트 로드 (`subsystems/01_startup_and_load.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* [main.py](../../main.py) 및 [core/building_api.py](../../core/building_api.py) — 프로세스 기동 임포트 경로 및 병렬 맵 로더
* [core/map_loader.py](../../core/map_loader.py) — BMP 병렬 디코딩 및 8비트 팔레트 PNG 인코딩
* [core/victory_points.py](../../core/victory_points.py) — 현재 모드 승점 해석 및 수평 런 최근접 픽셀 앵커링

## 적용 완료된 최적화 (`E01`, `E02`, `E13b`)
1. **지연 임포트 및 팔레트 DOM 지연 초기화 (`E01` — `63db867`)**
   * `webview`(WinForms/CLR) 및 `BuildingEditor`/`BuildingModels`를 실제 창 실행·건물 탭 진입 시점에 임포트하고, 프론트엔드 경계 색상 드로어 3종의 내부 캔버스/DOM 생성을 최초 클릭 시점으로 지연.
   * 초기 임포트 `343.02 ms → 259.37~285.18 ms`, 초기 RSS `37.27 MB → 29.90~31.01 MB`.
2. **8비트 `P` 모드 PLTE / `tRNS` PNG 직렬 인코딩 (`E02` — `f2a5e5a`)**
   * `terrain.bmp` 오버레이 PNG를 24비트 RGB 확장 없이 8비트 팔레트 PNG로 인코딩하고, `rivers.bmp` 투명 오버레이 PNG를 32비트 RGBA 변환 대신 256바이트 `tRNS` 알파 팔레트 PNG로 인코딩(픽셀 100% 일치 검증).
   * `load_map_folder` `795.22 ms → 702.70 ms`, **피크 RAM `468.74 MB → 215.81~257.41 MB` (최대 `-54.0%`)**, IPC 페이로드 `10.65 MB → 9.19 MB`.
   * *반례 기록 (`E03` ROLLBACK)*: `compress_level=0` 무압축 PNG는 페이로드를 90MB로 10배 폭증시켜 `1,047.8 ms`로 악화됨.
3. **승점 수평 런 닫힌 해 앵커링 (`E13b` — `0da0d52`)**
   * 전체 프로빈스 바운딩 인덱스 대신 수평 런 압축(`~180k` 런) + 16MiB `bool` LUT + 런 구간 클램핑 닫힌 해로 최근접 육지 픽셀을 계산.
   * `load_victory_points` `212.20 ms → 82.45 ms` (**`2.57배` 가속**).

# 02. 해수면 경계 다듬기 및 보조 편집기 (`subsystems/02_coast_and_support_editors.md`)
*(함께 참조: [02_coast_and_support_editors.md](./02_coast_and_support_editors.md))*

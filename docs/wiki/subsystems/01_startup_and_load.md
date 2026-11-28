# 01. 앱 실행 및 프로젝트 로드 (`subsystems/01_startup_and_load.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* `main.py` 프로세스 기동 및 모듈 지연 임포트(Lazy Module Import — 앱 실행 시 불필요한 무거운 편집 모듈 임포트 유예)
* `core/map_loader.py` BMP 디코딩 및 오버레이 PNG 인코딩 최적화 (코어 데이터는 일괄 로드 원칙 유지!)
* `core/victory_points.py` 현재 모드 승점 해석 및 `ProvincePixelIndex` 재사용

## 주요 실험 후보
1. **E01**: `main.py` 최상단에서 앱 창이 뜨기 전에 로드할 필요가 없는 무거운 연산 모듈(`split`, `compact`, `id_search`, `normal_map`, `validators`, `external_files`, `province_mover`, `adjacencies` 등)을 메서드 호출 시점 로컬 임포트로 전환하여 초기 기동 시간(`startup_import_ms`) 및 초기 메모리 감축 검증.
2. **E02**: `load_rivers_bundle`에서 24비트 RGB + 32비트 RGBA 변환(`77 MiB` 임시 할당) 대신 8비트 팔레트 + PNG `transparency`(tRNS 256바이트) 직접 인코딩으로 속도·메모리·Base64 페이로드 동시 절감 검증.
3. **E03**: `load_terrain_bundle`에서 `P` 모드 `terrain.bmp`를 24비트 RGB로 확장하지 않고 팔레트 유지 8비트 PNG로 인코딩했을 때 브라우저 디코딩 픽셀이 100% 동일한지 검증 후 속도·페이로드 절감 측정.

# 04. 페이지 전환·레이어 토글·프론트엔드 RAM/VRAM (`subsystems/04_frontend_modes_layers_vram.md`)

[← INDEX로 돌아가기](../INDEX.md)

## 범위
* [web/app.js](../../web/app.js) — 탭/모드 전환(`setMode`), 스테이트/전략구역 렌더링(`buildAreaImageData`), 온디맨드 캔버스·버퍼 수명주기
* [web/country-overlay-data.js](../../web/country-overlay-data.js), [web/impassable-overlay.js](../../web/impassable-overlay.js), [web/province-id-colors.js](../../web/province-id-colors.js) — 워커 오버레이 엔진

## 적용 완료된 최적화 (`E14`, `E15`, `E16`, `E17`)
1. **픽셀-프로빈스 캐시 및 32비트 리컬러 (`E14` — `6e1374a`)**
   * `ensurePixelProvinceIdBuffer`가 평탄 오픈 어드레싱 `TypedArray` 해시 테이블과 수평 런 1레지스터 캐시로 `Uint16Array` 픽셀-프로빈스 버퍼를 생성하고, `setPixelRaw` 시 변경 픽셀만 $O(1)$ 증분 갱신.
   * `buildAreaImageData`가 `color32ByPid` + `Uint32Array` 단일 워드 쓰기 및 기존 `ImageData` 버퍼 재사용으로 렌더링.
   * 스테이트 선택 리컬러 `198.80 ms → 23.99 ms` (**`8.29배`**), 스테이트 모드 콜드 진입 `199.24 ms → 75.72 ms` (**`2.63배`**), 보호 오버레이 `42.35 ms → 32.34 ms`.
2. **레이어 워커 3종 고속화 및 경계 추출 루프 필링 (`E15` — `dfa3ef3`, `E17` — `b379cb1`)**
   * JS `Map`/`Set` 조회 천만 회를 평탄 `TypedArray` 해시 테이블과 `2 MiB` 비트셋, 수평 런 레지스터 캐시, `Uint32Array` 쓰기로 교체하고 국가 경계 추출 시 상하좌우 경계를 루프 밖으로 분리(`prevBelow` 재사용).
   * `province_id_overlay` `211.43 ms → 54.01 ms` (**`3.91배`**), `country_overlay_borders` `229.81 ms → 84.16 ms` (**`2.73배`**), `impassable_overlay` `65.75 ms → 31.30 ms` (**`2.10배`**), `country_overlay_both` `305.02 ms → 154.11 ms` (**`1.98배`**).
3. **유휴 VRAM·RAM 대폭 절감 (`E16` — `702c292`)**
   * 비활성/체크 해제 상태의 보조 2D 캔버스 9장을 `1×1`로 유지하고 활성화 시점에만 확장하여 초기 2D 캔버스 VRAM을 **`440.0 MB → 44.0 MB` (`-90.0%`, 보호 활성 시 `88.0 MB`로 `-80.0%`)** 절감, WebGL 스테이트 경계 텍스처 지연 생성으로 추가 **`-59 MB` GPU VRAM** 절감.
   * `heightmapImageData`, `riversFullImageData`, `supplySelectionImageData` 지연 생성·이탈 시 즉시 해제 및 `stateBorderImageData` 누수 수정으로 초기 JS RGBA RAM을 **`264.0 MB → 132.0 MB` (`-50.0%`)** 절감.

# 최적화 변경 이력 (CHANGELOG)

이 문서는 `perf/experimental-optimization` 브랜치에서 **실측 벤치마크 및 전체 회귀 테스트 통과가 입증되어 커밋된 변경 사항**만 시간순으로 기록합니다. 기각·롤백된 시도는 [EXPERIMENTS.md](./EXPERIMENTS.md)를 참조하세요.

---

## Baseline (`aa8ebf6` — 브랜치 분기 시점)
* 초기 병렬 BMP 로더, 단일 패스 스테이트 파서, 모드 승점 자동 연동, 경계 보기 팔레트 반영 상태.
* 전 구간 정밀 벤치마크 하네스(`tests/perf_backend_suite.py`, `tests/perf_frontend_suite.cjs`) 구축.

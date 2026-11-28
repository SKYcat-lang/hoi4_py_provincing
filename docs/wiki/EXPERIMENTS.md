# 실험 노트북 (EXPERIMENTS — KEEP & ROLLBACK 기록)

모든 최적화 가설은 **측정 → 구현 → 회귀 테스트 → 재측정 → 판정(KEEP 커밋 또는 ROLLBACK 복원)** 절차를 거치며, 실패하거나 효과가 미미했던 실험도 이곳에 남겨 동일한 막다른 길을 반복 탐색하지 않도록 합니다.

| ID | 대상 서브시스템 | 가설 요약 | 전(Before) | 후(After) | 판정 | 비고 / 커밋 |
| --- | --- | --- | --- | --- | --- | --- |
| E00 | 전체 | 베이스라인 프로파일링 하네스 구축 | - | Baseline 확보 | 인프라 | `perf_backend_suite.py`, `perf_frontend_suite.cjs` |

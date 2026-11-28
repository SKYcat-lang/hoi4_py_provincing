"""provinces.bmp 픽셀 분석.

저장 시점에 한 번 호출되어:
1. 이미지 전체에서 각 RGB의 픽셀 좌표를 모은다.
2. 각 RGB의 인접 RGB 집합을 계산한다 (대륙 자동 추론용).
3. 각 RGB의 terrain.bmp 픽셀 분포를 모은다 (지형 자동 추론용).
4. 새로 그려진 RGB와 사라진 RGB(있으면)를 식별한다.
"""
from __future__ import annotations

from collections import Counter, defaultdict
from typing import Optional

import numpy as np

from .definitions import Province, TerrainCategory


def rgb_to_int(arr_or_rgb) -> np.ndarray | int:
    """RGB(..., 3) ndarray 또는 (r,g,b) 튜플을 단일 int32 버퍼로 인플레이스 패킹."""
    if isinstance(arr_or_rgb, tuple):
        r, g, b = arr_or_rgb
        return (int(r) << 16) | (int(g) << 8) | int(b)
    arr = arr_or_rgb
    out = np.empty(arr.shape[:-1], dtype=np.int32)
    out[:] = arr[..., 0]
    out <<= 8
    out |= arr[..., 1]
    out <<= 8
    out |= arr[..., 2]
    return out


def int_to_rgb(n: int) -> tuple[int, int, int]:
    return ((n >> 16) & 0xFF, (n >> 8) & 0xFF, n & 0xFF)


def find_used_colors(
    provinces_arr: np.ndarray,
    *,
    packed: Optional[np.ndarray] = None,
) -> set[tuple[int, int, int]]:
    """이미지에서 실제로 사용 중인 RGB 집합 (24비트 불리언 테이블로 O(N) 탐색)."""
    if packed is None:
        packed = rgb_to_int(provinces_arr)  # (H, W) int32
    present = np.zeros(1 << 24, dtype=np.bool_)
    present[packed.ravel()] = True
    unique = np.flatnonzero(present)
    return {int_to_rgb(int(n)) for n in unique.tolist()}


def count_live_provinces(provinces_arr: np.ndarray) -> int:
    """(0,0,0)을 제외한 현재 BMP 내 고유 프로빈스 RGB 개수."""
    packed = rgb_to_int(provinces_arr)
    present = np.zeros(1 << 24, dtype=np.bool_)
    present[packed.ravel()] = True
    present[0] = False
    return int(np.count_nonzero(present))


def find_adjacent_colors(
    provinces_arr: np.ndarray,
    target_rgbs: set[tuple[int, int, int]],
    *,
    packed: Optional[np.ndarray] = None,
) -> dict[tuple[int, int, int], set[tuple[int, int, int]]]:
    """target_rgbs 각각에 대해 4-방향 인접한 다른 RGB들을 반환.

    24비트 불리언 룩업 테이블과 희소 타겟 픽셀 직접 탐색으로 O(N) 스캔을 최소화한다.
    """
    target_packed = {(int(r) << 16) | (int(g) << 8) | int(b) for r, g, b in target_rgbs}
    if not target_packed:
        return {}
    if packed is None:
        packed = rgb_to_int(provinces_arr)  # (H, W) int32
    target_values = np.fromiter(target_packed, dtype=np.int32, count=len(target_packed))
    lut = np.zeros(1 << 24, dtype=np.bool_)
    lut[target_values] = True

    adjacency: dict[int, set[int]] = defaultdict(set)
    flat = packed.ravel()
    hit_indices = np.flatnonzero(lut[flat])
    if hit_indices.size == 0:
        return {}

    h, w = packed.shape
    if hit_indices.size < (flat.size >> 2):
        ys, xs = np.divmod(hit_indices, w)
        self_vals = flat[hit_indices]

        def _collect(cond: np.ndarray, offset: int) -> None:
            if not cond.any():
                return
            idx = hit_indices[cond]
            sv = self_vals[cond]
            nb = flat[idx + offset]
            diff = sv != nb
            if diff.any():
                for a_val, b_val in zip(sv[diff].tolist(), nb[diff].tolist()):
                    adjacency[a_val].add(b_val)

        if w > 1:
            _collect(xs > 0, -1)
            _collect(xs < w - 1, 1)
        if h > 1:
            _collect(ys > 0, -w)
            _collect(ys < h - 1, w)
    else:
        if w > 1:
            left = packed[:, :-1]
            right = packed[:, 1:]
            diff_mask = left != right
            if diff_mask.any():
                a = left[diff_mask]
                b = right[diff_mask]
                relevant = lut[a] | lut[b]
                for av, bv in zip(a[relevant].tolist(), b[relevant].tolist()):
                    if av in target_packed:
                        adjacency[av].add(bv)
                    if bv in target_packed:
                        adjacency[bv].add(av)

        if h > 1:
            top = packed[:-1, :]
            bottom = packed[1:, :]
            diff_mask = top != bottom
            if diff_mask.any():
                a = top[diff_mask]
                b = bottom[diff_mask]
                relevant = lut[a] | lut[b]
                for av, bv in zip(a[relevant].tolist(), b[relevant].tolist()):
                    if av in target_packed:
                        adjacency[av].add(bv)
                    if bv in target_packed:
                        adjacency[bv].add(av)

    return {
        int_to_rgb(k): {int_to_rgb(v) for v in vs}
        for k, vs in adjacency.items()
    }


def find_dominant_terrains_batch(
    provinces_arr: np.ndarray,
    terrain_arr: Optional[np.ndarray],
    target_rgbs: list[tuple[int, int, int]],
    terrain_categories: list[TerrainCategory],
    *,
    packed: Optional[np.ndarray] = None,
) -> dict[tuple[int, int, int], str]:
    """여러 신규 RGB의 최빈 지형을 단 한 번의 패스로 일괄 추론 (O(K*N) -> O(N))."""
    if not target_rgbs:
        return {}
    if terrain_arr is None:
        return {rgb: "plains" for rgb in target_rgbs}
    if terrain_arr.ndim != 2:
        return {
            rgb: find_dominant_terrain(provinces_arr, terrain_arr, rgb, terrain_categories)
            for rgb in target_rgbs
        }

    if packed is None:
        packed = rgb_to_int(provinces_arr)

    lut = np.full(1 << 24, -1, dtype=np.int32)
    packed_targets = np.fromiter(
        ((int(r) << 16) | (int(g) << 8) | int(b) for r, g, b in target_rgbs),
        dtype=np.int32,
        count=len(target_rgbs),
    )
    lut[packed_targets] = np.arange(len(target_rgbs), dtype=np.int32)

    flat_groups = lut[packed.ravel()]
    hit_indices = np.flatnonzero(flat_groups >= 0)
    result: dict[tuple[int, int, int], str] = {rgb: "plains" for rgb in target_rgbs}
    if hit_indices.size == 0:
        return result

    hit_groups = flat_groups[hit_indices]
    hit_terrains = terrain_arr.ravel()[hit_indices].astype(np.int32)
    combined = (hit_groups << 8) | hit_terrains
    uniq_comb, counts = np.unique(combined, return_counts=True)

    best_count_by_group: dict[int, tuple[int, int]] = {}
    for comb_val, cnt in zip(uniq_comb.tolist(), counts.tolist()):
        grp = comb_val >> 8
        t_idx = comb_val & 0xFF
        prev = best_count_by_group.get(grp)
        if prev is None or cnt > prev[0]:
            best_count_by_group[grp] = (cnt, t_idx)

    for grp, (_cnt, idx) in best_count_by_group.items():
        if 0 <= idx < len(terrain_categories):
            cat = terrain_categories[idx]
            if not cat.is_water:
                result[target_rgbs[grp]] = cat.name
    return result


def find_dominant_terrain(
    provinces_arr: np.ndarray,
    terrain_arr: Optional[np.ndarray],
    target_rgb: tuple[int, int, int],
    terrain_categories: list[TerrainCategory],
) -> str:
    """target_rgb가 차지하는 픽셀들의 terrain.bmp 최빈 지형 이름.

    terrain_arr가 8bit indexed (H,W)인 경우에만 의미 있음.
    RGB 모드인 경우 색상-카테고리 매칭을 시도한다.
    """
    if terrain_arr is None:
        return "plains"

    r, g, b = target_rgb
    mask = (
        (provinces_arr[..., 0] == r)
        & (provinces_arr[..., 1] == g)
        & (provinces_arr[..., 2] == b)
    )
    if not mask.any():
        return "plains"

    if terrain_arr.ndim == 2:
        # 8bit palette index
        values = terrain_arr[mask]
        if values.size == 0:
            return "plains"
        idx, _ = Counter(values.tolist()).most_common(1)[0]
        # palette index → 카테고리 이름 매핑은 어렵다.
        # HOI4 바닐라에서 인덱스 순서가 00_terrain.txt 카테고리 순서와 일치하는 편이라
        # 안전하게 해당 인덱스를 카테고리 이름으로 매핑한다(없으면 plains).
        if 0 <= idx < len(terrain_categories):
            cat = terrain_categories[idx]
            if not cat.is_water:
                return cat.name
        return "plains"
    else:
        # RGB. 각 픽셀 RGB를 카테고리 색상과 매칭.
        pixels = terrain_arr[mask]  # (N, 3)
        # 가장 많은 RGB 찾기
        packed = rgb_to_int(pixels)
        most_common, _ = Counter(packed.tolist()).most_common(1)[0]
        most_rgb = int_to_rgb(int(most_common))
        # 가장 가까운 카테고리 찾기
        best = None
        best_dist = 1e18
        for cat in terrain_categories:
            if cat.color is None or cat.is_water:
                continue
            cr, cg, cb = cat.color
            d = (cr - most_rgb[0]) ** 2 + (cg - most_rgb[1]) ** 2 + (cb - most_rgb[2]) ** 2
            if d < best_dist:
                best_dist = d
                best = cat
        return best.name if best else "plains"


def infer_continent_from_neighbors(
    rgb: tuple[int, int, int],
    adjacency: dict[tuple[int, int, int], set[tuple[int, int, int]]],
    province_by_rgb: dict[tuple[int, int, int], Province],
) -> int:
    """인접 프로빈스들의 대륙 중 가장 흔한 값 (0 제외).

    바다/호수만 인접한 경우 0 반환.
    """
    neighbors = adjacency.get(rgb, set())
    counts: Counter[int] = Counter()
    for nrgb in neighbors:
        prov = province_by_rgb.get(nrgb)
        if prov is None or prov.continent == 0:
            continue
        if prov.type != "land":
            continue
        counts[prov.continent] += 1
    if not counts:
        return 0
    return counts.most_common(1)[0][0]


def has_sea_neighbor(
    rgb: tuple[int, int, int],
    adjacency: dict[tuple[int, int, int], set[tuple[int, int, int]]],
    province_by_rgb: dict[tuple[int, int, int], Province],
) -> bool:
    """sea 타입 프로빈스가 인접해 있으면 True (해안선 자동 판단)."""
    for nrgb in adjacency.get(rgb, set()):
        prov = province_by_rgb.get(nrgb)
        if prov and prov.type == "sea":
            return True
    return False

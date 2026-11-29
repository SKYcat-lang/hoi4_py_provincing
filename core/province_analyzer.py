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


_DEFAULT_WATER_TERRAINS = frozenset({
    "ocean",
    "lakes",
    "water_fjords",
    "water_shallow_sea",
    "water_deep_ocean",
})


def _build_palette_to_land_terrain_lut(
    terrain_categories: list[TerrainCategory],
    terrain_index_names: Optional[dict[int, str]] = None,
) -> tuple[np.ndarray, list[str]]:
    """256개 terrain.bmp 팔레트 인덱스를 유효한 육지 지형 카테고리 ID로 매핑하는 LUT를 생성.

    반환: (cat_id_by_palette_index[256], cat_names_by_id)
      - cat_id 0은 '육지 지형 아님(unknown/물/미정의)'을 의미한다.
      - cat_id 1..M은 cat_names_by_id[cat_id] 육지 지형 이름에 대응한다.
    """
    water_names = set(_DEFAULT_WATER_TERRAINS)
    for cat in terrain_categories:
        if cat.is_water or cat.naval_terrain:
            water_names.add(cat.name)

    cat_names: list[str] = [""]  # index 0 reserved for ignored/water/unknown
    name_to_id: dict[str, int] = {}
    lut = np.zeros(256, dtype=np.int32)

    def _register_land(name: str) -> int:
        cid = name_to_id.get(name)
        if cid is None:
            cid = len(cat_names)
            cat_names.append(name)
            name_to_id[name] = cid
        return cid

    if terrain_index_names:
        for idx, raw_name in terrain_index_names.items():
            if not (0 <= int(idx) <= 255) or not raw_name:
                continue
            for part in str(raw_name).split("/"):
                cand = part.strip()
                if not cand or cand == "unknown" or cand in water_names:
                    continue
                lut[int(idx)] = _register_land(cand)
                break
    else:
        for idx, cat in enumerate(terrain_categories[:256]):
            if cat.is_water or cat.naval_terrain or cat.name == "unknown" or cat.name in water_names:
                continue
            lut[idx] = _register_land(cat.name)

    return lut, cat_names


def find_dominant_terrains_batch(
    provinces_arr: np.ndarray,
    terrain_arr: Optional[np.ndarray],
    target_rgbs: list[tuple[int, int, int]],
    terrain_categories: list[TerrainCategory],
    *,
    terrain_index_names: Optional[dict[int, str]] = None,
    packed: Optional[np.ndarray] = None,
) -> dict[tuple[int, int, int], str]:
    """여러 신규 RGB의 최빈 육지 지형을 단 한 번의 패스로 일괄 추론 (O(K*N) -> O(N))."""
    if not target_rgbs:
        return {}
    if terrain_arr is None:
        return {rgb: "plains" for rgb in target_rgbs}
    if terrain_arr.ndim != 2:
        return {
            rgb: find_dominant_terrain(
                provinces_arr,
                terrain_arr,
                rgb,
                terrain_categories,
                terrain_index_names=terrain_index_names,
            )
            for rgb in target_rgbs
        }

    if packed is None:
        packed = rgb_to_int(provinces_arr)

    palette_cat_lut, cat_names = _build_palette_to_land_terrain_lut(
        terrain_categories, terrain_index_names
    )
    if len(cat_names) <= 1:
        return {rgb: "plains" for rgb in target_rgbs}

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
    hit_cat_ids = palette_cat_lut[terrain_arr.ravel()[hit_indices]]
    valid_land = hit_cat_ids > 0
    if not np.any(valid_land):
        return result

    hit_groups = hit_groups[valid_land]
    hit_cat_ids = hit_cat_ids[valid_land]
    combined = (hit_groups << 8) | hit_cat_ids
    uniq_comb, counts = np.unique(combined, return_counts=True)

    best_count_by_group: dict[int, tuple[int, int]] = {}
    for comb_val, cnt in zip(uniq_comb.tolist(), counts.tolist()):
        grp = comb_val >> 8
        cid = comb_val & 0xFF
        prev = best_count_by_group.get(grp)
        if prev is None or cnt > prev[0]:
            best_count_by_group[grp] = (cnt, cid)

    for grp, (_cnt, cid) in best_count_by_group.items():
        if 0 < cid < len(cat_names):
            result[target_rgbs[grp]] = cat_names[cid]
    return result


def find_dominant_terrain(
    provinces_arr: np.ndarray,
    terrain_arr: Optional[np.ndarray],
    target_rgb: tuple[int, int, int],
    terrain_categories: list[TerrainCategory],
    *,
    terrain_index_names: Optional[dict[int, str]] = None,
) -> str:
    """target_rgb가 차지하는 픽셀들의 terrain.bmp 최빈 육지 지형 이름."""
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
        values = terrain_arr[mask]
        if values.size == 0:
            return "plains"
        palette_cat_lut, cat_names = _build_palette_to_land_terrain_lut(
            terrain_categories, terrain_index_names
        )
        if len(cat_names) <= 1:
            return "plains"
        cat_ids = palette_cat_lut[values]
        cat_ids = cat_ids[cat_ids > 0]
        if cat_ids.size == 0:
            return "plains"
        counts = np.bincount(cat_ids, minlength=len(cat_names))
        best_cid = int(np.argmax(counts[1:]) + 1)
        return cat_names[best_cid] if counts[best_cid] > 0 else "plains"
    else:
        # RGB. 각 픽셀 RGB를 카테고리 색상과 매칭 (unknown 및 수역 제외).
        pixels = terrain_arr[mask]  # (N, 3)
        packed = rgb_to_int(pixels)
        most_common, _ = Counter(packed.tolist()).most_common(1)[0]
        most_rgb = int_to_rgb(int(most_common))
        best = None
        best_dist = 1e18
        for cat in terrain_categories:
            if cat.color is None or cat.is_water or cat.naval_terrain or cat.name == "unknown":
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

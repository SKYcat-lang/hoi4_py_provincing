"""Domain logic for the optional height, river, and supply map editors."""
from __future__ import annotations

from collections import deque
from typing import Iterable

import numpy as np

from .definitions import Province
from .province_analyzer import find_adjacent_colors, find_used_colors


def apply_terrain_stroke(
    terrain: np.ndarray, pixels: Iterable[Iterable[int]], terrain_index: int
) -> int:
    height, width = terrain.shape
    index = int(terrain_index)
    if not 0 <= index <= 255:
        raise ValueError("지형 팔레트 인덱스가 범위를 벗어났습니다.")
    if isinstance(pixels, list) and len(pixels) >= 32:
        try:
            pts = np.asarray(pixels, dtype=np.int64)
            if pts.ndim == 2 and pts.shape[1] >= 2:
                xs = pts[:, 0]
                ys = pts[:, 1]
                valid = (xs >= 0) & (xs < width) & (ys >= 0) & (ys < height)
                if not valid.any():
                    return 0
                xs = xs[valid]
                ys = ys[valid]
                # Preserve exact sequential application count for duplicate coordinates
                _, first_pos = np.unique(ys * width + xs, return_index=True)
                ux = xs[first_pos]
                uy = ys[first_pos]
                applied = int(np.count_nonzero(terrain[uy, ux] != index))
                terrain[uy, ux] = index
                return applied
        except (TypeError, ValueError):
            pass
    applied = 0
    for pixel in pixels:
        values = list(pixel)
        if len(values) < 2:
            continue
        x, y = int(values[0]), int(values[1])
        if not (0 <= x < width and 0 <= y < height):
            continue
        if int(terrain[y, x]) != index:
            terrain[y, x] = index
            applied += 1
    return applied


def apply_terrain_changes(
    terrain: np.ndarray, changes: Iterable[Iterable[int]]
) -> int:
    height, width = terrain.shape
    if isinstance(changes, list) and len(changes) >= 32:
        try:
            arr = np.asarray(changes, dtype=np.int64)
            if arr.ndim == 2 and arr.shape[1] >= 3:
                xs = arr[:, 0]
                ys = arr[:, 1]
                vals = arr[:, 2]
                valid = (
                    (xs >= 0) & (xs < width)
                    & (ys >= 0) & (ys < height)
                    & (vals >= 0) & (vals <= 255)
                )
                if not valid.any():
                    return 0
                xs = xs[valid]
                ys = ys[valid]
                vals = vals[valid].astype(np.uint8)
                flat = ys * width + xs
                if np.unique(flat).size == flat.size:
                    applied = int(np.count_nonzero(terrain[ys, xs] != vals))
                    terrain[ys, xs] = vals
                    return applied
        except (TypeError, ValueError):
            pass
    applied = 0
    for change in changes:
        values = list(change)
        if len(values) < 3:
            continue
        x, y, index = int(values[0]), int(values[1]), int(values[2])
        if not (0 <= x < width and 0 <= y < height and 0 <= index <= 255):
            continue
        if int(terrain[y, x]) != index:
            terrain[y, x] = index
            applied += 1
    return applied


def move_scalar_selection(
    layer: np.ndarray,
    pixel_indices: Iterable[int],
    dx: int,
    dy: int,
    empty_value: int | np.ndarray = 0,
    empty_lookup=None,
) -> dict:
    """Move selected pixels in a 2-D 8-bit layer and clear their source."""
    if layer.ndim != 2:
        raise ValueError("이동 대상은 2차원 8비트 맵이어야 합니다.")
    height, width = layer.shape
    total = width * height
    offset_x = int(dx)
    offset_y = int(dy)
    if empty_lookup is not None:
        empty_values = None
        empty = 0
    elif isinstance(empty_value, np.ndarray):
        if empty_value.shape != layer.shape:
            raise ValueError("빈 배경값 배열과 이동 대상의 크기가 다릅니다.")
        empty_values = empty_value.reshape(-1)
        empty = 0
    else:
        empty = max(0, min(255, int(empty_value)))
        empty_values = None

    raw_indices = np.asarray(list(pixel_indices), dtype=np.int64)
    if raw_indices.size == 0:
        return {"changedPixels": [], "selectedPixels": []}
    selected_arr = np.unique(raw_indices)
    if int(selected_arr[0]) < 0 or int(selected_arr[-1]) >= total:
        raise ValueError("올가미 선택 픽셀이 맵 범위를 벗어났습니다.")

    ys, xs = np.divmod(selected_arr, width)
    dst_xs = xs + offset_x
    dst_ys = ys + offset_y
    if (
        int(dst_xs.min()) < 0
        or int(dst_ys.min()) < 0
        or int(dst_xs.max()) >= width
        or int(dst_ys.max()) >= height
    ):
        raise ValueError("올가미 이동 결과가 맵 범위를 벗어납니다.")

    flat = layer.reshape(-1)
    source_vals = flat[selected_arr].copy()
    dest_arr = dst_ys * width + dst_xs

    if empty_lookup is not None:
        clear_vals = np.asarray(empty_lookup(selected_arr), dtype=np.uint8)
    elif empty_values is not None:
        clear_vals = empty_values[selected_arr].astype(np.uint8, copy=True)
    else:
        clear_vals = empty

    affected = np.unique(np.concatenate((selected_arr, dest_arr)))
    old_affected = flat[affected].copy()

    flat[selected_arr] = clear_vals
    flat[dest_arr] = source_vals

    new_affected = flat[affected]
    diff = old_affected != new_affected
    changed: list[list[int]] = []
    if np.any(diff):
        c_idx = affected[diff]
        c_old = old_affected[diff].tolist()
        c_new = new_affected[diff].tolist()
        c_ys, c_xs = np.divmod(c_idx, width)
        xs_l = c_xs.tolist()
        ys_l = c_ys.tolist()
        changed = [
            [xs_l[i], ys_l[i], int(c_old[i]), int(c_new[i])]
            for i in range(len(xs_l))
        ]
    return {
        "changedPixels": changed,
        "selectedPixels": dest_arr.tolist(),
    }


def province_color_at(provinces: np.ndarray, x: int, y: int) -> tuple[int, int, int]:
    """Return the live province colour at a map coordinate."""
    height, width = provinces.shape[:2]
    x, y = int(x), int(y)
    if not (0 <= x < width and 0 <= y < height):
        raise ValueError("범위를 벗어난 좌표입니다.")
    return tuple(int(channel) for channel in provinces[y, x, :3])


def province_mask_at(provinces: np.ndarray, x: int, y: int) -> np.ndarray:
    """Return the provinces.bmp colour mask selected by ``x``/``y``."""
    r, g, b = province_color_at(provinces, x, y)
    mask = provinces[..., 0] == r
    mask &= provinces[..., 1] == g
    mask &= provinces[..., 2] == b
    return mask


def _scanline_connected_spans(
    height: int,
    width: int,
    x0: int,
    y0: int,
    build_row_mask,
) -> list[tuple[int, int, int]]:
    """Return 4-way connected horizontal spans ``(y, lx, rx)`` containing ``(x0, y0)``."""
    x0, y0 = int(x0), int(y0)
    if not (0 <= x0 < width and 0 <= y0 < height):
        return []
    row_masks: dict[int, np.ndarray] = {}

    def get_row(ry: int) -> np.ndarray:
        mask = row_masks.get(ry)
        if mask is None:
            mask = build_row_mask(ry)
            row_masks[ry] = mask
        return mask

    first_row = get_row(y0)
    if not first_row[x0]:
        return []

    spans: list[tuple[int, int, int]] = []
    stack: list[tuple[int, int]] = [(x0, y0)]
    while stack:
        sx, cy = stack.pop()
        row = get_row(cy)
        if not row[sx]:
            continue
        left_zeros = np.flatnonzero(~row[:sx])
        lx = int(left_zeros[-1]) + 1 if left_zeros.size else 0
        right_zeros = np.flatnonzero(~row[sx + 1:])
        rx = sx + int(right_zeros[0]) if right_zeros.size else width - 1
        row[lx:rx + 1] = False
        spans.append((cy, lx, rx))

        for ny in (cy - 1, cy + 1):
            if 0 <= ny < height:
                nrow = get_row(ny)
                sub = nrow[lx:rx + 1]
                if sub.any():
                    starts = np.empty(sub.size, dtype=bool)
                    starts[0] = sub[0]
                    if sub.size > 1:
                        starts[1:] = sub[1:] & ~sub[:-1]
                    for offset in np.flatnonzero(starts).tolist():
                        stack.append((lx + offset, ny))
    return spans


def protected_province_colors(
    province_definitions: Iterable[Province],
    respect_lakes: bool = False,
    respect_sea: bool = False,
) -> set[tuple[int, int, int]]:
    """Build the protection colour set shared by province and height editing."""
    protected_types: set[str] = set()
    if respect_lakes:
        protected_types.add("lake")
    if respect_sea:
        protected_types.add("sea")
    return {
        province.rgb
        for province in province_definitions
        if province.type in protected_types
    }


def fill_scalar_layer_in_province(
    provinces: np.ndarray,
    layer: np.ndarray,
    x: int,
    y: int,
    new_value: int,
    *,
    allowed_values: set[int] | None = None,
) -> list[list[int]]:
    """Flood-fill equal scalar values, clipped by the clicked province.

    Returned triples are ``[x, y, old_value]`` for exact undo/redo.
    """
    if layer.ndim != 2 or layer.shape != provinces.shape[:2]:
        raise ValueError("편집 레이어와 provinces.bmp의 크기가 일치하지 않습니다.")
    value = int(new_value)
    if allowed_values is not None and value not in allowed_values:
        raise ValueError("허용되지 않은 팔레트 인덱스입니다.")
    if not 0 <= value <= 255:
        raise ValueError("값은 0~255 범위여야 합니다.")

    tr, tg, tb = province_color_at(provinces, x, y)
    target = int(layer[int(y), int(x)])
    if target == value:
        return []

    height, width = layer.shape

    def _row_mask(ry: int) -> np.ndarray:
        p_row = provinces[ry]
        m = layer[ry] == target
        m &= p_row[:, 0] == tr
        m &= p_row[:, 1] == tg
        m &= p_row[:, 2] == tb
        return m

    spans = _scanline_connected_spans(height, width, x, y, _row_mask)
    changed: list[list[int]] = []
    for cy, lx, rx in spans:
        layer[cy, lx:rx + 1] = value
        changed.extend([px, cy, target] for px in range(lx, rx + 1))
    return changed


def flood_fill_rgb_connected(
    provinces: np.ndarray, x: int, y: int, new_color: Iterable[int]
) -> tuple[tuple[int, int, int], list[list[int]]]:
    """Flood-fill only the clicked 4-way connected RGB component."""
    target = province_color_at(provinces, x, y)
    values = tuple(int(channel) for channel in new_color)
    if len(values) != 3 or any(not 0 <= channel <= 255 for channel in values):
        raise ValueError("RGB 색상은 0~255 범위의 세 값이어야 합니다.")
    if target == values:
        return target, []

    tr, tg, tb = target
    height, width = provinces.shape[:2]

    def _row_mask(ry: int) -> np.ndarray:
        p_row = provinces[ry]
        m = p_row[:, 0] == tr
        m &= p_row[:, 1] == tg
        m &= p_row[:, 2] == tb
        return m

    spans = _scanline_connected_spans(height, width, x, y, _row_mask)
    changed: list[list[int]] = []
    for cy, lx, rx in spans:
        provinces[cy, lx:rx + 1, :3] = values
        changed.extend([px, cy, tr, tg, tb] for px in range(lx, rx + 1))
    return target, changed


def flood_fill_terrain(
    provinces: np.ndarray,
    terrain: np.ndarray,
    x: int,
    y: int,
    terrain_index: int,
) -> list[list[int]]:
    """Fill terrain.bmp up to the clicked provinces.bmp boundary."""
    return fill_scalar_layer_in_province(
        provinces, terrain, x, y, terrain_index
    )


def apply_heightmap_changes(
    heightmap: np.ndarray,
    changes: Iterable[Iterable[int]],
    provinces: np.ndarray | None = None,
    protected_colors: set[tuple[int, int, int]] | None = None,
) -> int:
    """Apply exact height values and optionally protect water provinces."""
    height, width = heightmap.shape
    use_protection = bool(protected_colors) and provinces is not None
    if use_protection and provinces.shape[:2] != heightmap.shape:
        raise ValueError("heightmap.bmp와 provinces.bmp의 크기가 일치하지 않습니다.")
    if isinstance(changes, list) and len(changes) >= 32:
        try:
            arr = np.asarray(changes, dtype=np.int64)
            if arr.ndim == 2 and arr.shape[1] >= 3:
                xs = arr[:, 0]
                ys = arr[:, 1]
                vals = np.clip(arr[:, 2], 0, 255).astype(np.uint8)
                valid = (xs >= 0) & (xs < width) & (ys >= 0) & (ys < height)
                if not valid.any():
                    return 0
                xs = xs[valid]
                ys = ys[valid]
                vals = vals[valid]
                if use_protection and protected_colors and provinces is not None:
                    px_rgb = provinces[ys, xs, :3]
                    px_packed = (
                        (px_rgb[:, 0].astype(np.int32) << 16)
                        | (px_rgb[:, 1].astype(np.int32) << 8)
                        | px_rgb[:, 2].astype(np.int32)
                    )
                    prot_packed = np.fromiter(
                        ((r << 16) | (g << 8) | b for r, g, b in protected_colors),
                        dtype=np.int32,
                        count=len(protected_colors),
                    )
                    keep = ~np.isin(px_packed, prot_packed)
                    xs = xs[keep]
                    ys = ys[keep]
                    vals = vals[keep]
                if xs.size == 0:
                    return 0
                flat = ys * width + xs
                if np.unique(flat).size == flat.size:
                    applied = int(np.count_nonzero(heightmap[ys, xs] != vals))
                    heightmap[ys, xs] = vals
                    return applied
        except (TypeError, ValueError):
            pass
    applied = 0
    for change in changes:
        values = list(change)
        if len(values) < 3:
            continue
        x, y, value = int(values[0]), int(values[1]), int(values[2])
        if not (0 <= x < width and 0 <= y < height):
            continue
        if use_protection:
            colour = tuple(int(channel) for channel in provinces[y, x, :3])
            if colour in protected_colors:
                continue
        value = max(0, min(255, value))
        if int(heightmap[y, x]) == value:
            continue
        heightmap[y, x] = value
        applied += 1
    return applied


def smooth_heightmap_coast(
    provinces: np.ndarray,
    heightmap: np.ndarray,
    province_definitions: Iterable[Province],
    x: int,
    y: int,
    width: int = 2,
    strength: float = 0.5,
) -> dict:
    """Build a soft land-side height ramp along one sea or lake province.

    Only land provinces that touch the clicked water province orthogonally are
    eligible.  Water pixels and land provinces behind the first row of
    coastal provinces are therefore never modified.  ``changedPixels`` uses
    ``[x, y, old_value, new_value]`` records so the caller can render and
    register one exact undo step.
    """
    if heightmap.ndim != 2 or heightmap.shape != provinces.shape[:2]:
        raise ValueError("heightmap.bmp와 provinces.bmp의 크기가 일치하지 않습니다.")

    height, map_width = heightmap.shape
    x, y = int(x), int(y)
    if not (0 <= x < map_width and 0 <= y < height):
        raise ValueError("범위를 벗어난 좌표입니다.")
    ramp_width = max(1, min(128, int(width)))
    ramp_strength = max(0.01, min(1.0, float(strength)))

    province_definitions = tuple(province_definitions)
    wr, wg, wb = province_color_at(provinces, x, y)
    water_rgb = (wr, wg, wb)
    water_province = next(
        (p for p in province_definitions if p.r == wr and p.g == wg and p.b == wb),
        None,
    )
    if water_province is None:
        raise ValueError("definition.csv에 등록되지 않은 프로빈스입니다.")
    if water_province.type not in {"sea", "lake"}:
        raise ValueError("수변 다듬기 도구로 바다 또는 호수 프로빈스를 클릭하세요.")

    rgb = provinces[..., :3]
    water_full = rgb[..., 0] == wr
    water_full &= rgb[..., 1] == wg
    water_full &= rgb[..., 2] == wb

    wy_indices = np.flatnonzero(water_full.any(axis=1))
    wy0, wy1 = int(wy_indices[0]), int(wy_indices[-1])
    wx_indices = np.flatnonzero(water_full[wy0:wy1 + 1].any(axis=0))
    wx0, wx1 = int(wx_indices[0]), int(wx_indices[-1])

    pad = ramp_width + 1
    ry0 = max(0, wy0 - pad)
    ry1 = min(height, wy1 + 1 + pad)
    rx0 = max(0, wx0 - pad)
    rx1 = min(map_width, wx1 + 1 + pad)

    water_mask = water_full[ry0:ry1, rx0:rx1]
    roi_rgb = rgb[ry0:ry1, rx0:rx1]
    roi_hm = heightmap[ry0:ry1, rx0:rx1]
    roi_h, roi_w = water_mask.shape

    land_id_by_packed = {
        (p.r << 16) | (p.g << 8) | p.b: p.id
        for p in province_definitions
        if p.type == "land"
    }
    if not land_id_by_packed:
        med = int(np.median(roi_hm[water_mask]))
        return {
            "changedPixels": [],
            "seaProvinceId": water_province.id,
            "waterProvinceId": water_province.id,
            "waterType": water_province.type,
            "adjacentProvinceIds": [],
            "seaLevel": med,
            "waterLevel": med,
            "width": ramp_width,
        }

    # Pixels on the land side of the selected water/land boundary (inside ROI).
    touches_water = np.zeros((roi_h, roi_w), dtype=bool)
    touches_water[1:, :] |= water_mask[:-1, :]
    touches_water[:-1, :] |= water_mask[1:, :]
    touches_water[:, 1:] |= water_mask[:, :-1]
    touches_water[:, :-1] |= water_mask[:, 1:]

    roi_packed = np.empty((roi_h, roi_w), dtype=np.uint32)
    roi_packed[:] = roi_rgb[..., 0]
    roi_packed <<= 8
    roi_packed |= roi_rgb[..., 1]
    roi_packed <<= 8
    roi_packed |= roi_rgb[..., 2]

    roi_unique, roi_inv = np.unique(roi_packed, return_inverse=True)
    u_is_land = np.fromiter(
        (int(k) in land_id_by_packed for k in roi_unique.tolist()),
        dtype=bool,
        count=roi_unique.size,
    )
    is_land = u_is_land[roi_inv].reshape(roi_h, roi_w)
    boundary = touches_water & is_land
    adjacent_keys = np.unique(roi_packed[boundary])
    if not adjacent_keys.size:
        med = int(np.median(roi_hm[water_mask]))
        return {
            "changedPixels": [],
            "seaProvinceId": water_province.id,
            "waterProvinceId": water_province.id,
            "waterType": water_province.type,
            "adjacentProvinceIds": [],
            "seaLevel": med,
            "waterLevel": med,
            "width": ramp_width,
        }

    u_allowed = np.isin(roi_unique, adjacent_keys)
    allowed = u_allowed[roi_inv].reshape(roi_h, roi_w)
    adjacent_ids = sorted(land_id_by_packed[int(value)] for value in adjacent_keys.tolist())

    # Use the local coastal water height where possible.  It follows custom
    # maps whose sea level differs from vanilla's usual value of 95.
    touches_land = np.zeros((roi_h, roi_w), dtype=bool)
    touches_land[1:, :] |= is_land[:-1, :]
    touches_land[:-1, :] |= is_land[1:, :]
    touches_land[:, 1:] |= is_land[:, :-1]
    touches_land[:, :-1] |= is_land[:, 1:]
    water_edge = water_mask & touches_land
    water_samples = (
        roi_hm[water_edge] if np.any(water_edge) else roi_hm[water_mask]
    )
    water_level = int(np.median(water_samples))
    # The editor's shoreline target is 94. Strength behaves like brush
    # opacity, allowing repeated manual passes toward that target.
    shore_height = 94

    distance = np.full((roi_h, roi_w), -1, dtype=np.int16)
    frontier = boundary.copy()
    distance[frontier] = 0
    for step in range(1, ramp_width):
        expanded = np.zeros((roi_h, roi_w), dtype=bool)
        expanded[1:, :] |= frontier[:-1, :]
        expanded[:-1, :] |= frontier[1:, :]
        expanded[:, 1:] |= frontier[:, :-1]
        expanded[:, :-1] |= frontier[:, 1:]
        frontier = expanded & allowed & (distance < 0)
        if not np.any(frontier):
            break
        distance[frontier] = step

    steps_arr = np.arange(ramp_width, dtype=np.float64)
    progress_arr = steps_arr / ramp_width
    influences = (
        1.0 - progress_arr * progress_arr * (3.0 - 2.0 * progress_arr)
    ) * ramp_strength

    band_y, band_x = np.where(distance >= 0)
    changed: list[list[int]] = []
    if band_y.size:
        old_vals = roi_hm[band_y, band_x]
        old_f = old_vals.astype(np.float64)
        inf = influences[distance[band_y, band_x]]
        new_vals = np.clip(
            np.rint(old_f + (shore_height - old_f) * inf), 0, 255
        ).astype(np.uint8)
        diff = new_vals != old_vals
        if np.any(diff):
            by = band_y[diff]
            bx = band_x[diff]
            ov_list = old_vals[diff].tolist()
            nv_list = new_vals[diff].tolist()
            roi_hm[by, bx] = new_vals[diff]
            gx_list = (bx + rx0).tolist()
            gy_list = (by + ry0).tolist()
            changed = [
                [gx_list[i], gy_list[i], ov_list[i], nv_list[i]]
                for i in range(len(gx_list))
            ]

    return {
        "changedPixels": changed,
        "seaProvinceId": water_province.id,
        "waterProvinceId": water_province.id,
        "waterType": water_province.type,
        "adjacentProvinceIds": adjacent_ids,
        "seaLevel": water_level,
        "waterLevel": water_level,
        "shoreHeight": shore_height,
        "width": ramp_width,
    }


def apply_river_changes(
    rivers: np.ndarray, changes: Iterable[Iterable[int]]
) -> int:
    """Apply editable river indices while retaining comment/background pixels."""
    height, width = rivers.shape
    allowed = set(range(12)) | {254, 255}
    if isinstance(changes, list) and len(changes) >= 32:
        try:
            arr = np.asarray(changes, dtype=np.int64)
            if arr.ndim == 2 and arr.shape[1] >= 3:
                xs = arr[:, 0]
                ys = arr[:, 1]
                vals = arr[:, 2]
                valid = (
                    (xs >= 0) & (xs < width)
                    & (ys >= 0) & (ys < height)
                    & (((vals >= 0) & (vals <= 11)) | (vals == 254) | (vals == 255))
                )
                if not valid.any():
                    return 0
                xs = xs[valid]
                ys = ys[valid]
                vals_u8 = vals[valid].astype(np.uint8)
                flat = ys * width + xs
                if np.unique(flat).size == flat.size:
                    applied = int(np.count_nonzero(rivers[ys, xs] != vals_u8))
                    rivers[ys, xs] = vals_u8
                    return applied
        except (TypeError, ValueError):
            pass
    applied = 0
    for change in changes:
        values = list(change)
        if len(values) < 3:
            continue
        x, y, index = int(values[0]), int(values[1]), int(values[2])
        if not (0 <= x < width and 0 <= y < height and index in allowed):
            continue
        if int(rivers[y, x]) == index:
            continue
        rivers[y, x] = index
        applied += 1
    return applied


def validate_river_topology(rivers: np.ndarray, max_issues: int = 200) -> dict:
    """Validate reliable pixel-level river rules.

    An undirected pixel graph cannot distinguish a real circular flow from a
    valid flow-out/flow-in pair (indices 2 and 1) whose branches later rejoin.
    Cycle diagnostics therefore require flow-direction reconstruction and are
    deliberately omitted here instead of reporting false positives.
    """
    height, width = rivers.shape
    issues: list[dict] = []
    river = rivers <= 11
    unvisited = bytearray(river.tobytes())
    raw_rivers = rivers.tobytes()
    river_flat_indices = np.flatnonzero(river).tolist()
    total = height * width
    w_minus_1 = width - 1
    component_count = 0
    source_count = 0

    for start_idx in river_flat_indices:
        if not unvisited[start_idx]:
            continue
        component_count += 1
        unvisited[start_idx] = 0
        stack = [start_idx]
        pixels_cnt = 0
        comp_sources = 0
        while stack:
            idx = stack.pop()
            pixels_cnt += 1
            if raw_rivers[idx] == 0:
                comp_sources += 1
            x = idx % width
            if x > 0 and unvisited[idx - 1]:
                unvisited[idx - 1] = 0
                stack.append(idx - 1)
            if x < w_minus_1 and unvisited[idx + 1]:
                unvisited[idx + 1] = 0
                stack.append(idx + 1)
            up = idx - width
            if up >= 0 and unvisited[up]:
                unvisited[up] = 0
                stack.append(up)
            down = idx + width
            if down < total and unvisited[down]:
                unvisited[down] = 0
                stack.append(down)
        source_count += comp_sources
        if comp_sources != 1 and len(issues) < max_issues:
            sy, sx = divmod(start_idx, width)
            issues.append({
                "kind": "source_count", "x": sx, "y": sy,
                "count": comp_sources, "pixels": pixels_cnt,
            })
    if height > 1 and width > 1:
        blocks = (
            river[:-1, :-1] & river[:-1, 1:] &
            river[1:, :-1] & river[1:, 1:]
        )
        thick_y, thick_x = np.where(blocks)
        for x, y in zip(thick_x, thick_y):
            if len(issues) >= max_issues:
                break
            issues.append({"kind": "thick_2x2", "x": int(x), "y": int(y)})

    return {
        "ok": True,
        "valid": not issues,
        "issues": issues,
        "truncated": len(issues) >= max_issues,
        "componentCount": component_count,
        "sourceCount": source_count,
    }


def normalize_supply_network(
    nodes: list[dict], railways: list[dict]
) -> tuple[list[dict], list[dict]]:
    normalized_nodes = [
        {"level": int(node["level"]), "province": int(node["province"])}
        for node in nodes
    ]
    normalized_railways = [
        {
            "level": int(railway["level"]),
            "provinces": [int(value) for value in railway["provinces"]],
        }
        for railway in railways
    ]
    return normalized_nodes, normalized_railways


def delete_supply_railway(railways: list[dict], index: int) -> dict:
    """Delete exactly one railway without validating unrelated records."""
    index = int(index)
    if not 0 <= index < len(railways):
        raise ValueError("삭제할 철도 인덱스가 범위를 벗어났습니다.")
    return railways.pop(index)


def insert_supply_railway(
    railways: list[dict], index: int, railway: dict
) -> dict:
    """Restore one exact railway at its original list position."""
    index = int(index)
    if not 0 <= index <= len(railways):
        raise ValueError("복원할 철도 인덱스가 범위를 벗어났습니다.")
    try:
        restored = {
            "level": int(railway["level"]),
            "provinces": [int(value) for value in railway["provinces"]],
        }
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"복원할 철도 데이터가 잘못되었습니다: {exc}") from exc
    railways.insert(index, restored)
    return restored


def validate_supply_network(
    provinces_arr: np.ndarray,
    provinces: list[Province],
    assignments: dict[int, int],
    nodes: list[dict],
    railways: list[dict],
    explicit_adjacency_pairs: set[frozenset[int]] | None = None,
    *,
    by_id: dict[int, Province] | None = None,
) -> dict:
    """Validate stateful land nodes and contiguous railway province paths."""
    if by_id is None:
        by_id = {province.id: province for province in provinces}
    issues: list[dict] = []
    warnings: list[dict] = []
    explicit_adjacency_pairs = explicit_adjacency_pairs or set()

    parsed_nodes: list[tuple[int, int, int] | None] = []
    node_ids: set[int] = set()
    for index, node in enumerate(nodes):
        try:
            level = int(node["level"])
            province_id = int(node["province"])
        except (KeyError, TypeError, ValueError):
            issues.append({"kind": "invalid_node", "index": index})
            parsed_nodes.append(None)
            continue
        parsed_nodes.append((index, level, province_id))
        node_ids.add(province_id)

    parsed_railways: list[tuple[int, int, list[int]] | None] = []
    rail_ids: set[int] = set()
    for index, railway in enumerate(railways):
        try:
            level = int(railway["level"])
            province_ids = [int(value) for value in railway["provinces"]]
        except (KeyError, TypeError, ValueError):
            issues.append({"kind": "invalid_railway", "index": index})
            parsed_railways.append(None)
            continue
        parsed_railways.append((index, level, province_ids))
        rail_ids.update(province_ids)

    target_rgbs = {by_id[pid].rgb for pid in rail_ids if pid in by_id}
    needed_rgbs = target_rgbs | {by_id[pid].rgb for pid in node_ids if pid in by_id}
    needed_rgbs.discard((0, 0, 0))

    rgb_arr = provinces_arr[..., :3]
    h, w = rgb_arr.shape[:2]
    live_colors: set[tuple[int, int, int]] = set()
    color_adjacency: dict[tuple[int, int, int], set[tuple[int, int, int]]] = {}

    if not needed_rgbs or h == 0 or w == 0:
        pass
    elif len(needed_rgbs) == 1 and not target_rgbs:
        nr, ng, nb = next(iter(needed_rgbs))
        c_idx = np.flatnonzero(rgb_arr[..., 0] == nr)
        if c_idx.size:
            c_idx = c_idx[rgb_arr[..., 1].ravel()[c_idx] == ng]
        if c_idx.size and np.any(rgb_arr[..., 2].ravel()[c_idx] == nb):
            live_colors.add((nr, ng, nb))
    elif len(needed_rgbs) <= 32:
        r_lut = np.zeros(256, dtype=np.bool_)
        g_lut = np.zeros(256, dtype=np.bool_)
        b_lut = np.zeros(256, dtype=np.bool_)
        needed_packed: dict[int, tuple[int, int, int]] = {}
        for r, g, b in needed_rgbs:
            r_lut[r] = True
            g_lut[g] = True
            b_lut[b] = True
            needed_packed[(r << 16) | (g << 8) | b] = (r, g, b)
        cand_mask = r_lut[rgb_arr[..., 0]]
        cand_mask &= g_lut[rgb_arr[..., 1]]
        cand_mask &= b_lut[rgb_arr[..., 2]]
        cand_idx = np.flatnonzero(cand_mask)
        del cand_mask
        if cand_idx.size:
            c_rgb = rgb_arr.reshape(-1, 3)[cand_idx]
            c_packed = (
                (c_rgb[:, 0].astype(np.int32) << 16)
                | (c_rgb[:, 1].astype(np.int32) << 8)
                | c_rgb[:, 2].astype(np.int32)
            )
            needed_keys = np.fromiter(
                needed_packed.keys(), dtype=np.int32, count=len(needed_packed)
            )
            in_needed = np.isin(c_packed, needed_keys)
            if np.any(in_needed):
                matched_packed = c_packed[in_needed]
                for pk in np.unique(matched_packed).tolist():
                    rgb_t = needed_packed.get(int(pk))
                    if rgb_t is not None:
                        live_colors.add(rgb_t)
                if target_rgbs:
                    target_keys = np.fromiter(
                        ((r << 16) | (g << 8) | b for r, g, b in target_rgbs),
                        dtype=np.int32,
                        count=len(target_rgbs),
                    )
                    in_target = np.isin(matched_packed, target_keys)
                    if np.any(in_target):
                        t_idx = cand_idx[in_needed][in_target]
                        ys, xs = np.divmod(t_idx, w)
                        y0 = max(0, int(ys.min()) - 1)
                        y1 = min(h, int(ys.max()) + 2)
                        x0 = max(0, int(xs.min()) - 1)
                        x1 = min(w, int(xs.max()) + 2)
                        color_adjacency = find_adjacent_colors(
                            rgb_arr[y0:y1, x0:x1], target_rgbs
                        )
    else:
        from .province_analyzer import rgb_to_int
        packed = rgb_to_int(rgb_arr)
        present = np.zeros(1 << 24, dtype=np.bool_)
        present[packed.ravel()] = True
        present[0] = False
        live_colors = {
            rgb for rgb in needed_rgbs
            if present[(rgb[0] << 16) | (rgb[1] << 8) | rgb[2]]
        }
        del present
        if target_rgbs:
            color_adjacency = find_adjacent_colors(
                rgb_arr, target_rgbs, packed=packed
            )
        del packed

    seen_nodes: set[int] = set()
    for entry in parsed_nodes:
        if entry is None:
            continue
        index, level, province_id = entry
        province = by_id.get(province_id)
        if level != 1:
            issues.append({"kind": "node_level", "index": index, "level": level})
        if province is None or province.type != "land" or province.rgb not in live_colors:
            issues.append({
                "kind": "invalid_node_province", "index": index,
                "province": province_id,
            })
        elif province_id not in assignments:
            issues.append({
                "kind": "stateless_node", "index": index,
                "province": province_id,
            })
        if province_id in seen_nodes:
            issues.append({
                "kind": "duplicate_node", "index": index,
                "province": province_id,
            })
        seen_nodes.add(province_id)

    id_adjacency: dict[int, set[int]] = {}
    if color_adjacency:
        id_by_rgb = {province.rgb: province.id for province in provinces}
        id_adjacency = {
            id_by_rgb[rgb]: {id_by_rgb[n] for n in neighbours if n in id_by_rgb}
            for rgb, neighbours in color_adjacency.items() if rgb in id_by_rgb
        }

    for entry in parsed_railways:
        if entry is None:
            continue
        index, level, province_ids = entry
        if not 1 <= level <= 5:
            issues.append({"kind": "railway_level", "index": index, "level": level})
        if len(province_ids) < 2:
            issues.append({"kind": "railway_too_short", "index": index})
        for province_id in province_ids:
            province = by_id.get(province_id)
            if province is None or province.type != "land" or province.rgb not in live_colors:
                issues.append({
                    "kind": "invalid_railway_province", "index": index,
                    "province": province_id,
                })
            elif province_id not in assignments:
                issues.append({
                    "kind": "stateless_railway", "index": index,
                    "province": province_id,
                })
        for start, end in zip(province_ids, province_ids[1:]):
            connected_by_pixels = end in id_adjacency.get(start, set())
            connected_explicitly = frozenset((start, end)) in explicit_adjacency_pairs
            if not connected_by_pixels and not connected_explicitly:
                warnings.append({
                    "kind": "disjointed_railway", "index": index,
                    "from": start, "to": end,
                })
    return {
        "ok": True,
        "valid": not issues,
        "issues": issues,
        "warnings": warnings,
    }

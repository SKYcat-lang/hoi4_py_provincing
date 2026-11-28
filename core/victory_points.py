"""Read initial victory points from the active mod (with vanilla inheritance) or vanilla."""
from __future__ import annotations

import math
from pathlib import Path
from typing import Optional

import numpy as np
from PIL import Image

from .definitions import Province, StateInfo
from .map_loader import load_definition_csv, load_provinces_bmp, load_state_files
from .pdx_assets import AssetBlock, AssetFiles, parse_asset


def parse_victory_points(source: str) -> list[dict]:
    records = []
    for state in parse_asset(source.lstrip('\ufeff')).blocks('state'):
        state_id = int(state.value('id'))
        for history in state.blocks('history'):
            # Dated history and conditional effects are deliberately not evaluated.
            for points in history.blocks('victory_points'):
                if len(points) != 2 or any(key is not None or isinstance(value, AssetBlock)
                                           for key, value in points):
                    raise ValueError('victory_points는 프로빈스 ID와 승점 한 쌍이어야 합니다.')
                province_id = int(points[0][1])
                value = float(points[1][1])
                if province_id <= 0 or not math.isfinite(value) or value < 0:
                    raise ValueError('승점의 프로빈스 ID 또는 값이 유효하지 않습니다.')
                records.append({'stateId': state_id, 'provinceId': province_id, 'value': value})
    return records


def _pack_rgb_uint32(pixels: np.ndarray) -> np.ndarray:
    out = np.empty(pixels.shape[:2], dtype=np.uint32)
    out[:] = pixels[:, :, 0]
    out <<= 8
    out |= pixels[:, :, 1]
    out <<= 8
    out |= pixels[:, :, 2]
    return out


def _resolve_nearest_pixels_runs(
    provinces_arr: np.ndarray,
    rgb_keys: list[int],
) -> dict[int, tuple[float, float]]:
    """수평 런 압축 + 구간 클램핑으로 대상 프로빈스들의 중심 최근접 픽셀을 O(runs)로 산출."""
    if not rgb_keys:
        return {}
    h, w = provinces_arr.shape[:2]
    if h == 0 or w == 0:
        return {}

    packed = _pack_rgb_uint32(provinces_arr)
    starts = np.ones((h, w), dtype=np.bool_)
    if w > 1:
        starts[:, 1:] = packed[:, 1:] != packed[:, :-1]
    offsets = np.flatnonzero(starts)
    lengths = np.diff(np.append(offsets, h * w))
    run_colors = packed.ravel()[offsets]
    del packed, starts

    present_lut = np.zeros(1 << 24, dtype=np.bool_)
    keys_arr = np.asarray(rgb_keys, dtype=np.uint32)
    present_lut[keys_arr] = True
    hit_idx = np.flatnonzero(present_lut[run_colors])
    del present_lut
    if hit_idx.size == 0:
        return {}

    key_to_grp = {k: i for i, k in enumerate(rgb_keys)}
    hit_colors = run_colors[hit_idx].tolist()
    hit_groups = np.fromiter((key_to_grp[c] for c in hit_colors), dtype=np.int32, count=len(hit_colors))
    hit_offsets = offsets[hit_idx]
    hit_lengths = lengths[hit_idx]
    hit_rows, hit_cols = np.divmod(hit_offsets, w)

    K = len(rgb_keys)
    fl = hit_lengths.astype(np.float64)
    fr = hit_rows.astype(np.float64)
    fc = hit_cols.astype(np.float64)

    counts = np.bincount(hit_groups, weights=fl, minlength=K)
    sum_x = np.bincount(hit_groups, weights=fl * fc + fl * (fl - 1.0) * 0.5, minlength=K)
    sum_y = np.bincount(hit_groups, weights=fl * fr, minlength=K)

    with np.errstate(divide="ignore", invalid="ignore"):
        cx_arr = sum_x / counts
        cy_arr = sum_y / counts

    # 각 수평 런 [col, col + len - 1]에서 cx에 가장 가까운 정수 픽셀 후보 평가 (동률 시 작은 (row, col) 우선)
    run_cx = cx_arr[hit_groups]
    run_cy = cy_arr[hit_groups]
    col_end = hit_cols + hit_lengths - 1
    x0 = np.clip(np.floor(run_cx).astype(np.int64), hit_cols, col_end)
    x1 = np.clip(x0 + 1, hit_cols, col_end)
    d0 = (x0 - run_cx) ** 2 + (fr - run_cy) ** 2
    d1 = (x1 - run_cx) ** 2 + (fr - run_cy) ** 2
    best_run_x = np.where(d1 < d0, x1, x0)
    best_run_d2 = np.where(d1 < d0, d1, d0)

    # hit_idx는 이미 오름차순(row-major 순서)이므로 그룹 내 첫 최소값을 선택하면 np.argmin과 동일
    best_d2_by_grp: dict[int, float] = {}
    best_xy_by_grp: dict[int, tuple[float, float]] = {}
    for g, r_val, bx_val, d2_val in zip(
        hit_groups.tolist(),
        hit_rows.tolist(),
        best_run_x.tolist(),
        best_run_d2.tolist(),
    ):
        prev = best_d2_by_grp.get(g)
        if prev is None or d2_val < prev:
            best_d2_by_grp[g] = d2_val
            best_xy_by_grp[g] = (float(bx_val) + 0.5, float(r_val) + 0.5)

    return {rgb_keys[g]: xy for g, xy in best_xy_by_grp.items()}


def anchor_victory_points(
    records_by_province: dict[int, dict],
    provinces: list[Province],
    provinces_arr: np.ndarray,
    disk_provinces_arr: Optional[np.ndarray] = None,
) -> tuple[list[dict], list[int]]:
    """Anchor victory point records onto province pixels in memory."""
    provinces_by_id = {province.id: province for province in provinces}
    sorted_items = sorted(records_by_province.items())

    valid_items: list[tuple[int, dict, int]] = []
    missing: list[int] = []
    seen_keys: dict[int, None] = {}
    for province_id, record in sorted_items:
        if record['value'] == 0:
            continue
        province = provinces_by_id.get(province_id)
        if province is None or province.rgb == (0, 0, 0):
            missing.append(province_id)
            continue
        rgb_key = (province.r << 16) | (province.g << 8) | province.b
        seen_keys[rgb_key] = None
        valid_items.append((province_id, record, rgb_key))

    if not valid_items:
        return [], sorted(missing)

    live_coords = _resolve_nearest_pixels_runs(provinces_arr, list(seen_keys.keys()))

    disk_coords: dict[int, tuple[float, float]] = {}
    if disk_provinces_arr is not None and disk_provinces_arr.shape == provinces_arr.shape:
        erased_keys = [rgb_key for _pid, _rec, rgb_key in valid_items if rgb_key not in live_coords]
        if erased_keys:
            disk_coords = _resolve_nearest_pixels_runs(
                disk_provinces_arr, list(dict.fromkeys(erased_keys))
            )

    markers: list[dict] = []
    for province_id, record, rgb_key in valid_items:
        xy = live_coords.get(rgb_key)
        erased = False
        if xy is None and disk_coords:
            xy = disk_coords.get(rgb_key)
            if xy is not None:
                erased = True
        if xy is None:
            missing.append(province_id)
            continue
        marker = {
            **record,
            'x': xy[0],
            'y': xy[1],
        }
        if erased:
            marker['erased'] = True
        markers.append(marker)
    missing.sort()
    return markers, missing


def mod_replaces_history_states(mod_root: str) -> bool:
    """Return True if descriptor.mod (or sibling .mod) replaces history/states."""
    mod_path = Path(mod_root).resolve()
    assets = AssetFiles(str(mod_path))
    if assets._replaced('history/states'):
        return True
    sibling_descriptor = mod_path.parent / f'{mod_path.name}.mod'
    if sibling_descriptor.is_file():
        try:
            for key, value in parse_asset(sibling_descriptor.read_text(encoding='utf-8-sig')):
                if key == 'replace_path' and isinstance(value, str):
                    norm = value.replace('\\', '/').strip('/').lower()
                    if norm in ('history', 'history/states'):
                        return True
        except ValueError:
            pass
    return False


def collect_records_from_states(states: list[StateInfo]) -> dict[int, dict]:
    records_by_province: dict[int, dict] = {}
    for state in states:
        for province_id, value in state.victory_points:
            records_by_province[province_id] = {
                'stateId': state.id,
                'provinceId': province_id,
                'value': value,
            }
    return records_by_province


def load_mod_victory_points(
    mod_root: str,
    mod_states: list[StateInfo],
    provinces: list[Province],
    provinces_arr: np.ndarray,
    disk_provinces_arr: Optional[np.ndarray] = None,
    game_root: str = '',
    vanilla_states_cache: Optional[list[StateInfo]] = None,
) -> dict:
    """Resolve effective victory points for the currently opened mod and anchor on its map."""
    mod_path = Path(mod_root).resolve()
    mod_states_dir = mod_path / 'history' / 'states'
    has_mod_states = bool(mod_states) or (
        mod_states_dir.is_dir() and any(mod_states_dir.glob('*.txt'))
    )
    active_mod_states = mod_states if mod_states else (
        load_state_files(str(mod_states_dir)) if mod_states_dir.is_dir() else []
    )
    replaces_states = mod_replaces_history_states(str(mod_path))

    effective_states: list[StateInfo] = []
    source_kind = 'mod_only'
    source_label = '현재 모드'
    resolved_root = str(mod_path)

    if has_mod_states and replaces_states:
        effective_states = active_mod_states
        source_kind = 'mod_only'
        source_label = '현재 모드 (독자 스테이트)'
    elif has_mod_states:
        same_as_game_root = bool(game_root) and Path(game_root).resolve() == mod_path
        vanilla_states: list[StateInfo] = []
        if not same_as_game_root:
            if vanilla_states_cache is not None:
                vanilla_states = vanilla_states_cache
            elif game_root and (Path(game_root) / 'history/states').is_dir():
                vanilla_states = load_state_files(str(Path(game_root) / 'history/states'))
        if vanilla_states:
            mod_ids = {s.id for s in active_mod_states}
            mod_filenames = {Path(s.file_path).name.lower() for s in active_mod_states if s.file_path}
            inherited = [
                s for s in vanilla_states
                if s.id not in mod_ids and Path(s.file_path).name.lower() not in mod_filenames
            ]
            effective_states = inherited + active_mod_states
            source_kind = 'mod_merged'
            source_label = '현재 모드 + 바닐라 상속'
        else:
            effective_states = active_mod_states
            source_kind = 'mod_only'
            source_label = '현재 모드'
    else:
        # map/ 단독 폴더 등 모드 스테이트가 없는 경우 바닐라 폴백
        if vanilla_states_cache is not None:
            effective_states = vanilla_states_cache
        elif game_root and (Path(game_root) / 'history/states').is_dir():
            effective_states = load_state_files(str(Path(game_root) / 'history/states'))
        else:
            raise ValueError(
                '현재 열린 모드에 history/states가 없고 바닐라 게임 폴더도 찾지 못했습니다. 폴더 선택을 사용하세요.'
            )
        source_kind = 'vanilla_fallback'
        source_label = '바닐라 폴백 (모드 states 없음)'
        if game_root:
            resolved_root = str(Path(game_root).resolve())

    records_by_province = collect_records_from_states(effective_states)
    markers, missing = anchor_victory_points(
        records_by_province, provinces, provinces_arr, disk_provinces_arr,
    )
    erased_count = sum(1 for m in markers if m.get('erased'))
    return {
        'ok': True,
        'source': 'mod',
        'sourceKind': source_kind,
        'sourceLabel': source_label,
        'markers': markers,
        'missingProvinceIds': missing,
        'erasedCount': erased_count,
        'gameRoot': resolved_root,
        'modRoot': str(mod_path),
        'stateFileCount': len(effective_states),
    }


def load_vanilla_victory_points(game_root: str, map_size: tuple[int, int]) -> dict:
    root = Path(game_root)
    states_dir = root / 'history/states'
    province_path = root / 'map/provinces.bmp'
    definition_path = root / 'map/definition.csv'
    if not states_dir.is_dir() or not province_path.is_file() or not definition_path.is_file():
        raise ValueError('history/states와 map/provinces.bmp, definition.csv가 있는 바닐라 게임 폴더를 선택하세요.')
    with Image.open(province_path) as image:
        if image.size != map_size:
            raise ValueError(f'바닐라 지도 크기 {image.width}×{image.height}가 현재 지도 '
                             f'{map_size[0]}×{map_size[1]}와 다릅니다. 같은 크기의 지도에서 사용하세요.')

    records_by_province = {}
    state_files = sorted(states_dir.glob('*.txt'))
    if not state_files:
        raise ValueError('바닐라 history/states에 스테이트 파일이 없습니다.')
    for path in state_files:
        try:
            for record in parse_victory_points(path.read_text(encoding='utf-8-sig')):
                records_by_province[record['provinceId']] = record
        except (ValueError, TypeError) as error:
            raise ValueError(f'{path.name}: {error}') from error

    pixels = load_provinces_bmp(str(province_path))
    provinces = load_definition_csv(str(definition_path))
    markers, missing = anchor_victory_points(records_by_province, provinces, pixels)
    return {'ok': True, 'source': 'vanilla', 'sourceKind': 'vanilla',
            'sourceLabel': '바닐라 원본', 'markers': markers, 'missingProvinceIds': missing,
            'erasedCount': 0, 'gameRoot': str(root.resolve()), 'stateFileCount': len(state_files)}

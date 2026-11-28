"""Read initial victory points from the active mod (with vanilla inheritance) or vanilla."""
from __future__ import annotations

import math
from pathlib import Path
from typing import Optional

import numpy as np
from PIL import Image

from .building_pixels import ProvincePixelIndex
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


def anchor_victory_points(
    records_by_province: dict[int, dict],
    provinces: list[Province],
    provinces_arr: np.ndarray,
    disk_provinces_arr: Optional[np.ndarray] = None,
) -> tuple[list[dict], list[int]]:
    """Anchor victory point records onto province pixels in memory."""
    pixel_index = ProvincePixelIndex(_pack_rgb_uint32(provinces_arr))
    disk_pixel_index: Optional[ProvincePixelIndex] = None
    provinces_by_id = {province.id: province for province in provinces}

    markers: list[dict] = []
    missing: list[int] = []
    for province_id, record in sorted(records_by_province.items()):
        if record['value'] == 0:
            continue
        province = provinces_by_id.get(province_id)
        if province is None or province.rgb == (0, 0, 0):
            missing.append(province_id)
            continue
        rgb_key = (province.r << 16) | (province.g << 8) | province.b
        rows, columns = pixel_index.pixels(rgb_key)
        erased = False
        if not rows.size and disk_provinces_arr is not None and disk_provinces_arr.shape == provinces_arr.shape:
            if disk_pixel_index is None:
                disk_pixel_index = ProvincePixelIndex(_pack_rgb_uint32(disk_provinces_arr))
            rows, columns = disk_pixel_index.pixels(rgb_key)
            if rows.size:
                erased = True
        if not rows.size:
            missing.append(province_id)
            continue
        # The nearest actual pixel keeps concave provinces and islands on land.
        nearest = int(np.argmin((columns - columns.mean()) ** 2 + (rows - rows.mean()) ** 2))
        marker = {
            **record,
            'x': float(columns[nearest]) + 0.5,
            'y': float(rows[nearest]) + 0.5,
        }
        if erased:
            marker['erased'] = True
        markers.append(marker)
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

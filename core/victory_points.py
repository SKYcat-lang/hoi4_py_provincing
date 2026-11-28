"""Read vanilla initial victory points and anchor them inside vanilla provinces."""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image

from .building_pixels import ProvincePixelIndex
from .map_loader import load_definition_csv, load_provinces_bmp
from .pdx_assets import AssetBlock, parse_asset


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
    packed = pixels[:, :, 0].astype(np.uint32) << 16
    packed |= pixels[:, :, 1].astype(np.uint32) << 8
    packed |= pixels[:, :, 2].astype(np.uint32)
    del pixels
    pixel_index = ProvincePixelIndex(packed)
    provinces = {province.id: province for province in load_definition_csv(str(definition_path))}
    markers, missing = [], []
    for province_id, record in sorted(records_by_province.items()):
        if record['value'] == 0:
            continue
        province = provinces.get(province_id)
        if province is None or province.rgb == (0, 0, 0):
            missing.append(province_id)
            continue
        rows, columns = pixel_index.pixels((province.r << 16) | (province.g << 8) | province.b)
        if not rows.size:
            missing.append(province_id)
            continue
        # The nearest actual pixel keeps concave provinces and islands on land.
        nearest = np.argmin((columns - columns.mean()) ** 2 + (rows - rows.mean()) ** 2)
        markers.append({**record, 'x': float(columns[nearest]) + 0.5,
                        'y': float(rows[nearest]) + 0.5})
    return {'ok': True, 'markers': markers, 'missingProvinceIds': missing,
            'gameRoot': str(root.resolve()), 'stateFileCount': len(state_files)}

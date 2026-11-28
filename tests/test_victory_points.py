from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import numpy as np
from PIL import Image

from core.victory_points import load_vanilla_victory_points, parse_victory_points
from main import Api


class VictoryPointTests(unittest.TestCase):
    def test_initial_history_only_with_comments_strings_and_repeated_blocks(self):
        records = parse_victory_points('''\ufeffstate = {
            id = 64 name = "victory_points = { 99 100 } # text"
            history = {
                # victory_points = { 100 100 }
                victory_points = { 6521 50 # Berlin
                }
                victory_points = { 3522 5 }
                1939.1.1 = { victory_points = { 6521 10 } }
                if = { victory_points = { 55 100 } }
            }
        }''')
        self.assertEqual(records, [
            {'stateId': 64, 'provinceId': 6521, 'value': 50},
            {'stateId': 64, 'provinceId': 3522, 'value': 5},
        ])

    def test_invalid_pairs_fail_explicitly(self):
        for value in ('1', '1 5 2', '0 5', '1 -1', '1 nan', '1 inf', 'abc 5'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                parse_victory_points(f'state = {{ id = 1 history = {{ victory_points = {{ {value} }} }} }}')

    def make_game(self, root):
        (root / 'map').mkdir()
        (root / 'history/states').mkdir(parents=True)
        pixels = np.zeros((5, 5, 3), np.uint8)
        # Concave province: its centroid is outside the province.
        pixels[:, 0] = (10, 20, 30)
        pixels[0, :] = (10, 20, 30)
        pixels[4, 4] = (40, 50, 60)
        Image.fromarray(pixels).save(root / 'map/provinces.bmp')
        (root / 'map/definition.csv').write_text(
            '1;10;20;30;land;false;plains;1\n2;40;50;60;land;false;plains;1\n'
            '3;70;80;90;land;false;plains;1\n', encoding='utf-8')
        (root / 'history/states/1-test.txt').write_text('''state = { id = 1 history = {
            victory_points = { 1 5 } victory_points = { 2 1.5 }
            victory_points = { 3 1 } victory_points = { 999 1 }
            victory_points = { 4 0 }
        } }''', encoding='utf-8-sig')
        return pixels

    def test_vanilla_coordinates_missing_provinces_and_no_source_writes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            pixels = self.make_game(root)
            original = {path: path.read_bytes() for path in root.rglob('*') if path.is_file()}
            result = load_vanilla_victory_points(folder, (5, 5))
            self.assertEqual(result['missingProvinceIds'], [3, 999])
            self.assertEqual(len(result['markers']), 2)
            marker = result['markers'][0]
            self.assertEqual(pixels[int(marker['y']), int(marker['x'])].tolist(), [10, 20, 30])
            self.assertEqual(result['markers'][1]['x'], 4.5)
            self.assertEqual(result['markers'][1]['y'], 4.5)
            self.assertEqual(result['markers'][1]['value'], 1.5)
            self.assertEqual(original, {path: path.read_bytes() for path in original})
            with self.assertRaisesRegex(ValueError, '크기'):
                load_vanilla_victory_points(folder, (10, 5))

    def test_bridge_requires_map_discovers_game_and_ignores_edited_geometry(self):
        with tempfile.TemporaryDirectory() as folder:
            self.make_game(Path(folder))
            api = Api()
            self.assertFalse(api.load_victory_points(folder)['ok'])
            api.provinces_arr = np.zeros((5, 5, 3), np.uint8)
            with patch('main.discover_game_root', return_value=folder):
                result = api.load_victory_points()
            self.assertTrue(result['ok'], result)
            self.assertEqual(len(result['markers']), 2)
            with patch('main.discover_game_root', side_effect=AssertionError('should reuse path')):
                self.assertTrue(api.load_victory_points()['ok'])
            self.assertFalse(api.load_victory_points(str(Path(folder, 'missing')))['ok'])

    def test_opened_mod_victory_points_with_replace_path_custom_size_and_live_edits(self):
        with tempfile.TemporaryDirectory() as vanilla_dir, tempfile.TemporaryDirectory() as mod_dir:
            self.make_game(Path(vanilla_dir))
            mod = Path(mod_dir)
            (mod / 'map').mkdir()
            (mod / 'history/states').mkdir(parents=True)
            (mod / 'descriptor.mod').write_text('replace_path = "history/states"\n', encoding='utf-8')
            pixels = np.zeros((8, 12, 3), np.uint8)
            pixels[1:3, 2:5] = (11, 22, 33)
            pixels[5:7, 8:10] = (44, 55, 66)
            Image.fromarray(pixels).save(mod / 'map/provinces.bmp')
            (mod / 'map/definition.csv').write_text(
                '0;0;0;0;land;false;unknown;0\n'
                '10;11;22;33;land;false;plains;1\n'
                '20;44;55;66;land;false;plains;1\n',
                encoding='utf-8',
            )
            (mod / 'history/states/100-mod.txt').write_text(
                'state = { id = 100 provinces = { 10 20 } history = { '
                'owner = MOD victory_points = { 10 25 } victory_points = { 20 5 } } }',
                encoding='utf-8',
            )
            api = Api()
            loaded = api.load_map_folder(str(mod))
            self.assertTrue(loaded['ok'], loaded)
            self.assertEqual(loaded['liveProvinceCount'], 2)
            with patch('main.discover_game_root', return_value=vanilla_dir):
                vp = api.load_victory_points()
            self.assertTrue(vp['ok'], vp)
            self.assertEqual(vp['sourceKind'], 'mod_only')
            self.assertEqual([(m['provinceId'], m['value']) for m in vp['markers']], [(10, 25.0), (20, 5.0)])

            # 칠하기로 프로빈스 20이 덮여도 원본 스냅샷 위치에서 erased 마커로 보존
            api.provinces_arr[5:7, 8:10] = (11, 22, 33)
            vp_after_paint = api.load_victory_points()
            self.assertEqual(vp_after_paint['erasedCount'], 1)
            erased_marker = next(m for m in vp_after_paint['markers'] if m['provinceId'] == 20)
            self.assertTrue(erased_marker.get('erased'))

            # 스테이트 원문 편집 저장 시 승점 즉시 갱신
            updated = api.update_state_source(
                100,
                'state = { id = 100 provinces = { 10 20 } history = { '
                'owner = MOD victory_points = { 10 40 } } }',
            )
            self.assertTrue(updated['ok'], updated)
            vp_after_source = api.load_victory_points()
            self.assertEqual([(m['provinceId'], m['value']) for m in vp_after_source['markers']], [(10, 40.0)])

    def test_partial_mod_merges_vanilla_and_mod_states_and_allows_vanilla_reference(self):
        with tempfile.TemporaryDirectory() as vanilla_dir, tempfile.TemporaryDirectory() as mod_dir:
            vanilla = Path(vanilla_dir)
            (vanilla / 'map').mkdir()
            (vanilla / 'history/states').mkdir(parents=True)
            pixels = np.zeros((6, 6, 3), np.uint8)
            pixels[0:3, :] = (10, 20, 30)
            pixels[3:6, :] = (40, 50, 60)
            Image.fromarray(pixels).save(vanilla / 'map/provinces.bmp')
            defs = (
                '0;0;0;0;land;false;unknown;0\n'
                '1;10;20;30;land;false;plains;1\n'
                '2;40;50;60;land;false;plains;1\n'
            )
            (vanilla / 'map/definition.csv').write_text(defs, encoding='utf-8')
            (vanilla / 'history/states/1-a.txt').write_text(
                'state = { id = 1 provinces = { 1 } history = { victory_points = { 1 10 } } }',
                encoding='utf-8',
            )
            (vanilla / 'history/states/2-b.txt').write_text(
                'state = { id = 2 provinces = { 2 } history = { victory_points = { 2 20 } } }',
                encoding='utf-8',
            )

            mod = Path(mod_dir)
            (mod / 'map').mkdir()
            (mod / 'history/states').mkdir(parents=True)
            Image.fromarray(pixels).save(mod / 'map/provinces.bmp')
            (mod / 'map/definition.csv').write_text(defs, encoding='utf-8')
            # State 1만 모드에서 수정 (파일명이 달라도 state ID=1 기준으로 바닐라 덮어쓰기)
            (mod / 'history/states/1-mod-renamed.txt').write_text(
                'state = { id = 1 provinces = { 1 } history = { victory_points = { 1 35 } } }',
                encoding='utf-8',
            )

            api = Api()
            self.assertTrue(api.load_map_folder(str(mod))['ok'])
            with patch('main.discover_game_root', return_value=vanilla_dir):
                merged = api.load_victory_points('', 'mod')
                vanilla_ref = api.load_victory_points('', 'vanilla')

            self.assertTrue(merged['ok'], merged)
            self.assertEqual(merged['sourceKind'], 'mod_merged')
            self.assertEqual([(m['provinceId'], m['value']) for m in merged['markers']], [(1, 35.0), (2, 20.0)])
            self.assertTrue(vanilla_ref['ok'], vanilla_ref)
            self.assertEqual([(m['provinceId'], m['value']) for m in vanilla_ref['markers']], [(1, 10.0), (2, 20.0)])


if __name__ == '__main__':
    unittest.main()

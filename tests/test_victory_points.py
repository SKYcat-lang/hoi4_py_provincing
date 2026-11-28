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


if __name__ == '__main__':
    unittest.main()

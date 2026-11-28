"""Disposable eight-province map and real Python bridge for railway UI tests."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from main import Api


def serve():
    with tempfile.TemporaryDirectory(prefix='hoi4-railway-ui-') as temporary:
        root = Path(temporary)
        (root / 'map').mkdir()
        (root / 'history/states').mkdir(parents=True)
        pixels = np.zeros((120, 240, 3), np.uint8)
        definitions = []
        for index in range(8):
            row, column = divmod(index, 4)
            color = (40 + index * 20, 80, 120)
            pixels[row * 60:(row + 1) * 60, column * 60:(column + 1) * 60] = color
            definitions.append(f'{index + 1};{color[0]};80;120;{"sea" if index == 7 else "land"};false;plains;1')
        Image.fromarray(pixels).save(root / 'map/provinces.bmp')
        (root / 'map/definition.csv').write_text('\n'.join(definitions), encoding='utf-8')
        (root / 'history/states/1-test.txt').write_text('state = { id = 1 provinces = { 1 2 3 4 5 6 7 } history = { owner = AAA } }')
        (root / 'map/railways.txt').write_text('2 3 1 2 3\n3 3 3 2 1\n1 2 4 3\n')
        (root / 'map/supply_nodes.txt').write_text('1 1\n')
        api = Api()

        class Handler(SimpleHTTPRequestHandler):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, directory=str(ROOT / 'web'), **kwargs)

            def do_POST(self):
                arguments = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                method = self.path.removeprefix('/api/')
                if method == 'pick_map_folder':
                    result = api.load_map_folder(str(root))
                elif method == 'supply_snapshot':
                    result = {'railways': api.railways, 'nodes': api.supply_nodes,
                              'saved': (root / 'map/railways.txt').read_text()}
                elif method.startswith('_') or not callable(getattr(api, method, None)):
                    result = {'ok': False, 'error': 'Unknown test method'}
                else:
                    result = getattr(api, method)(*arguments)
                body = json.dumps(result).encode()
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Length', str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *args):
                pass

        print('Railway UI fixture ready at http://127.0.0.1:8770', flush=True)
        ThreadingHTTPServer(('127.0.0.1', 8770), Handler).serve_forever()


if __name__ == '__main__':
    serve()

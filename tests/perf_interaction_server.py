"""Disposable 5632x2048 full-mod HTTP + Api server for real-browser 12-mode & stroke benchmarks.

Reads vanilla files read-only (if present) into an isolated tempfile.TemporaryDirectory() so every
edit, stroke, state update, railway edit, adjacency edit, and building edit runs against a real
5632x2048 HOI4 map without ever touching user or vanilla files.
"""
from __future__ import annotations

import argparse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sys
import tempfile

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core.map_loader import (
    load_heightmap_bmp,
    load_provinces_bmp,
    load_rivers_bmp,
    load_rivers_palette,
    load_terrain_bmp,
    load_terrain_palette,
)
from core.map_saver import write_heightmap_bmp, write_rivers_bmp, write_terrain_bmp
from main import Api
from tests.building_model_fixture import write_model

VANILLA_DEFAULT = Path(r"d:\SteamLibrary\steamapps\common\Hearts of Iron IV")


def _build_fixture_mod(tmp: Path, game_root: Path) -> dict:
    for rel in (
        "map/strategicregions",
        "history/states",
        "common/terrain",
        "common/countries",
        "common/buildings",
        "common/state_category",
        "common/resources",
    ):
        (tmp / rel).mkdir(parents=True, exist_ok=True)

    write_model(tmp)

    if (game_root / "map" / "provinces.bmp").is_file():
        provinces_arr = load_provinces_bmp(str(game_root / "map" / "provinces.bmp"))
        Image.fromarray(provinces_arr, "RGB").save(tmp / "map" / "provinces.bmp", "BMP")

        terrain_path = str(game_root / "map" / "terrain.bmp")
        terrain_arr = load_terrain_bmp(terrain_path)
        terrain_pal = load_terrain_palette(terrain_path)
        if terrain_arr is not None and terrain_pal is not None:
            write_terrain_bmp(terrain_arr, str(tmp / "map" / "terrain.bmp"), terrain_pal)

        hm_path = str(game_root / "map" / "heightmap.bmp")
        hm_arr = load_heightmap_bmp(hm_path)
        if hm_arr is not None:
            write_heightmap_bmp(hm_arr, str(tmp / "map" / "heightmap.bmp"))

        riv_path = str(game_root / "map" / "rivers.bmp")
        riv_arr = load_rivers_bmp(riv_path)
        riv_pal = load_rivers_palette(riv_path)
        if riv_arr is not None and riv_pal is not None:
            write_rivers_bmp(riv_arr, str(tmp / "map" / "rivers.bmp"), riv_pal)

        for rel_file in (
            "map/definition.csv",
            "map/continent.txt",
            "map/supply_nodes.txt",
            "map/railways.txt",
            "map/adjacencies.csv",
            "map/adjacency_rules.txt",
            "common/terrain/00_terrain.txt",
            "common/countries/colors.txt",
        ):
            src = game_root / rel_file
            if src.is_file():
                shutil.copy2(src, tmp / rel_file)

        for folder_rel, limit in (
            ("history/states", 300),
            ("map/strategicregions", 300),
            ("common/state_category", 30),
            ("common/resources", 10),
        ):
            src_dir = game_root / folder_rel
            if src_dir.is_dir():
                for f in sorted(src_dir.glob("*.txt"))[:limit]:
                    shutil.copy2(f, tmp / folder_rel / f.name)
    else:
        # Fallback synthetic 5632x2048 fixture if vanilla root is unavailable
        w, h = 5632, 2048
        provinces_arr = np.zeros((h, w, 3), dtype=np.uint8)
        defs = ["0;0;0;0;land;false;unknown;0\n"]
        pid = 1
        for cy in range(64):
            for cx in range(176):
                r = (pid * 37 + 13) & 255
                g = ((pid >> 3) * 53 + 29) & 255
                b = ((pid >> 6) * 71 + 41) & 255
                if (r, g, b) == (0, 0, 0):
                    r = 1
                y0, y1 = cy * 32, (cy + 1) * 32
                x0, x1 = cx * 32, (cx + 1) * 32
                provinces_arr[y0:y1, x0:x1] = (r, g, b)
                ptype = "sea" if pid % 7 == 0 else ("lake" if pid % 53 == 0 else "land")
                defs.append(f"{pid};{r};{g};{b};{ptype};false;plains;1\n")
                pid += 1
        Image.fromarray(provinces_arr, "RGB").save(tmp / "map" / "provinces.bmp", "BMP")
        (tmp / "map" / "definition.csv").write_text("".join(defs), encoding="utf-8")
        pal = [[(i * 19) & 255, (i * 43) & 255, (i * 89) & 255] for i in range(256)]
        write_terrain_bmp(np.zeros((h, w), dtype=np.uint8), str(tmp / "map" / "terrain.bmp"), pal)
        write_heightmap_bmp(np.full((h, w), 110, dtype=np.uint8), str(tmp / "map" / "heightmap.bmp"))
        write_rivers_bmp(np.full((h, w), 255, dtype=np.uint8), str(tmp / "map" / "rivers.bmp"), pal)
        (tmp / "map" / "supply_nodes.txt").write_text("1 1\n", encoding="utf-8")
        (tmp / "map" / "railways.txt").write_text("1 2 1 2\n", encoding="utf-8")
        (tmp / "map" / "adjacencies.csv").write_text(
            "From;To;Type;Through;start_x;start_y;stop_x;stop_y;adjacency_rule_name;Comment\n"
            "-1;-1;;-1;-1;-1;-1;-1;-1\n",
            encoding="utf-8",
        )
        (tmp / "history" / "states" / "1-Test.txt").write_text(
            'state = {\n\tid = 1\n\tname = "STATE_1"\n\tmanpower = 1000\n\tstate_category = rural\n'
            '\tprovinces = { 1 2 3 4 5 6 8 9 10 }\n\thistory = { owner = AAA victory_points = { 1 10 } }\n}\n',
            encoding="utf-8",
        )
        (tmp / "map" / "strategicregions" / "1-Reg.txt").write_text(
            'strategic_region = {\n\tid = 1\n\tname = "REG_1"\n\tprovinces = { 1 2 3 4 5 6 8 9 10 }\n}\n',
            encoding="utf-8",
        )
        (tmp / "common" / "countries" / "colors.txt").write_text(
            "AAA = { color = rgb { 180 60 60 } }\n", encoding="utf-8"
        )

    # Lightweight deterministic buildings setup so BuildingEditor loads fast and exercises 3D + 2D selection
    (tmp / "common" / "buildings" / "00_perf.txt").write_text(
        "buildings = {\n"
        "  arms_factory = { show_on_map = 2 level_cap = { state_max = 20 } }\n"
        "  bunker = { show_on_map = 1 level_cap = { province_max = 10 } }\n"
        "}\n",
        encoding="utf-8",
    )
    if (game_root / "map" / "buildings.txt").is_file():
        lines = (game_root / "map" / "buildings.txt").read_text(encoding="utf-8", errors="ignore").splitlines()
        (tmp / "map" / "buildings.txt").write_text("\n".join(lines[:1500]) + "\n", encoding="utf-8")
    else:
        (tmp / "map" / "buildings.txt").write_text("1;arms_factory;16.50;11.00;2000.50;0;0\n", encoding="utf-8")

    return {"modRoot": str(tmp), "mapDir": str(tmp / "map")}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--game-root", default=str(VANILLA_DEFAULT))
    parser.add_argument("--port", type=int, default=0)
    args = parser.parse_args()

    with tempfile.TemporaryDirectory(prefix="hoi4_perf_interact_") as tmp_str:
        tmp = Path(tmp_str)
        info = _build_fixture_mod(tmp, Path(args.game_root))
        api = Api()
        api._building_game_root = str(tmp)
        api._victory_point_game_root = str(tmp)

        class Handler(SimpleHTTPRequestHandler):
            def __init__(self, *h_args, **h_kwargs):
                super().__init__(*h_args, directory=str(ROOT / "web"), **h_kwargs)

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = self.rfile.read(length) if length > 0 else b"[]"
                req_args = json.loads(body)
                method = self.path.removeprefix("/api/")
                if method == "pick_map_folder":
                    result = api.load_map_folder(info["mapDir"])
                elif method == "__find_sample_coords":
                    result = _sample_coords(api)
                elif method.startswith("_") or not callable(getattr(api, method, None)):
                    result = {"ok": False, "error": f"Unknown method: {method}"}
                else:
                    result = getattr(api, method)(*req_args)
                raw = json.dumps(result).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, *log_args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
        port = server.server_address[1]
        print(f"READY http://127.0.0.1:{port}", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


def _sample_coords(api: Api) -> dict:
    """Locate deterministic land, assigned-state land, coastal sea, and neighbor land coords."""
    assert api.provinces_arr is not None
    arr = api.provinces_arr
    h, w = arr.shape[:2]
    by_rgb = {p.rgb: p for p in api.provinces}

    assigned_land = None
    second_assigned_land = None
    unassigned_or_other_land = None
    coastal_sea = None

    for y in range(150, h - 150, 13):
        row = arr[y]
        for x in range(150, w - 150, 13):
            rgb = (int(row[x, 0]), int(row[x, 1]), int(row[x, 2]))
            prov = by_rgb.get(rgb)
            if prov is None:
                continue
            if (
                prov.type == "land"
                and prov.id in api.assignments
                and prov.id in api.region_assignments
            ):
                if assigned_land is None:
                    # Check it has a reasonable horizontal span for brush strokes
                    same = 0
                    for dx in range(1, 25):
                        if x + dx < w and tuple(int(c) for c in row[x + dx]) == rgb:
                            same += 1
                        else:
                            break
                    if same >= 12:
                        assigned_land = {
                            "x": x,
                            "y": y,
                            "id": prov.id,
                            "stateId": api.assignments[prov.id],
                            "regionId": api.region_assignments[prov.id],
                        }
                elif (
                    second_assigned_land is None
                    and prov.id != assigned_land["id"]
                    and api.assignments[prov.id] != assigned_land["stateId"]
                    and api.region_assignments[prov.id] != assigned_land["regionId"]
                ):
                    second_assigned_land = {
                        "x": x,
                        "y": y,
                        "id": prov.id,
                        "stateId": api.assignments[prov.id],
                        "regionId": api.region_assignments[prov.id],
                    }
                elif (
                    unassigned_or_other_land is None
                    and prov.id not in {assigned_land["id"], (second_assigned_land or {}).get("id")}
                ):
                    unassigned_or_other_land = {
                        "x": x,
                        "y": y,
                        "id": prov.id,
                        "stateId": api.assignments.get(prov.id),
                        "regionId": api.region_assignments.get(prov.id),
                    }
            elif prov.type == "sea" and coastal_sea is None:
                for dx in (-20, 20):
                    nx = max(0, min(w - 1, x + dx))
                    nprov = by_rgb.get(tuple(int(c) for c in row[nx]))
                    if nprov is not None and nprov.type == "land":
                        coastal_sea = {"x": x, "y": y, "id": prov.id}
                        break
        if assigned_land and second_assigned_land and unassigned_or_other_land and coastal_sea:
            break

    return {
        "ok": True,
        "land1": assigned_land,
        "land2": second_assigned_land or assigned_land,
        "land3": unassigned_or_other_land or second_assigned_land or assigned_land,
        "sea": coastal_sea,
    }


if __name__ == "__main__":
    main()

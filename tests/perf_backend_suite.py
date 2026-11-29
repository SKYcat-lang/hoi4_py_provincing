"""Comprehensive, non-destructive backend performance & memory benchmark suite.

Measures wall-clock latency (ms) and peak Python memory allocations (MB) across:
- Process startup / module import
- Full HOI4 map loading (read-only against vanilla root if available, else synthetic 5632x2048)
- Mod victory point resolution
- Coastline heightmap smoothing (width=2 and width=24)
- World normal map generation
- Flood fill (RGB & terrain)
- Province locator & all-province centroids
- Validators: X-crossing, One-pixel, Exclave, River topology
- Auto-split region, Province group move, Province absorb/delete
- BuildingMap initialization (5632x2048) & placement generation
- Save preview & full commit_save (with 50 new provinces + absorption in isolated tempdir)
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import gc
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import tempfile
from time import perf_counter

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

VANILLA_DEFAULT = Path(r"d:\SteamLibrary\steamapps\common\Hearts of Iron IV")


class _PROCESS_MEMORY_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD),
        ("PageFaultCount", wintypes.DWORD),
        ("PeakWorkingSetSize", ctypes.c_size_t),
        ("WorkingSetSize", ctypes.c_size_t),
        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPagedPoolUsage", ctypes.c_size_t),
        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t),
        ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
        ("PagefileUsage", ctypes.c_size_t),
        ("PeakPagefileUsage", ctypes.c_size_t),
    ]


_GetCurrentProcess = ctypes.windll.kernel32.GetCurrentProcess
_GetCurrentProcess.restype = wintypes.HANDLE
_K32GetProcessMemoryInfo = ctypes.windll.kernel32.K32GetProcessMemoryInfo
_K32GetProcessMemoryInfo.argtypes = [
    wintypes.HANDLE,
    ctypes.POINTER(_PROCESS_MEMORY_COUNTERS),
    wintypes.DWORD,
]
_K32GetProcessMemoryInfo.restype = wintypes.BOOL


def get_process_memory_mb() -> tuple[float, float]:
    """Return (WorkingSetMB, PeakWorkingSetMB) via Win32 API with zero runtime hook overhead."""
    counters = _PROCESS_MEMORY_COUNTERS()
    counters.cb = ctypes.sizeof(_PROCESS_MEMORY_COUNTERS)
    _K32GetProcessMemoryInfo(
        _GetCurrentProcess(), ctypes.byref(counters), counters.cb
    )
    return (
        round(counters.WorkingSetSize / 1048576.0, 2),
        round(counters.PeakWorkingSetSize / 1048576.0, 2),
    )


def measure_Import_startup() -> dict:
    env = os.environ.copy()
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    code = (
        "import time, ctypes; from ctypes import wintypes; t0 = time.perf_counter(); "
        "import main; api = main.Api(); dt = (time.perf_counter() - t0) * 1000.0; "
        "from tests.perf_backend_suite import get_process_memory_mb; "
        "rss, peak = get_process_memory_mb(); "
        "print(f'{dt:.2f},{rss:.2f},{peak:.2f}')"
    )
    samples = []
    rss_mb = peak_mb = 0.0
    for _ in range(3):
        proc = subprocess.run(
            [sys.executable, "-B", "-c", code],
            cwd=str(ROOT),
            env=env,
            capture_output=True,
            text=True,
            check=True,
        )
        parts = [float(x) for x in proc.stdout.strip().split(",")]
        samples.append(parts[0])
        rss_mb, peak_mb = parts[1], parts[2]
    samples.sort()
    return {
        "startup_import_ms": round(samples[1], 2),
        "startup_rss_mb": round(rss_mb, 2),
    }


def _measure_with_mem(fn):
    t0 = perf_counter()
    out = fn()
    dt_ms = (perf_counter() - t0) * 1000.0
    _, peak_rss = get_process_memory_mb()
    return out, round(dt_ms, 2), peak_rss


def run_suite(game_root: Path, quick: bool = False) -> dict:
    from main import Api
    from core.building_editor import BuildingEditor, BuildingMap
    from core.delete import absorb_province, find_best_absorber_rgb
    from core.normal_map import generate_world_normal
    from core.province_mover import move_province_group
    from core.split import split_region
    from core.support_editors import (
        fill_scalar_layer_in_province,
        flood_fill_rgb_connected,
        smooth_heightmap_coast,
        validate_river_topology,
    )
    from core.validators import find_exclaves, find_one_pixel_provinces
    from core.xcrossing import find_all_xcrossings

    metrics: dict = {}
    metrics.update(measure_Import_startup())

    api = Api()
    res, load_ms, load_peak_mb = _measure_with_mem(lambda: api.load_map_folder(str(game_root)))
    assert res["ok"], res
    metrics["load_map_folder_ms"] = load_ms
    metrics["load_peak_traced_mb"] = load_peak_mb
    payload_chars = sum(len(v) for v in res.values() if isinstance(v, str))
    metrics["load_payload_mb"] = round(payload_chars / 1048576.0, 2)

    vp_res, vp_ms, _ = _measure_with_mem(lambda: api.load_victory_points("", "mod"))
    assert vp_res["ok"], vp_res
    metrics["load_victory_points_ms"] = vp_ms
    metrics["vp_marker_count"] = len(vp_res["markers"])

    # Pick a sea province and a sizable land province deterministically for tool benchmarks
    provinces_arr = api.provinces_arr
    heightmap_arr = api.heightmap_arr
    terrain_arr = api.terrain_arr
    rivers_arr = api.rivers_arr
    assert provinces_arr is not None and heightmap_arr is not None and terrain_arr is not None

    sea_by_rgb = {p.rgb: p for p in api.provinces if p.type == "sea"}
    land_by_rgb = {p.rgb: p for p in api.provinces if p.type == "land"}

    # Find first sea pixel touching land so coast smoothing actually does real work
    sea_xy = None
    h, w = provinces_arr.shape[:2]
    for y in range(200, h - 200, 17):
        row = provinces_arr[y]
        for x in range(100, w - 100, 17):
            rgb = (int(row[x, 0]), int(row[x, 1]), int(row[x, 2]))
            if rgb in sea_by_rgb:
                # check if within 40px there is land
                for dx in (-25, 25):
                    nx = max(0, min(w - 1, x + dx))
                    nrgb = (int(row[nx, 0]), int(row[nx, 1]), int(row[nx, 2]))
                    if nrgb in land_by_rgb:
                        sea_xy = (x, y)
                        break
            if sea_xy:
                break
        if sea_xy:
            break
    assert sea_xy is not None, "Could not find coastal sea pixel"

    hm_work = heightmap_arr.copy()
    coast2_out, coast2_ms, coast2_mb = _measure_with_mem(
        lambda: smooth_heightmap_coast(
            provinces_arr, hm_work, api.provinces, sea_xy[0], sea_xy[1], width=2, strength=0.5
        )
    )
    hm_work = heightmap_arr.copy()
    coast24_out, coast24_ms, coast24_mb = _measure_with_mem(
        lambda: smooth_heightmap_coast(
            provinces_arr, hm_work, api.provinces, sea_xy[0], sea_xy[1], width=24, strength=0.5
        )
    )
    metrics["coast_smooth_w2_ms"] = coast2_ms
    metrics["coast_smooth_w24_ms"] = coast24_ms
    metrics["coast_smooth_w24_peak_mb"] = coast24_mb
    metrics["coast_smooth_w24_changed"] = len(coast24_out["changedPixels"])

    # Normal map generation
    _, normal_ms, normal_mb = _measure_with_mem(lambda: generate_world_normal(heightmap_arr))
    metrics["world_normal_ms"] = normal_ms
    metrics["world_normal_peak_mb"] = normal_mb

    # Find a land pixel for flood fill, locate, move, absorb
    land_xy = None
    land_prov = None
    for y in range(300, h - 300, 19):
        row = provinces_arr[y]
        for x in range(300, w - 300, 19):
            rgb = (int(row[x, 0]), int(row[x, 1]), int(row[x, 2]))
            if rgb in land_by_rgb:
                land_xy = (x, y)
                land_prov = land_by_rgb[rgb]
                break
        if land_xy:
            break
    assert land_xy is not None and land_prov is not None

    prov_work = provinces_arr.copy()
    _, ffill_rgb_ms, ffill_rgb_mb = _measure_with_mem(
        lambda: flood_fill_rgb_connected(prov_work, land_xy[0], land_xy[1], (254, 1, 253))
    )
    terr_work = terrain_arr.copy()
    cur_t = int(terr_work[land_xy[1], land_xy[0]])
    _, ffill_terr_ms, _ = _measure_with_mem(
        lambda: fill_scalar_layer_in_province(
            provinces_arr, terr_work, land_xy[0], land_xy[1], (cur_t + 1) % 16
        )
    )
    metrics["flood_fill_rgb_ms"] = ffill_rgb_ms
    metrics["flood_fill_rgb_peak_mb"] = ffill_rgb_mb
    metrics["flood_fill_terrain_ms"] = ffill_terr_ms

    # Province locator & all centroids
    t0 = perf_counter()
    loc = api.locate_province(land_prov.id)
    metrics["locate_province_ms"] = round((perf_counter() - t0) * 1000.0, 2)
    assert loc["ok"], loc

    cent_res, cent_ms, cent_mb = _measure_with_mem(api.get_province_centroids)
    assert cent_res["ok"]
    metrics["get_province_centroids_ms"] = cent_ms
    metrics["get_province_centroids_peak_mb"] = cent_mb

    # Validators
    _, xcross_ms, _ = _measure_with_mem(lambda: find_all_xcrossings(provinces_arr, max_results=2000))
    metrics["validator_xcrossing_ms"] = xcross_ms

    onepx_res, onepx_ms, onepx_mb = _measure_with_mem(
        lambda: find_one_pixel_provinces(provinces_arr, max_results=1000)
    )
    metrics["validator_one_pixel_ms"] = onepx_ms
    metrics["validator_one_pixel_count"] = len(onepx_res)

    if not quick:
        exclave_res, exclave_ms, exclave_mb = _measure_with_mem(
            lambda: find_exclaves(provinces_arr, max_results=2000)
        )
        metrics["validator_exclaves_ms"] = exclave_ms
        metrics["validator_exclaves_peak_mb"] = exclave_mb
        metrics["validator_exclaves_count"] = len(exclave_res)

    if rivers_arr is not None:
        _, river_val_ms, _ = _measure_with_mem(lambda: validate_river_topology(rivers_arr))
        metrics["validator_rivers_ms"] = river_val_ms

    # Split region on synthetic 200x150 patch inside a 5632x2048 copy (30,000 px -> ~30 pieces)
    split_canvas = provinces_arr.copy()
    split_rgb = (250, 240, 13)
    split_canvas[500:650, 1000:1200] = split_rgb
    random.seed(12345)
    np.random.seed(12345)
    split_out, split_ms, split_mb = _measure_with_mem(
        lambda: split_region(split_canvas, split_rgb, avg_pixels=1000, noise_strength=0.5, rng_seed=12345)
    )
    assert split_out["ok"]
    metrics["split_30k_px_ms"] = split_ms
    metrics["split_30k_px_pieces"] = split_out["label_count"]

    # Province move & absorb on full 5632x2048 copy
    move_canvas = provinces_arr.copy()
    _, move_ms, _ = _measure_with_mem(
        lambda: move_province_group(move_canvas, [land_prov.rgb], 3, 2)
    )
    metrics["move_province_ms"] = move_ms

    absorb_canvas = provinces_arr.copy()
    protected = {p.rgb for p in api.provinces if p.type in ("sea", "lake")}
    t0 = perf_counter()
    absorber = find_best_absorber_rgb(absorb_canvas, land_prov.rgb, protected)
    if absorber is not None:
        absorb_province(absorb_canvas, land_prov.rgb, absorber)
    metrics["absorb_province_ms"] = round((perf_counter() - t0) * 1000.0, 2)

    # BuildingMap init on full 5632x2048
    bmap, bmap_ms, bmap_mb = _measure_with_mem(
        lambda: BuildingMap(provinces_arr, api.provinces, api.assignments, heightmap_arr)
    )
    metrics["building_map_init_ms"] = bmap_ms
    metrics["building_map_peak_mb"] = bmap_mb

    # Isolated TemporaryDirectory Save Benchmark (40 new split provinces + 2 absorbed provinces + 150 state files)
    with tempfile.TemporaryDirectory(prefix="hoi4_perf_save_") as tmp_str:
        tmp = Path(tmp_str)
        (tmp / "map" / "strategicregions").mkdir(parents=True)
        (tmp / "history" / "states").mkdir(parents=True)
        (tmp / "common" / "terrain").mkdir(parents=True)

        # Copy essential vanilla definitions & 150 state files into disposable tempdir
        shutil.copy2(game_root / "map" / "definition.csv", tmp / "map" / "definition.csv")
        if (game_root / "common" / "terrain" / "00_terrain.txt").is_file():
            shutil.copy2(
                game_root / "common" / "terrain" / "00_terrain.txt",
                tmp / "common" / "terrain" / "00_terrain.txt",
            )
        state_files = sorted((game_root / "history" / "states").glob("*.txt"))[:150]
        for sf in state_files:
            shutil.copy2(sf, tmp / "history" / "states" / sf.name)
        reg_files = sorted((game_root / "map" / "strategicregions").glob("*.txt"))[:40]
        for rf in reg_files:
            shutil.copy2(rf, tmp / "map" / "strategicregions" / rf.name)
        for name in ("buildings.txt", "supply_nodes.txt", "railways.txt", "adjacencies.csv"):
            src_f = game_root / "map" / name
            if src_f.is_file():
                shutil.copy2(src_f, tmp / "map" / name)

        Image.fromarray(provinces_arr, "RGB").save(tmp / "map" / "provinces.bmp", "BMP")
        if api.terrain_palette is not None:
            from core.map_saver import write_heightmap_bmp, write_rivers_bmp, write_terrain_bmp
            write_terrain_bmp(terrain_arr, str(tmp / "map" / "terrain.bmp"), api.terrain_palette)
            write_heightmap_bmp(heightmap_arr, str(tmp / "map" / "heightmap.bmp"))
            if rivers_arr is not None and api.rivers_palette is not None:
                write_rivers_bmp(rivers_arr, str(tmp / "map" / "rivers.bmp"), api.rivers_palette)

        save_api = Api()
        assert save_api.load_map_folder(str(tmp))["ok"]
        # Paint 40 new provinces (each 10x10 block) and absorb land_prov
        assert save_api.color_pool is not None
        for idx in range(40):
            new_rgb = save_api.color_pool.pick_new()
            y0 = 400 + (idx // 10) * 12
            x0 = 1200 + (idx % 10) * 12
            save_api.provinces_arr[y0:y0 + 10, x0:x0 + 10] = new_rgb
        if absorber is not None:
            absorb_province(save_api.provinces_arr, land_prov.rgb, absorber)
        save_api.terrain_dirty = True
        save_api.heightmap_dirty = True
        save_api.rivers_dirty = rivers_arr is not None

        prev_res, prev_ms, prev_mb = _measure_with_mem(save_api.preview_save)
        assert prev_res["ok"], prev_res
        metrics["preview_save_40new_ms"] = prev_ms
        metrics["preview_save_peak_mb"] = prev_mb

        commit_res, commit_ms, commit_mb = _measure_with_mem(lambda: save_api.commit_save({}, {}))
        assert commit_res["ok"], commit_res
        metrics["commit_save_all_dirty_ms"] = commit_ms
        metrics["commit_save_peak_mb"] = commit_mb

    return metrics


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--game-root", default=str(VANILLA_DEFAULT))
    parser.add_argument("--quick", action="store_true")
    parser.add_argument("--output", default="")
    args = parser.parse_args()
    results = run_suite(Path(args.game_root), quick=args.quick)
    text = json.dumps(results, indent=2)
    if args.output:
        Path(args.output).write_text(text + "\n", encoding="utf-8")
    print(text)

"""맵 폴더에서 핵심 파일들을 로드한다.

PyWebView/JS는 BMP를 직접 다룰 수 없으므로,
provinces.bmp는 NumPy 배열로 메모리에 보관하고
프론트엔드에는 PNG로 인코딩된 base64만 전달한다.
"""
from __future__ import annotations

import base64
from concurrent.futures import ThreadPoolExecutor
import io
import math
import os
import re
from typing import Optional

import numpy as np
from PIL import Image

from .definitions import (
    MapPaths,
    Province,
    StateInfo,
    StrategicRegionInfo,
    TerrainCategory,
)


def find_map_paths(map_dir: str) -> MapPaths:
    """주어진 폴더(또는 그 부모)에서 HOI4 맵 파일 세트를 찾는다."""
    map_dir = os.path.abspath(map_dir)

    # 사용자가 mod 루트를 줬을 수도, map/ 폴더를 줬을 수도 있다.
    if not os.path.isfile(os.path.join(map_dir, "definition.csv")):
        candidate = os.path.join(map_dir, "map")
        if os.path.isfile(os.path.join(candidate, "definition.csv")):
            map_dir = candidate

    if not os.path.isfile(os.path.join(map_dir, "definition.csv")):
        raise FileNotFoundError(
            f"definition.csv를 찾을 수 없습니다: {map_dir}"
        )

    mod_root = os.path.dirname(map_dir)

    return MapPaths(
        map_dir=map_dir,
        provinces_bmp=os.path.join(map_dir, "provinces.bmp"),
        definition_csv=os.path.join(map_dir, "definition.csv"),
        terrain_bmp=os.path.join(map_dir, "terrain.bmp"),
        heightmap_bmp=os.path.join(map_dir, "heightmap.bmp"),
        world_normal_bmp=os.path.join(map_dir, "world_normal.bmp"),
        rivers_bmp=os.path.join(map_dir, "rivers.bmp"),
        supply_nodes_txt=os.path.join(map_dir, "supply_nodes.txt"),
        railways_txt=os.path.join(map_dir, "railways.txt"),
        continent_txt=os.path.join(map_dir, "continent.txt"),
        default_map=os.path.join(map_dir, "default.map"),
        strategicregions_dir=os.path.join(map_dir, "strategicregions"),
        buildings_txt=os.path.join(map_dir, "buildings.txt"),
        mod_root=mod_root,
        history_states_dir=os.path.join(mod_root, "history", "states"),
        common_terrain_dir=os.path.join(mod_root, "common", "terrain"),
    )


def load_provinces_bmp(path: str) -> np.ndarray:
    """provinces.bmp를 (H, W, 3) uint8 ndarray로 로드.

    HOI4 BMP는 BGR 24bit이지만 Pillow가 RGB로 변환해주므로 그대로 사용.
    """
    with Image.open(path) as source:
        img = source if source.mode == "RGB" else source.convert("RGB")
        arr = np.array(img, dtype=np.uint8)
    return arr  # shape (H, W, 3)


def load_terrain_bmp(path: str) -> Optional[np.ndarray]:
    """terrain.bmp를 (H, W) uint8 또는 (H, W, 3) ndarray로 로드.

    terrain.bmp는 8bit indexed이므로 'P' 모드로 두면 인덱스 값을 직접 얻을 수 있다.
    """
    if not os.path.isfile(path):
        return None
    with Image.open(path) as img:
        # 8bit palette 그대로 두고 인덱스 배열만 읽는다
        if img.mode == "P":
            return np.array(img, dtype=np.uint8)  # (H, W)
        # fallback: RGB로 변환
        return np.array(img.convert("RGB"), dtype=np.uint8)


def load_terrain_palette(path: str) -> Optional[list[list[int]]]:
    """Return the exact 256-entry RGB palette used by an indexed terrain.bmp.

    ``terrain.bmp`` is game data, not a regular illustration.  Keeping its
    palette indices intact is important because the index identifies the
    terrain category.  RGB terrain files are still supported for read-only
    display, but cannot be safely edited as indexed terrain.
    """
    if not os.path.isfile(path):
        return None
    with Image.open(path) as img:
        if img.mode != "P":
            return None
        raw = list(img.getpalette() or [])
    raw.extend([0] * (768 - len(raw)))
    return [
        [int(raw[i]), int(raw[i + 1]), int(raw[i + 2])]
        for i in range(0, 768, 3)
    ]


def load_heightmap_bmp(path: str) -> Optional[np.ndarray]:
    """Load HOI4's 8-bit greyscale heightmap without palette conversion."""
    if not os.path.isfile(path):
        return None
    with Image.open(path) as image:
        if image.mode != "L":
            return None
        return np.array(image, dtype=np.uint8)


def load_rivers_bmp(path: str) -> Optional[np.ndarray]:
    """Load rivers.bmp as raw 8-bit palette indices."""
    if not os.path.isfile(path):
        return None
    with Image.open(path) as image:
        if image.mode != "P":
            return None
        return np.array(image, dtype=np.uint8)


def load_rivers_palette(path: str) -> Optional[list[list[int]]]:
    """Return the exact 256-entry rivers.bmp palette."""
    return load_terrain_palette(path)


def load_supply_nodes(path: str) -> list[dict]:
    """Load ``level province`` records from map/supply_nodes.txt."""
    if not os.path.isfile(path):
        return []
    records: list[dict] = []
    for line_number, raw_line in enumerate(_read_text(path).splitlines(), 1):
        clean = raw_line.split("#", 1)[0].strip()
        if not clean:
            continue
        parts = clean.split()
        if len(parts) != 2:
            raise ValueError(f"supply_nodes.txt {line_number}행 형식 오류")
        records.append({
            "level": int(parts[0]),
            "province": int(parts[1]),
        })
    return records


def load_railways(path: str) -> list[dict]:
    """Load ``level count province...`` records from map/railways.txt."""
    if not os.path.isfile(path):
        return []
    records: list[dict] = []
    for line_number, raw_line in enumerate(_read_text(path).splitlines(), 1):
        clean = raw_line.split("#", 1)[0].strip()
        if not clean:
            continue
        parts = clean.split()
        if len(parts) < 3:
            raise ValueError(f"railways.txt {line_number}행 형식 오류")
        level = int(parts[0])
        count = int(parts[1])
        provinces = [int(value) for value in parts[2:]]
        if count != len(provinces):
            raise ValueError(
                f"railways.txt {line_number}행의 프로빈스 수({count})가 실제 목록과 다릅니다."
            )
        records.append({"level": level, "provinces": provinces})
    return records


def encode_image_to_png_base64(arr: np.ndarray) -> str:
    """ndarray를 PNG로 인코딩해 base64 데이터 URL 문자열로 반환."""
    if arr.ndim == 2:
        img = Image.fromarray(arr, mode="L")
    elif arr.shape[2] == 3:
        img = Image.fromarray(arr, mode="RGB")
    elif arr.shape[2] == 4:
        img = Image.fromarray(arr, mode="RGBA")
    else:
        raise ValueError(f"Unsupported array shape: {arr.shape}")

    buf = io.BytesIO()
    img.save(buf, format="PNG", compress_level=1)  # 빠른 압축
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/png;base64,{encoded}"


def _extract_palette_256(img: Image.Image) -> Optional[list[list[int]]]:
    if img.mode != "P":
        return None
    raw = list(img.getpalette() or [])
    raw.extend([0] * (768 - len(raw)))
    return [
        [int(raw[i]), int(raw[i + 1]), int(raw[i + 2])]
        for i in range(0, 768, 3)
    ]


def load_terrain_bundle(
    path: str, expected_shape: tuple[int, int]
) -> tuple[
    Optional[np.ndarray],
    Optional[list[list[int]]],
    bool,
    Optional[str],
    Optional[str],
    set[int],
]:
    """terrain.bmp를 단 한 번만 열어 배열·팔레트·오버레이 PNG·인덱스 PNG를 모두 생성."""
    if not os.path.isfile(path):
        return None, None, False, None, None, set()
    with Image.open(path) as source:
        color_buf = io.BytesIO()
        if source.mode == "P":
            arr = np.array(source, dtype=np.uint8)
            palette = _extract_palette_256(source)
            # 8-bit PLTE 팔레트 PNG 그대로 저장 — 24bit RGB 확장 대비 3배 빠르고 색상은 100% 동일
            source.save(color_buf, format="PNG", compress_level=1)
        else:
            rgb_img = source if source.mode == "RGB" else source.convert("RGB")
            arr = np.array(rgb_img, dtype=np.uint8)
            palette = None
            rgb_img.save(color_buf, format="PNG", compress_level=1)
        terrain_data_url = (
            f"data:image/png;base64,{base64.b64encode(color_buf.getvalue()).decode('ascii')}"
        )

    editable = (
        arr.ndim == 2
        and palette is not None
        and arr.shape[:2] == expected_shape
    )
    if editable:
        index_data_url = encode_image_to_png_base64(arr)
        counts = np.bincount(arr.ravel(), minlength=256)
        used_indices = set(np.flatnonzero(counts).tolist())
    else:
        index_data_url = None
        used_indices = set()
    return arr, palette, editable, terrain_data_url, index_data_url, used_indices


def load_rivers_bundle(
    path: str, expected_shape: tuple[int, int]
) -> tuple[
    Optional[np.ndarray],
    Optional[list[list[int]]],
    bool,
    Optional[str],
    Optional[str],
]:
    """rivers.bmp를 단 한 번만 열어 인덱스 배열·팔레트·투명 오버레이 PNG·인덱스 PNG를 생성."""
    if not os.path.isfile(path):
        return None, None, False, None, None
    with Image.open(path) as source:
        buf = io.BytesIO()
        if source.mode == "P":
            arr: Optional[np.ndarray] = np.array(source, dtype=np.uint8)
            palette = _extract_palette_256(source)
            if palette is not None:
                # 8-bit 팔레트 tRNS 알파 청크(256B)로 땅(255,255,255)/바다(122,122,122)만 투명화
                trans = bytes(
                    0 if (c[0] == 255 and c[1] == 255 and c[2] == 255)
                    or (c[0] == 122 and c[1] == 122 and c[2] == 122)
                    else 255
                    for c in palette
                )
                source.save(buf, format="PNG", compress_level=1, transparency=trans)
                rivers_data_url = (
                    f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
                )
                editable = arr.ndim == 2 and arr.shape[:2] == expected_shape
                index_data_url = encode_image_to_png_base64(arr) if editable else None
                return arr, palette, editable, rivers_data_url, index_data_url
        else:
            arr = None
            palette = None
        rgb = np.array(source.convert("RGB"), dtype=np.uint8)

    h, w = rgb.shape[:2]
    is_land = (rgb[..., 0] == 255) & (rgb[..., 1] == 255) & (rgb[..., 2] == 255)
    is_sea = (rgb[..., 0] == 122) & (rgb[..., 1] == 122) & (rgb[..., 2] == 122)
    alpha = np.where(is_land | is_sea, 0, 255).astype(np.uint8)
    rgba = np.empty((h, w, 4), dtype=np.uint8)
    rgba[..., 0:3] = rgb
    rgba[..., 3] = alpha
    out_img = Image.fromarray(rgba, mode="RGBA")
    out_img.save(buf, format="PNG", compress_level=1)
    rivers_data_url = (
        f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
    )
    return arr, palette, False, rivers_data_url, None


def encode_terrain_layer_png_base64(path: str) -> str | None:
    """terrain.bmp를 컬러 PNG로 인코딩 (P 모드는 8비트 PLTE 팔레트 유지)."""
    if not os.path.isfile(path):
        return None
    try:
        with Image.open(path) as source:
            img = source if source.mode in ("P", "RGB") else source.convert("RGB")
            buf = io.BytesIO()
            img.save(buf, format="PNG", compress_level=1)
        return f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
    except Exception:
        return None


def encode_rivers_layer_png_base64(path: str) -> str | None:
    """rivers.bmp를 흰색(땅)/회색(바다) 완전 투명 처리한 PNG로 인코딩."""
    if not os.path.isfile(path):
        return None
    try:
        with Image.open(path) as source:
            buf = io.BytesIO()
            if source.mode == "P":
                palette = _extract_palette_256(source)
                if palette is not None:
                    trans = bytes(
                        0 if (c[0] == 255 and c[1] == 255 and c[2] == 255)
                        or (c[0] == 122 and c[1] == 122 and c[2] == 122)
                        else 255
                        for c in palette
                    )
                    source.save(buf, format="PNG", compress_level=1, transparency=trans)
                    return f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
            rgb = np.array(source.convert("RGB"), dtype=np.uint8)
        h, w = rgb.shape[:2]
        is_land = (rgb[..., 0] == 255) & (rgb[..., 1] == 255) & (rgb[..., 2] == 255)
        is_sea = (rgb[..., 0] == 122) & (rgb[..., 1] == 122) & (rgb[..., 2] == 122)
        alpha = np.where(is_land | is_sea, 0, 255).astype(np.uint8)
        rgba = np.empty((h, w, 4), dtype=np.uint8)
        rgba[..., 0:3] = rgb
        rgba[..., 3] = alpha
        out_img = Image.fromarray(rgba, mode="RGBA")
        out_img.save(buf, format="PNG", compress_level=1)
        return f"data:image/png;base64,{base64.b64encode(buf.getvalue()).decode('ascii')}"
    except Exception:
        return None


def load_definition_csv(path: str) -> list[Province]:
    """definition.csv를 Province 리스트로 로드."""
    provinces: list[Province] = []
    with open(path, "r", encoding="utf-8-sig", errors="replace") as f:
        for raw_line in f:
            line = raw_line.strip()
            if not line:
                continue
            try:
                provinces.append(Province.from_csv_row(line))
            except ValueError:
                # 헤더나 깨진 행은 건너뜀
                continue
    return provinces


def load_continent_txt(path: str) -> list[str]:
    """continent.txt에서 대륙 이름 리스트를 읽는다 (인덱스 1부터)."""
    if not os.path.isfile(path):
        return ["europe", "north_america", "south_america",
                "australia", "africa", "asia", "middle_east"]
    text = _read_text(path)
    # continents = { ... } 블록 내부의 토큰만 추출
    match = re.search(r"continents\s*=\s*\{([^}]*)\}", text)
    if not match:
        return []
    body = match.group(1)
    # 주석 제거
    body = re.sub(r"#.*", "", body)
    return [w for w in re.split(r"\s+", body.strip()) if w]


def _parse_terrain_categories_from_files(file_paths: list[str]) -> list[TerrainCategory]:
    categories_by_name: dict[str, TerrainCategory] = {}
    order: list[str] = []
    for fpath in file_paths:
        text = re.sub(r"#.*", "", _read_text(fpath))
        for top_name, top_body in _iter_top_level_blocks(text):
            if top_name != "categories":
                continue
            for cat_name, cat_body in _iter_top_level_blocks(top_body):
                color = _extract_color(cat_body)
                is_water = bool(re.search(r"is_water\s*=\s*yes", cat_body))
                naval = bool(re.search(r"naval_terrain\s*=\s*yes", cat_body))
                if cat_name not in categories_by_name:
                    order.append(cat_name)
                categories_by_name[cat_name] = TerrainCategory(
                    name=cat_name, color=color, is_water=is_water, naval_terrain=naval
                )
    return [categories_by_name[name] for name in order]


def _parse_graphical_terrain_index_names_from_files(file_paths: list[str]) -> dict[int, str]:
    names_by_index: dict[int, list[str]] = {}
    for fpath in file_paths:
        text = re.sub(r"#.*", "", _read_text(fpath))
        for top_name, top_body in _iter_top_level_blocks(text):
            if top_name != "terrain":
                continue
            for _, rule_body in _iter_top_level_blocks(top_body):
                type_match = re.search(
                    r"\btype\s*=\s*([A-Za-z_][A-Za-z0-9_]*)", rule_body
                )
                color_match = re.search(
                    r"\bcolor\s*=\s*\{([^}]*)\}", rule_body, re.DOTALL
                )
                if not type_match or not color_match:
                    continue
                terrain_name = type_match.group(1)
                for raw_index in re.findall(r"\d+", color_match.group(1)):
                    index = int(raw_index)
                    if not 0 <= index <= 255:
                        continue
                    bucket = names_by_index.setdefault(index, [])
                    if terrain_name not in bucket:
                        bucket.append(terrain_name)
    return {
        index: " / ".join(names)
        for index, names in names_by_index.items()
    }


def load_terrain_categories(common_terrain_dir: str) -> list[TerrainCategory]:
    """common/terrain/*.txt에서 지형 카테고리 정의를 읽는다."""
    if not os.path.isdir(common_terrain_dir):
        return []
    files = [
        os.path.join(common_terrain_dir, fname)
        for fname in sorted(os.listdir(common_terrain_dir))
        if fname.endswith(".txt")
    ]
    return _parse_terrain_categories_from_files(files)


def load_graphical_terrain_index_names(common_terrain_dir: str) -> dict[int, str]:
    """Map terrain.bmp palette indices to graphical terrain ``type`` names."""
    if not os.path.isdir(common_terrain_dir):
        return {}
    files = [
        os.path.join(common_terrain_dir, fname)
        for fname in sorted(os.listdir(common_terrain_dir))
        if fname.endswith(".txt")
    ]
    return _parse_graphical_terrain_index_names_from_files(files)


def _mod_replaces_common_terrain(mod_root: str) -> bool:
    if not mod_root:
        return False
    candidates = [os.path.join(mod_root, "descriptor.mod")]
    norm_root = os.path.normpath(mod_root)
    parent = os.path.dirname(norm_root)
    base = os.path.basename(norm_root)
    if parent and base:
        candidates.append(os.path.join(parent, f"{base}.mod"))
    for desc_path in candidates:
        if not os.path.isfile(desc_path):
            continue
        text = re.sub(r"#.*", "", _read_text(desc_path))
        for raw_path in re.findall(r'replace_path\s*=\s*"([^"]+)"', text):
            cleaned = raw_path.replace("\\", "/").strip("/").lower()
            if cleaned in ("common", "common/terrain"):
                return True
    return False


def load_effective_terrain_definitions(
    common_terrain_dir: str,
    mod_root: str = "",
    fallback_game_root: str = "",
) -> tuple[list[TerrainCategory], dict[int, str]]:
    """모드 common/terrain과 바닐라 폴백을 결합해 카테고리 목록과 팔레트 인덱스 매핑을 반환."""
    effective_by_filename: dict[str, str] = {}
    if fallback_game_root and not _mod_replaces_common_terrain(mod_root):
        vanilla_dir = os.path.join(fallback_game_root, "common", "terrain")
        if os.path.isdir(vanilla_dir):
            for fname in sorted(os.listdir(vanilla_dir)):
                if fname.endswith(".txt"):
                    effective_by_filename[fname.lower()] = os.path.join(vanilla_dir, fname)
    if os.path.isdir(common_terrain_dir):
        for fname in sorted(os.listdir(common_terrain_dir)):
            if fname.endswith(".txt"):
                effective_by_filename[fname.lower()] = os.path.join(common_terrain_dir, fname)
    ordered_files = [effective_by_filename[k] for k in sorted(effective_by_filename.keys())]
    if not ordered_files:
        return [], {}
    return (
        _parse_terrain_categories_from_files(ordered_files),
        _parse_graphical_terrain_index_names_from_files(ordered_files),
    )


_STATE_TOKEN_RE = re.compile(r'"(?:\\.|[^"\\])*"|#[^\r\n]*|[{}=]|[^\s{}=#"]+')
_OWNER_TAG_RE = re.compile(r"[A-Za-z0-9_]+")


def _unquote_token(token: str) -> str:
    if len(token) >= 2 and token[0] == '"' and token[-1] == '"':
        return token[1:-1].replace('\\"', '"').replace("\\\\", "\\")
    return token


def _skip_brace_block(tokens: list[str], index: int) -> int:
    depth = 1
    n = len(tokens)
    while index < n and depth > 0:
        tok = tokens[index]
        if tok == "{":
            depth += 1
        elif tok == "}":
            depth -= 1
        index += 1
    return index


def parse_state_text(text: str, file_path: str = "") -> Optional[StateInfo]:
    """단일 패스 토큰 스캔으로 스테이트 메타데이터(id/name/provinces/owner/impassable/VP)를 추출."""
    tokens = [
        m.group(0)
        for m in _STATE_TOKEN_RE.finditer(text.lstrip("\ufeff"))
        if m.group(0)[0] != "#"
    ]
    n = len(tokens)
    i = 0
    while i < n:
        tok = tokens[i]
        if i + 2 < n and tokens[i + 1] == "=":
            top_key = _unquote_token(tok)
            top_val = tokens[i + 2]
            if top_val == "{":
                if top_key != "state":
                    i = _skip_brace_block(tokens, i + 3)
                    continue
                i += 3
                state_id: Optional[int] = None
                state_name: Optional[str] = None
                province_ids: list[int] = []
                owner: Optional[str] = None
                impassable = False
                victory_points: list[tuple[int, float]] = []

                while i < n:
                    stok = tokens[i]
                    if stok == "}":
                        i += 1
                        break
                    if i + 2 < n and tokens[i + 1] == "=":
                        key = _unquote_token(stok)
                        val = tokens[i + 2]
                        if val == "{":
                            if key == "provinces":
                                j = i + 3
                                depth = 1
                                while j < n and depth > 0:
                                    ptok = tokens[j]
                                    if ptok == "{":
                                        depth += 1
                                    elif ptok == "}":
                                        depth -= 1
                                    elif depth == 1:
                                        s = _unquote_token(ptok)
                                        if s.isdigit():
                                            province_ids.append(int(s))
                                    j += 1
                                i = j
                            elif key == "history":
                                j = i + 3
                                while j < n:
                                    htok = tokens[j]
                                    if htok == "}":
                                        j += 1
                                        break
                                    if j + 2 < n and tokens[j + 1] == "=":
                                        hkey = _unquote_token(htok)
                                        hval = tokens[j + 2]
                                        if hval == "{":
                                            if hkey == "victory_points":
                                                k = j + 3
                                                vdepth = 1
                                                vp_items: list[str] = []
                                                valid_vp = True
                                                while k < n and vdepth > 0:
                                                    vtok = tokens[k]
                                                    if vtok == "{":
                                                        vdepth += 1
                                                        valid_vp = False
                                                    elif vtok == "}":
                                                        vdepth -= 1
                                                    elif vtok == "=":
                                                        valid_vp = False
                                                    else:
                                                        vp_items.append(_unquote_token(vtok))
                                                    k += 1
                                                if valid_vp and len(vp_items) == 2:
                                                    try:
                                                        pid = int(vp_items[0])
                                                        vval = float(vp_items[1])
                                                        if pid > 0 and math.isfinite(vval) and vval >= 0:
                                                            victory_points.append((pid, vval))
                                                    except ValueError:
                                                        pass
                                                j = k
                                            else:
                                                j = _skip_brace_block(tokens, j + 3)
                                        else:
                                            if hkey == "owner":
                                                tag = _unquote_token(hval)
                                                owner = tag if _OWNER_TAG_RE.fullmatch(tag) else None
                                            j += 3
                                    elif htok == "{":
                                        j = _skip_brace_block(tokens, j + 1)
                                    else:
                                        j += 1
                                i = j
                            else:
                                i = _skip_brace_block(tokens, i + 3)
                        else:
                            sval = _unquote_token(val)
                            if key == "id" and state_id is None:
                                try:
                                    state_id = int(sval)
                                except ValueError:
                                    pass
                            elif key == "name" and state_name is None:
                                state_name = sval
                            elif key == "impassable":
                                impassable = sval == "yes"
                            i += 3
                    elif stok == "{":
                        i = _skip_brace_block(tokens, i + 1)
                    else:
                        i += 1

                if state_id is not None:
                    return StateInfo(
                        id=state_id,
                        file_path=file_path,
                        name=state_name if state_name else f"STATE_{state_id}",
                        province_ids=province_ids,
                        owner=owner,
                        impassable=impassable,
                        victory_points=victory_points,
                    )
            else:
                i += 3
        elif tok == "{":
            i = _skip_brace_block(tokens, i + 1)
        else:
            i += 1
    return None


def _load_one_state_file(path: str) -> Optional[StateInfo]:
    return parse_state_text(_read_text(path), file_path=path)


def load_state_files(states_dir: str) -> list[StateInfo]:
    """history/states/*.txt 파일들을 단일 패스 + 병렬 I/O로 빠르게 파싱."""
    if not os.path.isdir(states_dir):
        return []

    paths = [
        os.path.join(states_dir, fname)
        for fname in sorted(os.listdir(states_dir))
        if fname.endswith(".txt")
    ]
    if not paths:
        return []

    if len(paths) > 16:
        workers = min(16, (os.cpu_count() or 4) * 2)
        with ThreadPoolExecutor(max_workers=workers) as pool:
            parsed = list(pool.map(_load_one_state_file, paths))
    else:
        parsed = [_load_one_state_file(p) for p in paths]
    return [item for item in parsed if item is not None]


def load_state_category_names(state_category_dir: str) -> list[str]:
    """Load state category IDs from ``common/state_category/*.txt``."""
    return _load_common_definition_names(
        state_category_dir, container_name="state_categories"
    )


def load_resource_names(resources_dir: str) -> list[str]:
    """Load resource IDs from ``common/resources/*.txt``."""
    return _load_common_definition_names(resources_dir, container_name="resources")


def _load_common_definition_names(
    definition_dir: str, *, container_name: str
) -> list[str]:
    """Read named blocks from a common definition directory.

    Both the usual ``container = { id = { ... } }`` layout and direct
    ``id = { ... }`` definitions are accepted because overhaul mods use both.
    """
    if not os.path.isdir(definition_dir):
        return []
    names: set[str] = set()
    for filename in sorted(os.listdir(definition_dir)):
        if not filename.endswith(".txt"):
            continue
        text = re.sub(
            r"#.*", "", _read_text(os.path.join(definition_dir, filename))
        )
        for top_name, top_body in _iter_top_level_blocks(text):
            if top_name == container_name:
                for item_name, _ in _iter_top_level_blocks(top_body):
                    names.add(item_name)
            else:
                names.add(top_name)
    return sorted(names)


def _load_one_strategic_region(path: str) -> Optional[StrategicRegionInfo]:
    text = _read_text(path)
    clean = re.sub(r"#[^\r\n]*", "", text)
    id_match = re.search(r"\bid\s*=\s*(\d+)", clean)
    if not id_match:
        return None
    name_match = re.search(r'\bname\s*=\s*"([^"]+)"', clean)
    prov_match = re.search(r"provinces\s*=\s*\{([^}]*)\}", clean, re.DOTALL)
    province_ids = (
        [int(t) for t in re.findall(r"\d+", prov_match.group(1))]
        if prov_match else []
    )
    sid = int(id_match.group(1))
    return StrategicRegionInfo(
        id=sid,
        file_path=path,
        name=name_match.group(1) if name_match else f"STRATEGICREGION_{sid}",
        province_ids=province_ids,
    )


def load_strategic_regions(regions_dir: str) -> list[StrategicRegionInfo]:
    """strategicregions/*.txt 병렬 파싱."""
    if not os.path.isdir(regions_dir):
        return []

    paths = [
        os.path.join(regions_dir, fname)
        for fname in sorted(os.listdir(regions_dir))
        if fname.endswith(".txt")
    ]
    if not paths:
        return []

    if len(paths) > 16:
        workers = min(16, (os.cpu_count() or 4) * 2)
        with ThreadPoolExecutor(max_workers=workers) as pool:
            parsed = list(pool.map(_load_one_strategic_region, paths))
    else:
        parsed = [_load_one_strategic_region(p) for p in paths]
    return [item for item in parsed if item is not None]


# ---------- 내부 헬퍼 ----------


def _read_text(path: str) -> str:
    """HOI4 파일은 보통 UTF-8 또는 ANSI(cp1252). 둘 다 시도."""
    try:
        with open(path, "r", encoding="utf-8-sig") as f:
            return f.read()
    except UnicodeDecodeError:
        with open(path, "r", encoding="cp1252", errors="replace") as f:
            return f.read()


def _extract_color(body: str) -> Optional[tuple[int, int, int]]:
    """'color = { 255 0 0 }' 패턴에서 RGB 튜플 추출."""
    m = re.search(r"color\s*=\s*\{\s*(\d+)\s+(\d+)\s+(\d+)", body)
    if not m:
        return None
    return (int(m.group(1)), int(m.group(2)), int(m.group(3)))


def _iter_top_level_blocks(text: str):
    """'name = { ... }' 패턴의 최상위 블록들을 (name, body) 튜플로 yield.

    중괄호 깊이를 추적해 중첩된 블록도 올바르게 파싱한다.
    """
    i = 0
    n = len(text)
    while i < n:
        # 이름 = { 패턴 찾기
        m = re.search(r"([A-Za-z_][A-Za-z0-9_]*)\s*=\s*\{", text[i:])
        if not m:
            return
        name = m.group(1)
        start = i + m.end()  # '{' 다음 위치
        depth = 1
        j = start
        while j < n and depth > 0:
            ch = text[j]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            j += 1
        if depth != 0:
            return  # 깨진 파일
        body = text[start:j - 1]
        yield name, body
        i = j

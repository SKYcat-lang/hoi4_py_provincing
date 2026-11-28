"""HOI4 맵 검증 도구.

세 가지 대표 버그 검사:
  1. X-crossing: 2x2 윈도우에 4가지 다른 라벨이 만나는 점 (xcrossing.py에 별도 구현됨)
  2. One-pixel province: provinces.bmp에서 같은 RGB가 단 1픽셀만 있는 경우
  3. rivers.bmp 팔레트 검증 + 자동 교정
"""
from __future__ import annotations

import io
import os
from collections import Counter
from typing import Optional

import numpy as np
from PIL import Image

from .province_analyzer import rgb_to_int


# ---------- 연결 컴포넌트 분석 (One-pixel + Exclave) ----------

def _union_find_runs(arr: np.ndarray):
    """스캔라인 수평 런(Run-Length) 기반 4-방향 연결 컴포넌트 분석.

    1,153만 픽셀 파이썬 BFS 대신 약 45만 개의 수평 런에 대해 투-포인터 병합을 수행한다.
    """
    h, w = arr.shape[:2]
    packed = rgb_to_int(arr)

    starts = np.ones((h, w), dtype=bool)
    if w > 1:
        starts[:, 1:] = packed[:, 1:] != packed[:, :-1]
    offsets = np.flatnonzero(starts)
    n_runs = int(offsets.size)
    if n_runs == 0:
        return None

    lengths_np = np.diff(np.append(offsets, h * w))
    rows_np, cols_np = np.divmod(offsets, w)
    end_cols_np = cols_np + lengths_np
    colors_np = packed.ravel()[offsets]
    row_first = np.searchsorted(rows_np, np.arange(h + 1)).tolist()

    cols = cols_np.tolist()
    ends = end_cols_np.tolist()
    colors = colors_np.tolist()
    comp_size = lengths_np.tolist()
    parent = list(range(n_runs))

    for y in range(h - 1):
        i = row_first[y]
        r1 = row_first[y + 1]
        j = r1
        r2 = row_first[y + 2]
        while i < r1 and j < r2:
            if colors[i] == colors[j]:
                # Path-halving find + union
                ra = i
                while parent[ra] != ra:
                    parent[ra] = parent[parent[ra]]
                    ra = parent[ra]
                rb = j
                while parent[rb] != rb:
                    parent[rb] = parent[parent[rb]]
                    rb = parent[rb]
                if ra != rb:
                    if ra < rb:
                        parent[rb] = ra
                        comp_size[ra] += comp_size[rb]
                    else:
                        parent[ra] = rb
                        comp_size[rb] += comp_size[ra]
            ei = ends[i]
            ej = ends[j]
            if ei < ej:
                i += 1
            elif ej < ei:
                j += 1
            else:
                i += 1
                j += 1

    # Flatten all parents to canonical roots in a single forward pass (since root <= idx)
    for idx in range(n_runs):
        p = parent[idx]
        if p != idx:
            parent[idx] = parent[p]

    return rows_np.tolist(), cols, ends, colors, parent, comp_size


def find_one_pixel_provinces(
    arr: np.ndarray,
    max_results: int = 1000,
) -> list[tuple[int, int, tuple[int, int, int]]]:
    """크기 1짜리 connected component를 모두 찾는다.

    4-방향 이웃 중 같은 RGB가 단 하나도 없는 고립 픽셀과 동치이므로,
    전체 BFS 없이 벡터 비교 한 번으로 검출한다.

    반환: [(x, y, (r, g, b)), ...]
    """
    if arr.ndim != 3 or arr.shape[2] != 3 or max_results <= 0:
        return []
    h, w = arr.shape[:2]
    if h == 0 or w == 0:
        return []

    packed = rgb_to_int(arr)
    isolated = np.ones((h, w), dtype=bool)
    if w > 1:
        same_h = packed[:, :-1] == packed[:, 1:]
        isolated[:, :-1] &= ~same_h
        isolated[:, 1:] &= ~same_h
    if h > 1:
        same_v = packed[:-1, :] == packed[1:, :]
        isolated[:-1, :] &= ~same_v
        isolated[1:, :] &= ~same_v

    ys, xs = np.where(isolated)
    if xs.size == 0:
        return []
    if xs.size > max_results:
        xs = xs[:max_results]
        ys = ys[:max_results]

    rgbs = arr[ys, xs].tolist()
    xs_l = xs.tolist()
    ys_l = ys.tolist()
    return [
        (xs_l[i], ys_l[i], (rgbs[i][0], rgbs[i][1], rgbs[i][2]))
        for i in range(len(xs_l))
    ]


def find_exclaves(
    arr: np.ndarray,
    max_results: int = 2000,
) -> list[dict]:
    """월경지(exclave) 검출.

    같은 RGB가 분리된 2개 이상의 connected component로 존재하면,
    그 RGB의 가장 큰 컴포넌트만 본체로 두고 나머지를 모두 월경지로 본다.
    """
    if arr.ndim != 3 or arr.shape[2] != 3 or max_results <= 0:
        return []
    run_info = _union_find_runs(arr)
    if run_info is None:
        return []
    rows, cols, ends, colors, parent, comp_size = run_info
    n_runs = len(parent)

    # 각 색상(0 = (0,0,0) 제외)별 고유 루트 컴포넌트 수집 (행 스캔 순서 보존)
    roots_by_color: dict[int, list[int]] = {}
    for idx in range(n_runs):
        if parent[idx] != idx:
            continue
        col_int = colors[idx]
        if col_int == 0:
            continue
        bucket = roots_by_color.get(col_int)
        if bucket is None:
            roots_by_color[col_int] = [idx]
        else:
            bucket.append(idx)

    # 2개 이상의 컴포넌트로 나뉜 색상의 비-최대 루트만 월경지 대상
    ordered_exclaves: list[tuple[int, int]] = []  # (color_int, root_id)
    exclave_root_set: set[int] = set()
    for col_int, rlist in roots_by_color.items():
        if len(rlist) < 2:
            continue
        rlist_sorted = sorted(rlist, key=lambda r: comp_size[r], reverse=True)
        for ex_root in rlist_sorted[1:]:
            ordered_exclaves.append((col_int, ex_root))
            exclave_root_set.add(ex_root)

    if not exclave_root_set:
        return []

    # 월경지 루트에 속하는 런만 역인덱싱 (전체 맵 재스캔 제거)
    runs_of_root: dict[int, list[int]] = {r: [] for r in exclave_root_set}
    for idx in range(n_runs):
        rt = parent[idx]
        if rt in exclave_root_set:
            runs_of_root[rt].append(idx)

    results: list[dict] = []
    total_pixels = 0
    for col_int, ex_root in ordered_exclaves:
        rgb = [(col_int >> 16) & 0xFF, (col_int >> 8) & 0xFF, col_int & 0xFF]
        pixels: list[list[int]] = []
        for r_idx in runs_of_root[ex_root]:
            ry = rows[r_idx]
            c0 = cols[r_idx]
            c1 = ends[r_idx]
            remaining = max_results - total_pixels
            span_len = c1 - c0
            if span_len >= remaining:
                pixels.extend([x, ry] for x in range(c0, c0 + remaining))
                total_pixels += remaining
                break
            pixels.extend([x, ry] for x in range(c0, c1))
            total_pixels += span_len
        results.append({
            "rgb": rgb,
            "size": comp_size[ex_root],
            "pixels": pixels,
        })
        if total_pixels >= max_results:
            return results

    return results


# ---------- rivers.bmp 팔레트 검증 ----------

# HOI4 표준 rivers.bmp 팔레트 (인덱스 → RGB)
# 위키 https://hoi4.paradoxwikis.com/Map_modding 기준
RIVERS_STANDARD_PALETTE: dict[int, tuple[int, int, int]] = {
    0: (0, 255, 0),       # river source (녹색)
    1: (255, 0, 0),       # flow-in (빨강)
    2: (255, 252, 0),     # flow-out (노랑)
    3: (0, 225, 255),     # 가장 좁은 강
    4: (0, 200, 255),
    5: (0, 150, 255),
    6: (0, 100, 255),
    7: (0, 0, 255),       # 중간 강
    8: (0, 0, 225),
    9: (0, 0, 200),
    10: (0, 0, 150),
    11: (0, 0, 100),      # 가장 굵은 강
    254: (122, 122, 122), # sea (바다, 회색)
    255: (255, 255, 255), # land (땅, 흰색)
}


def validate_rivers_bmp(path: str, provinces_path: str | None = None) -> dict:
    """rivers.bmp 팔레트 + 메타데이터 종합 검증.

    HOI4가 'Palette in rivers.bmp is probably not correct' 에러를 내는 조건들을
    빠짐없이 검사한다 (위키 https://hoi4.paradoxwikis.com/Map_modding 기준):

      1. 파일 존재
      2. 8-bit indexed (P-mode)
      3. provinces.bmp와 크기 일치 (provinces_path 주어진 경우)
      4. 사용된 인덱스가 모두 표준 팔레트(0~11, 254, 255) 내에 있는지
      5. 사용된 인덱스의 RGB가 표준값과 일치하는지
      6. **표준 인덱스 14개의 RGB가 팔레트에 정확히 정의되어 있는지**
         (사용 안 했어도 팔레트 엔트리 자체가 표준이어야 함 — HOI4가 이걸 가장
          엄격히 체크해서 'palette probably not correct' 에러를 띄움)

    반환: 위 모든 검사 결과 + paletteMatches(전체 OK 여부).
    """
    if not os.path.isfile(path):
        return {"ok": False, "error": f"파일이 없습니다: {path}"}

    try:
        img = Image.open(path)
    except Exception as exc:
        return {"ok": False, "error": f"BMP 로드 실패: {exc}"}

    is_paletted = img.mode == "P"
    used_indices: list[int] = []
    palette_entries: list[dict] = []
    invalid_indices: list[int] = []
    standard_palette_check: list[dict] = []
    standard_palette_complete = True
    palette_matches = True

    # provinces.bmp와 크기 비교
    size_match = None
    provinces_size = None
    if provinces_path and os.path.isfile(provinces_path):
        try:
            with Image.open(provinces_path) as pimg:
                provinces_size = (pimg.size[0], pimg.size[1])
                size_match = (pimg.size == img.size)
                if not size_match:
                    palette_matches = False
        except Exception:
            size_match = None

    if is_paletted:
        arr = np.array(img, dtype=np.uint8)
        unique = np.unique(arr).tolist()
        used_indices = [int(i) for i in unique]
        palette = img.getpalette() or []
        palette_size_bytes = len(palette)

        # 5: 사용된 인덱스의 RGB 일치 검사
        for idx in used_indices:
            current_rgb = (
                int(palette[idx * 3]) if idx * 3 < palette_size_bytes else 0,
                int(palette[idx * 3 + 1]) if idx * 3 + 1 < palette_size_bytes else 0,
                int(palette[idx * 3 + 2]) if idx * 3 + 2 < palette_size_bytes else 0,
            )
            expected = RIVERS_STANDARD_PALETTE.get(idx)
            is_standard = expected is not None and current_rgb == expected
            if expected is None:
                invalid_indices.append(idx)
                palette_matches = False
            elif current_rgb != expected:
                palette_matches = False

            palette_entries.append({
                "index": idx,
                "currentRgb": list(current_rgb),
                "expectedRgb": list(expected) if expected else None,
                "isStandard": is_standard,
            })

        # 6: 표준 인덱스 전체(14개)의 RGB가 팔레트에 정확히 있는지 검사
        # 사용 안 한 인덱스라도 게임이 팔레트 엔트리를 검사하므로 매우 중요.
        for idx, expected in RIVERS_STANDARD_PALETTE.items():
            if idx * 3 + 2 < palette_size_bytes:
                current_rgb = (
                    int(palette[idx * 3]),
                    int(palette[idx * 3 + 1]),
                    int(palette[idx * 3 + 2]),
                )
            else:
                current_rgb = None
            ok_entry = (current_rgb == expected)
            if not ok_entry:
                standard_palette_complete = False
                palette_matches = False
            standard_palette_check.append({
                "index": idx,
                "expectedRgb": list(expected),
                "currentRgb": list(current_rgb) if current_rgb else None,
                "ok": ok_entry,
            })
    else:
        palette_matches = False

    return {
        "ok": True,
        "isPalettedBmp": is_paletted,
        "mode": img.mode,
        "size": [img.size[0], img.size[1]],
        "provincesSize": list(provinces_size) if provinces_size else None,
        "sizeMatch": size_match,
        "usedIndices": used_indices,
        "paletteEntries": palette_entries,
        "invalidIndices": invalid_indices,
        "standardPaletteCheck": standard_palette_check,
        "standardPaletteComplete": standard_palette_complete,
        "paletteMatches": palette_matches,
    }


def fix_rivers_bmp(
    path: str,
    backup: bool = True,
) -> dict:
    """rivers.bmp의 팔레트를 HOI4 표준으로 교정.

    동작:
      1. 현재 BMP를 RGB로 디코딩
      2. 각 픽셀의 RGB를 가장 가까운 표준 팔레트 인덱스로 매핑
      3. 표준 팔레트로 8-bit indexed BMP를 새로 만들어 저장
      4. backup=True면 원본을 .bak로 백업

    반환: { ok, backupPath, replacedPixels, paletteSize, error }
    """
    if not os.path.isfile(path):
        return {"ok": False, "error": f"파일이 없습니다: {path}"}

    try:
        original = Image.open(path)
        rgb = np.array(original.convert("RGB"), dtype=np.uint8)
    except Exception as exc:
        return {"ok": False, "error": f"BMP 로드 실패: {exc}"}

    h, w = rgb.shape[:2]

    # 표준 팔레트 색상 배열
    standard_indices = sorted(RIVERS_STANDARD_PALETTE.keys())
    palette_rgbs = np.array(
        [RIVERS_STANDARD_PALETTE[i] for i in standard_indices],
        dtype=np.int32,
    )

    # 픽셀별로 가장 가까운 표준 팔레트 인덱스 (L2 거리)
    # 청크 처리로 메모리 절약
    flat_rgb = rgb.reshape(-1, 3).astype(np.int32)
    n_pixels = flat_rgb.shape[0]
    out_indices = np.zeros(n_pixels, dtype=np.uint8)

    chunk = 200_000
    replaced = 0
    for start in range(0, n_pixels, chunk):
        end = min(n_pixels, start + chunk)
        block = flat_rgb[start:end]
        # 거리² (chunk × n_palette)
        dx = block[:, 0:1] - palette_rgbs[None, :, 0]
        dy = block[:, 1:2] - palette_rgbs[None, :, 1]
        dz = block[:, 2:3] - palette_rgbs[None, :, 2]
        d2 = dx * dx + dy * dy + dz * dz
        nearest_local = np.argmin(d2, axis=1)
        # local index → 실제 standard_indices 값
        out_indices[start:end] = np.array(
            [standard_indices[i] for i in nearest_local.tolist()],
            dtype=np.uint8,
        )
        # 픽셀이 표준 팔레트와 정확히 일치하지 않았는지 카운트
        chosen_rgbs = palette_rgbs[nearest_local]
        not_exact = np.any(chosen_rgbs != block, axis=1)
        replaced += int(not_exact.sum())

    out_arr = out_indices.reshape(h, w)

    # 백업
    backup_path = None
    if backup:
        backup_path = path + ".bak"
        try:
            with open(path, "rb") as src, open(backup_path, "wb") as dst:
                dst.write(src.read())
        except Exception:
            backup_path = None

    # 새 8-bit indexed BMP 작성
    # 256 엔트리 팔레트 구성 (사용 안 된 인덱스도 0으로 채움)
    flat_palette = [0] * (256 * 3)
    for idx, (r, g, b) in RIVERS_STANDARD_PALETTE.items():
        flat_palette[idx * 3] = r
        flat_palette[idx * 3 + 1] = g
        flat_palette[idx * 3 + 2] = b

    new_img = Image.fromarray(out_arr, mode="P")
    new_img.putpalette(flat_palette)
    try:
        new_img.save(path, format="BMP")
    except Exception as exc:
        return {"ok": False, "error": f"저장 실패: {exc}", "backupPath": backup_path}

    return {
        "ok": True,
        "backupPath": backup_path,
        "replacedPixels": int(replaced),
        "paletteSize": len(RIVERS_STANDARD_PALETTE),
    }

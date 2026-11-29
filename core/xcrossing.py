"""HOI4 path-finding을 위한 X-crossing(2×2 4색) 검사.

X-crossing이란 (x, y) 좌상단으로 한 2×2 윈도우의 네 픽셀이
모두 서로 다른 색인 경우. HOI4는 유닛 이동 알고리즘에서 이 패턴을
허용하지 않으며, 발견 시 'Map invalid X crossing' 에러를 낸다.
"""
from __future__ import annotations

import numpy as np

from .province_analyzer import rgb_to_int


def find_all_xcrossings(arr: np.ndarray, max_results: int = 5000) -> list[tuple[int, int]]:
    """이미지 전체를 스캔해서 X-crossing 좌표 리스트를 반환.

    좌표는 (x, y)로 2×2 윈도우의 좌상단. 즉 검사 대상 픽셀은
    (x, y), (x+1, y), (x, y+1), (x+1, y+1).
    """
    if arr.ndim != 3 or arr.shape[2] != 3:
        return []
    h, w = arr.shape[:2]
    if h < 2 or w < 2:
        return []

    packed = rgb_to_int(arr)

    tl = packed[:-1, :-1]
    tr = packed[:-1, 1:]
    bl = packed[1:, :-1]
    br = packed[1:, 1:]

    # 99.8% 이상의 내부 픽셀을 단 2회의 비교로 조기 탈락시킨 뒤 후보만 정밀 검사
    cand = tl != tr
    cand &= tl != bl
    ys, xs = np.where(cand)
    if xs.size == 0:
        return []

    tl_c = tl[ys, xs]
    tr_c = tr[ys, xs]
    bl_c = bl[ys, xs]
    br_c = br[ys, xs]
    keep = (
        (tl_c != br_c)
        & (tr_c != bl_c)
        & (tr_c != br_c)
        & (bl_c != br_c)
    )
    xs = xs[keep]
    ys = ys[keep]
    if xs.size == 0:
        return []

    if xs.size > max_results:
        xs = xs[:max_results]
        ys = ys[:max_results]

    return list(zip(xs.tolist(), ys.tolist()))


def find_xcrossings_near(
    arr: np.ndarray,
    pixels: list[list[int]] | list[tuple[int, int]],
) -> list[tuple[int, int]]:
    """변경된 픽셀들 주변만 국소 검사.

    각 변경 픽셀 (px, py)마다 윈도우 좌상단 후보 (x, y)는
    px-1..px, py-1..py 범위 (즉 4가지). 중복 제거 후 일괄 검사.
    """
    if arr.ndim != 3 or arr.shape[2] != 3:
        return []
    h, w = arr.shape[:2]
    if h < 2 or w < 2 or not pixels:
        return []

    if isinstance(pixels, list) and len(pixels) >= 16:
        pts = np.asarray(pixels, dtype=np.int32)
        if pts.ndim == 2 and pts.shape[1] >= 2:
            px = pts[:, 0]
            py = pts[:, 1]
            cx = np.concatenate((px - 1, px - 1, px, px))
            cy = np.concatenate((py - 1, py, py - 1, py))
            valid = (cx >= 0) & (cx < w - 1) & (cy >= 0) & (cy < h - 1)
            cx = cx[valid]
            cy = cy[valid]
            if cx.size == 0:
                return []
            flat_cand = np.unique(cy * w + cx)
            ys = flat_cand // w
            xs = flat_cand % w

            p00 = (
                (arr[ys, xs, 0].astype(np.int32) << 16)
                | (arr[ys, xs, 1].astype(np.int32) << 8)
                | arr[ys, xs, 2].astype(np.int32)
            )
            p10 = (
                (arr[ys, xs + 1, 0].astype(np.int32) << 16)
                | (arr[ys, xs + 1, 1].astype(np.int32) << 8)
                | arr[ys, xs + 1, 2].astype(np.int32)
            )
            p01 = (
                (arr[ys + 1, xs, 0].astype(np.int32) << 16)
                | (arr[ys + 1, xs, 1].astype(np.int32) << 8)
                | arr[ys + 1, xs, 2].astype(np.int32)
            )
            p11 = (
                (arr[ys + 1, xs + 1, 0].astype(np.int32) << 16)
                | (arr[ys + 1, xs + 1, 1].astype(np.int32) << 8)
                | arr[ys + 1, xs + 1, 2].astype(np.int32)
            )
            keep = (
                (p00 != p10)
                & (p00 != p01)
                & (p00 != p11)
                & (p10 != p01)
                & (p10 != p11)
                & (p01 != p11)
            )
            if not keep.any():
                return []
            res = list(zip(xs[keep].tolist(), ys[keep].tolist()))
            res.sort()
            return res

    # 후보 좌상단 좌표 모집 (set으로 dedup)
    candidates: set[tuple[int, int]] = set()
    for p in pixels:
        px, py = int(p[0]), int(p[1])
        for dx in (-1, 0):
            for dy in (-1, 0):
                x = px + dx
                y = py + dy
                if 0 <= x < w - 1 and 0 <= y < h - 1:
                    candidates.add((x, y))

    if not candidates:
        return []

    # 각 후보 윈도우 검사
    results: list[tuple[int, int]] = []
    for x, y in candidates:
        c00 = arr[y, x]
        c10 = arr[y, x + 1]
        c01 = arr[y + 1, x]
        c11 = arr[y + 1, x + 1]
        # tuple 비교는 빠르지만 ndarray는 != 가 element-wise라 any/all 사용
        a = (int(c00[0]), int(c00[1]), int(c00[2]))
        b = (int(c10[0]), int(c10[1]), int(c10[2]))
        c = (int(c01[0]), int(c01[1]), int(c01[2]))
        d = (int(c11[0]), int(c11[1]), int(c11[2]))
        if a != b and a != c and a != d and b != c and b != d and c != d:
            results.append((x, y))

    # 좌표 정렬 (디버깅 가독성)
    results.sort()
    return results

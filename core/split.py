"""프로빈스 자동 분할 알고리즘 (4가지 성장 패턴).

각 시드는 다음 4가지 성장 패턴 중 하나를 부여받고, 그 패턴에 따라
인접 픽셀을 우선순위로 점유한다:
  - circle:  유클리드 거리(L2) 작은 픽셀부터 → 동그란 셀
  - square:  Chebyshev 거리(max(|dx|,|dy|)) 작은 픽셀부터 → 네모난 셀
  - star:    축 정렬 4방향 우선 → 별/십자형 셀
  - random:  랜덤 priority → 흐물흐물한 자연 형태

모든 시드는 글로벌 priority queue에서 동시에 경쟁 성장.
한 픽셀이 처음 점유한 시드의 라벨로 확정 → 월경지 없음(BFS 연결성),
4-라벨이 한 점에 모이는 X-crossing도 거의 없음.

분할 후, 너무 작은 조각은 공유 경계가 가장 큰 인접 조각에 병합.
"""
from __future__ import annotations

import heapq
import math
import random
from collections import deque, Counter
from typing import Optional

import numpy as np


# 성장 패턴 이름
PATTERN_CIRCLE = 0   # 원: 유클리드 거리 (등방)
PATTERN_ELLIPSE = 1  # 타원: 유클리드 + 강제 비등방
PATTERN_DIAMOND = 2  # 마름모: 맨해튼 거리
PATTERN_SQUARE = 3   # 사각형: Chebyshev 거리
PATTERN_NAMES = ("circle", "ellipse", "diamond", "square")


def _find_target_coords(arr: np.ndarray, rgb: tuple[int, int, int]) -> tuple[np.ndarray, np.ndarray]:
    """채널 0 조기 필터링으로 대상 RGB의 (ys, xs) 좌표를 빠르게 추출."""
    w = arr.shape[1]
    flat_idx = np.flatnonzero(arr[..., 0] == rgb[0])
    if flat_idx.size:
        flat_idx = flat_idx[arr[..., 1].ravel()[flat_idx] == rgb[1]]
    if flat_idx.size:
        flat_idx = flat_idx[arr[..., 2].ravel()[flat_idx] == rgb[2]]
    if flat_idx.size == 0:
        empty = np.empty(0, dtype=np.int32)
        return empty, empty
    ys, xs = np.divmod(flat_idx, w)
    return ys.astype(np.int32, copy=False), xs.astype(np.int32, copy=False)


def _lloyd_relax(
    mask: np.ndarray,
    seed_positions: list[tuple[int, int]],
    iterations: int = 4,
    *,
    coords: Optional[tuple[np.ndarray, np.ndarray]] = None,
) -> list[tuple[int, int]]:
    """Lloyd 알고리즘으로 시드 위치를 평등화 (k-means style centroid 갱신)."""
    h, w = mask.shape
    if coords is not None:
        ys_all, xs_all = coords
    else:
        ys_all, xs_all = np.where(mask)
    if len(seed_positions) == 0 or len(xs_all) == 0:
        return seed_positions

    seeds = [(float(x), float(y)) for x, y in seed_positions]
    xs_f = xs_all.astype(np.float32, copy=False)
    ys_f = ys_all.astype(np.float32, copy=False)
    n_total = len(xs_f)
    chunk = 200_000

    for _ in range(iterations):
        sx_arr = np.array([s[0] for s in seeds], dtype=np.float32)
        sy_arr = np.array([s[1] for s in seeds], dtype=np.float32)

        nearest = np.empty(n_total, dtype=np.int32)
        for start in range(0, n_total, chunk):
            end = min(n_total, start + chunk)
            dx = xs_f[start:end, None] - sx_arr[None, :]
            dy = ys_f[start:end, None] - sy_arr[None, :]
            d2 = dx * dx + dy * dy
            nearest[start:end] = np.argmin(d2, axis=1)

        counts = np.bincount(nearest, minlength=len(seeds))
        sum_x = np.bincount(nearest, weights=xs_f, minlength=len(seeds))
        sum_y = np.bincount(nearest, weights=ys_f, minlength=len(seeds))

        new_seeds: list[tuple[float, float]] = []
        for si in range(len(seeds)):
            cnt = int(counts[si])
            if cnt == 0:
                new_seeds.append(seeds[si])
                continue
            cx = float(sum_x[si] / cnt)
            cy = float(sum_y[si] / cnt)
            ix, iy = int(round(cx)), int(round(cy))
            if not (0 <= ix < w and 0 <= iy < h and mask[iy, ix]):
                d = (xs_f - cx) ** 2 + (ys_f - cy) ** 2
                j = int(d.argmin())
                ix, iy = int(xs_all[j]), int(ys_all[j])
            new_seeds.append((float(ix), float(iy)))

        seeds = new_seeds

    return [(int(round(x)), int(round(y))) for x, y in seeds]


def _priority_for(
    pattern: int, sx: int, sy: int, x: int, y: int, rng: random.Random,
    cos_t: float = 1.0, sin_t: float = 0.0, axis_a: float = 1.0,
) -> float:
    """시드 (sx, sy)에서 픽셀 (x, y)에 도달할 때의 우선순위 (작을수록 먼저).

    이방성 변형: 시드의 (cos_t, sin_t, axis_a)에 따라 거리에 회전·축비가 적용된다.
    각 패턴의 base 거리 함수:
      - circle:  유클리드 √(rx²+ry²)        → 원형
      - ellipse: 유클리드(이방성이 강하게 들어옴) → 길쭉한 타원
      - diamond: 맨해튼 |rx|+|ry|             → 마름모
      - square:  Chebyshev max(|rx|,|ry|)     → 사각형
    """
    dx = x - sx
    dy = y - sy
    # 시드 회전축 좌표계로 변환
    rx = dx * cos_t + dy * sin_t
    ry = -dx * sin_t + dy * cos_t
    # 이방성 변형 (axis_a=1.0이면 등방)
    rx /= axis_a
    ry *= axis_a

    if pattern == PATTERN_CIRCLE:
        return math.hypot(rx, ry)
    if pattern == PATTERN_ELLIPSE:
        # 타원도 베이스는 유클리드. 차이는 호출자가 axis_a를 강하게 주는 데서 옴.
        return math.hypot(rx, ry)
    if pattern == PATTERN_DIAMOND:
        return float(abs(rx) + abs(ry))
    if pattern == PATTERN_SQUARE:
        return float(max(abs(rx), abs(ry)))
    return math.hypot(rx, ry)


def _grow_with_patterns(
    mask: np.ndarray,
    seeds: list[tuple],  # (x, y, pattern, cos_t, sin_t, axis_a)
    rng: random.Random,
    noise_strength: float = 0.5,  # 0~1, 성장 시 추가 점유 확률
) -> np.ndarray:
    """모든 시드를 글로벌 priority queue에서 경쟁 성장 (플랫 버퍼 최적화)."""
    h, w = mask.shape
    n = h * w
    labels_flat = [-1] * n
    mask_flat = bytearray(np.ascontiguousarray(mask, dtype=np.uint8).tobytes())
    noise_strength = max(0.0, min(1.0, float(noise_strength)))

    heap: list[tuple[float, float, int, int, int]] = []
    heappush = heapq.heappush
    heappop = heapq.heappop
    rng_random = rng.random
    rng_choice = rng.choice
    hypot = math.hypot
    wm1 = w - 1
    hm1 = h - 1

    # Pre-unpack per-seed inv_axis_a so we avoid division in the hot loop
    seed_fast = [
        (sx, sy, pattern, cos_t, sin_t, axis_a, 1.0 / axis_a)
        for sx, sy, pattern, cos_t, sin_t, axis_a in seeds
    ]

    def _seed_pixel(
        li: int, sx: int, sy: int, pattern: int,
        cos_t: float, sin_t: float, axis_a: float, inv_axis_a: float,
        x: int, y: int, idx: int,
    ) -> None:
        labels_flat[idx] = li
        if x > 0:
            nidx = idx - 1
            if mask_flat[nidx] and labels_flat[nidx] == -1:
                dx = (x - 1) - sx
                dy = y - sy
                rx = (dx * cos_t + dy * sin_t) * inv_axis_a
                ry = (-dx * sin_t + dy * cos_t) * axis_a
                if pattern <= PATTERN_ELLIPSE:
                    npri = hypot(rx, ry)
                elif pattern == PATTERN_DIAMOND:
                    npri = abs(rx) + abs(ry)
                else:
                    ax = -rx if rx < 0.0 else rx
                    ay = -ry if ry < 0.0 else ry
                    npri = ax if ax >= ay else ay
                heappush(heap, (npri, rng_random(), li, x - 1, y))
        if x < wm1:
            nidx = idx + 1
            if mask_flat[nidx] and labels_flat[nidx] == -1:
                dx = (x + 1) - sx
                dy = y - sy
                rx = (dx * cos_t + dy * sin_t) * inv_axis_a
                ry = (-dx * sin_t + dy * cos_t) * axis_a
                if pattern <= PATTERN_ELLIPSE:
                    npri = hypot(rx, ry)
                elif pattern == PATTERN_DIAMOND:
                    npri = abs(rx) + abs(ry)
                else:
                    ax = -rx if rx < 0.0 else rx
                    ay = -ry if ry < 0.0 else ry
                    npri = ax if ax >= ay else ay
                heappush(heap, (npri, rng_random(), li, x + 1, y))
        if y > 0:
            nidx = idx - w
            if mask_flat[nidx] and labels_flat[nidx] == -1:
                dx = x - sx
                dy = (y - 1) - sy
                rx = (dx * cos_t + dy * sin_t) * inv_axis_a
                ry = (-dx * sin_t + dy * cos_t) * axis_a
                if pattern <= PATTERN_ELLIPSE:
                    npri = hypot(rx, ry)
                elif pattern == PATTERN_DIAMOND:
                    npri = abs(rx) + abs(ry)
                else:
                    ax = -rx if rx < 0.0 else rx
                    ay = -ry if ry < 0.0 else ry
                    npri = ax if ax >= ay else ay
                heappush(heap, (npri, rng_random(), li, x, y - 1))
        if y < hm1:
            nidx = idx + w
            if mask_flat[nidx] and labels_flat[nidx] == -1:
                dx = x - sx
                dy = (y + 1) - sy
                rx = (dx * cos_t + dy * sin_t) * inv_axis_a
                ry = (-dx * sin_t + dy * cos_t) * axis_a
                if pattern <= PATTERN_ELLIPSE:
                    npri = hypot(rx, ry)
                elif pattern == PATTERN_DIAMOND:
                    npri = abs(rx) + abs(ry)
                else:
                    ax = -rx if rx < 0.0 else rx
                    ay = -ry if ry < 0.0 else ry
                    npri = ax if ax >= ay else ay
                heappush(heap, (npri, rng_random(), li, x, y + 1))

    for li, sd in enumerate(seed_fast):
        sx, sy, pattern, cos_t, sin_t, axis_a, inv_axis_a = sd
        if 0 <= sx < w and 0 <= sy < h:
            sidx = sy * w + sx
            if mask_flat[sidx] and labels_flat[sidx] == -1:
                _seed_pixel(li, sx, sy, pattern, cos_t, sin_t, axis_a, inv_axis_a, sx, sy, sidx)

    while heap:
        pri, tb, li, x, y = heappop(heap)
        idx = y * w + x
        if labels_flat[idx] != -1:
            continue
        sx, sy, pattern, cos_t, sin_t, axis_a, inv_axis_a = seed_fast[li]
        _seed_pixel(li, sx, sy, pattern, cos_t, sin_t, axis_a, inv_axis_a, x, y, idx)

        if noise_strength > 0.0 and rng_random() < noise_strength:
            empties: list[tuple[int, int, int]] = []
            if x > 0 and mask_flat[idx - 1] and labels_flat[idx - 1] == -1:
                empties.append((x - 1, y, idx - 1))
            if x < wm1 and mask_flat[idx + 1] and labels_flat[idx + 1] == -1:
                empties.append((x + 1, y, idx + 1))
            if y > 0 and mask_flat[idx - w] and labels_flat[idx - w] == -1:
                empties.append((x, y - 1, idx - w))
            if y < hm1 and mask_flat[idx + w] and labels_flat[idx + w] == -1:
                empties.append((x, y + 1, idx + w))
            if empties:
                ex, ey, eidx = rng_choice(empties)
                _seed_pixel(li, sx, sy, pattern, cos_t, sin_t, axis_a, inv_axis_a, ex, ey, eidx)

    return np.array(labels_flat, dtype=np.int32).reshape((h, w))


def _smooth_boundaries(
    labels: np.ndarray,
    mask: np.ndarray,
    iterations: int = 3,
    rng: Optional[random.Random] = None,
) -> np.ndarray:
    """경계 픽셀의 라벨을 3×3 이웃 다수결로 갱신해 톱니를 곡선화 (플랫 버퍼 최적화)."""
    if iterations <= 0:
        return labels
    if rng is None:
        rng = random.Random()

    h, w = labels.shape
    out = labels.copy()
    mask_flat = bytearray(np.ascontiguousarray(mask, dtype=np.uint8).tobytes())
    wm1 = w - 1
    hm1 = h - 1

    for _ in range(iterations):
        diff_l = np.zeros_like(mask, dtype=bool)
        if w > 1:
            lr = (out[:, 1:] != out[:, :-1]) & mask[:, 1:] & mask[:, :-1]
            diff_l[:, 1:] |= lr
            diff_l[:, :-1] |= lr
        if h > 1:
            tb = (out[1:, :] != out[:-1, :]) & mask[1:, :] & mask[:-1, :]
            diff_l[1:, :] |= tb
            diff_l[:-1, :] |= tb

        flat_b = np.flatnonzero(diff_l & mask)
        if flat_b.size == 0:
            break

        b_list = flat_b.tolist()
        rng.shuffle(b_list)
        out_flat = out.ravel().tolist()

        for idx in b_list:
            y, x = divmod(idx, w)
            cur = out_flat[idx]
            cnt: dict[int, int] = {}
            y_lo = -1 if y > 0 else 0
            y_hi = 1 if y < hm1 else 0
            x_lo = -1 if x > 0 else 0
            x_hi = 1 if x < wm1 else 0
            for dy in range(y_lo, y_hi + 1):
                row_base = idx + dy * w
                for dx in range(x_lo, x_hi + 1):
                    if dx == 0 and dy == 0:
                        continue
                    nidx = row_base + dx
                    if mask_flat[nidx]:
                        L = out_flat[nidx]
                        if L != -1:
                            cnt[L] = cnt.get(L, 0) + 1
            if not cnt:
                continue
            max_L = cur
            max_count = cnt.get(cur, 0)
            best_tie = 0
            for L, c in cnt.items():
                tie = -abs(L - cur)
                if c > max_count or (c == max_count and tie > best_tie):
                    max_L = L
                    max_count = c
                    best_tie = tie
            cur_count = cnt.get(cur, 0)
            if max_count > cur_count and max_L != cur:
                out_flat[idx] = max_L

        out = np.array(out_flat, dtype=np.int32).reshape((h, w))

    return out


def _compact_labels(labels: np.ndarray, mask: np.ndarray) -> tuple[np.ndarray, int]:
    masked_vals = labels[mask]
    used = np.unique(masked_vals)
    if used.size == 0:
        return labels, 0
    max_val = int(used[-1])
    min_val = int(used[0])
    out = np.full(labels.shape, -1, dtype=np.int32)
    if min_val >= 0 and max_val < 1_000_000:
        remap = np.full(max_val + 1, -1, dtype=np.int32)
        remap[used] = np.arange(used.size, dtype=np.int32)
        out[mask] = remap[masked_vals]
    else:
        for new_idx, old_val in enumerate(used.tolist()):
            out[(labels == int(old_val)) & mask] = new_idx
    return out, int(used.size)


def _merge_small_pieces(
    labels: np.ndarray,
    mask: np.ndarray,
    K: int,
    min_pixels: int,
) -> tuple[np.ndarray, int, int]:
    """작은 조각을 공유 경계가 가장 큰 인접 조각에 병합."""
    if K <= 1:
        return labels, K, 0

    areas = np.bincount(labels[mask], minlength=K).astype(np.int64)
    shared_edges: dict[int, Counter] = {}

    def add_edge(a: int, b: int) -> None:
        if a == -1 or b == -1 or a == b:
            return
        shared_edges.setdefault(a, Counter())[b] += 1
        shared_edges.setdefault(b, Counter())[a] += 1

    if labels.shape[1] > 1:
        left = labels[:, :-1]
        right = labels[:, 1:]
        diff = (left != right) & (left != -1) & (right != -1)
        if diff.any():
            for a, b in zip(left[diff].tolist(), right[diff].tolist()):
                add_edge(int(a), int(b))

    if labels.shape[0] > 1:
        top = labels[:-1, :]
        bot = labels[1:, :]
        diff = (top != bot) & (top != -1) & (bot != -1)
        if diff.any():
            for a, b in zip(top[diff].tolist(), bot[diff].tolist()):
                add_edge(int(a), int(b))

    parent = list(range(K))

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(small: int, target: int) -> None:
        rs_ = find(small)
        rt_ = find(target)
        if rs_ == rt_:
            return
        parent[rs_] = rt_
        areas[rt_] += areas[rs_]
        areas[rs_] = 0
        moved = shared_edges.pop(rs_, Counter())
        for nb, cnt in moved.items():
            nb_root = find(nb)
            if nb_root == rt_:
                continue
            shared_edges.setdefault(rt_, Counter())[nb_root] += cnt
            if nb_root in shared_edges:
                shared_edges[nb_root][rt_] = shared_edges[nb_root].get(rt_, 0) + cnt
                shared_edges[nb_root].pop(rs_, None)

    merged_count = 0
    order = sorted(range(K), key=lambda i: areas[i])
    for i in order:
        if find(i) != i:
            continue
        if areas[i] >= min_pixels:
            break
        cands = shared_edges.get(i, Counter())
        if not cands:
            continue
        my_root = find(i)
        best_target = None
        best_score = -1
        for nb, cnt in cands.items():
            nb_root = find(nb)
            if nb_root == my_root:
                continue
            if cnt > best_score:
                best_score = cnt
                best_target = nb_root
        if best_target is None:
            continue
        union(i, best_target)
        merged_count += 1

    if merged_count == 0:
        final_labels, final_K = _compact_labels(labels, mask)
        return final_labels, final_K, 0

    remap = np.array([find(old) for old in range(K)], dtype=np.int32)
    remapped = np.full(labels.shape, -1, dtype=np.int32)
    remapped[mask] = remap[labels[mask]]
    final_labels, final_K = _compact_labels(remapped, mask)
    return final_labels, final_K, merged_count


def split_region(
    arr: np.ndarray,
    target_rgb: tuple[int, int, int],
    avg_pixels: int,
    *,
    min_pixels: Optional[int] = None,
    rng_seed: Optional[int] = None,
    lloyd_iters: int = 4,
    noise_strength: float = 0.5,
    return_full_labels: bool = True,
) -> dict:
    """대상 RGB 영역을 로컬 바운딩 박스 ROI 내에서 4가지 성장 패턴 혼합으로 분할."""
    h, w = arr.shape[:2]
    ys_all, xs_all = _find_target_coords(arr, target_rgb)
    area_total = int(xs_all.size)
    if area_total == 0:
        return {"ok": False, "error": "대상 RGB 영역이 비어있습니다."}
    if avg_pixels <= 0:
        return {"ok": False, "error": "avg_pixels는 양수여야 합니다."}

    if rng_seed is None:
        rng = random.Random()
    else:
        rng = random.Random(int(rng_seed))
    if min_pixels is None:
        min_pixels = max(1, avg_pixels * 30 // 100)

    seed_count = max(2, area_total // max(1, avg_pixels))
    seed_count = min(seed_count, 4096)

    bbox_y0, bbox_y1 = int(ys_all.min()), int(ys_all.max())
    bbox_x0, bbox_x1 = int(xs_all.min()), int(xs_all.max())
    bbox_h = bbox_y1 - bbox_y0 + 1
    bbox_w = bbox_x1 - bbox_x0 + 1

    # 로컬 바운딩 박스 좌표계로 변환 (전체 맵 대신 ROI 크기로만 연산)
    sub_ys = ys_all - bbox_y0
    sub_xs = xs_all - bbox_x0
    sub_mask = np.zeros((bbox_h, bbox_w), dtype=np.bool_)
    sub_mask[sub_ys, sub_xs] = True
    sub_xs_f = sub_xs.astype(np.float32, copy=False)
    sub_ys_f = sub_ys.astype(np.float32, copy=False)

    cells_x = max(1, int(round(math.sqrt(seed_count * bbox_w / max(1, bbox_h)))))
    cells_y = max(1, int(math.ceil(seed_count / cells_x)))
    cell_w = bbox_w / cells_x
    cell_h = bbox_h / cells_y
    jitter_amp_x = cell_w * 0.35
    jitter_amp_y = cell_h * 0.35

    grid_seeds: list[tuple[int, int]] = []
    for ix in range(cells_x):
        for iy in range(cells_y):
            if len(grid_seeds) >= seed_count:
                break
            cx = (ix + 0.5) * cell_w + (rng.random() * 2 - 1) * jitter_amp_x
            cy = (iy + 0.5) * cell_h + (rng.random() * 2 - 1) * jitter_amp_y
            ix2, iy2 = int(round(cx)), int(round(cy))
            if not (0 <= ix2 < bbox_w and 0 <= iy2 < bbox_h and sub_mask[iy2, ix2]):
                d = (sub_xs_f - cx) ** 2 + (sub_ys_f - cy) ** 2
                j = int(d.argmin())
                ix2, iy2 = int(sub_xs[j]), int(sub_ys[j])
            grid_seeds.append((ix2, iy2))

    if grid_seeds and lloyd_iters > 0:
        grid_seeds = _lloyd_relax(
            sub_mask,
            grid_seeds,
            iterations=min(1, lloyd_iters),
            coords=(sub_ys, sub_xs),
        )

    seen: set[tuple[int, int]] = set()
    pos_seeds: list[tuple[int, int]] = []
    for s in grid_seeds:
        if s not in seen:
            seen.add(s)
            pos_seeds.append(s)

    if len(pos_seeds) < 2:
        sub_labels = np.where(sub_mask, 0, -1).astype(np.int32)
        full_labels = None
        if return_full_labels:
            full_labels = np.full((h, w), -1, dtype=np.int32)
            full_labels[bbox_y0:bbox_y1 + 1, bbox_x0:bbox_x1 + 1] = sub_labels
        return {
            "ok": True,
            "labels": full_labels,
            "sub_labels": sub_labels,
            "bbox": (bbox_x0, bbox_y0, bbox_x1, bbox_y1),
            "label_count": 1 if area_total > 0 else 0,
            "areas": [int(area_total)],
            "seed_count": len(pos_seeds),
            "merged_count": 0,
            "min_pixels": int(min_pixels),
            "message": "시드 부족으로 분할 안 됨",
        }

    patterns = [PATTERN_CIRCLE, PATTERN_ELLIPSE, PATTERN_DIAMOND, PATTERN_SQUARE]
    seeds_with_pattern: list[tuple] = []
    ns_amp = max(0.0, min(1.0, float(noise_strength)))
    for sx, sy in pos_seeds:
        pattern = rng.choice(patterns)
        theta = rng.uniform(0.0, math.pi)
        cos_t = math.cos(theta)
        sin_t = math.sin(theta)

        if pattern == PATTERN_CIRCLE:
            axis_a = 1.0
        elif pattern == PATTERN_ELLIPSE:
            lo = 1.3 + ns_amp * 0.2
            hi = 1.7 + ns_amp * 0.9
            axis_a = rng.uniform(lo, hi)
            if rng.random() < 0.5:
                axis_a = 1.0 / axis_a
        elif pattern == PATTERN_DIAMOND:
            spread = 0.15 + ns_amp * 0.25
            axis_a = rng.uniform(1.0 - spread, 1.0 + spread * 1.4)
        else:
            spread = 0.15 + ns_amp * 0.2
            axis_a = rng.uniform(1.0 - spread, 1.0 + spread)

        seeds_with_pattern.append((sx, sy, pattern, cos_t, sin_t, axis_a))

    pattern_counts = Counter(s[2] for s in seeds_with_pattern)

    labels = _grow_with_patterns(
        sub_mask, seeds_with_pattern, rng, noise_strength=noise_strength
    )

    unreached = sub_mask & (labels == -1)
    if unreached.any():
        bfs2: deque[tuple[int, int]] = deque()
        ys_l, xs_l = np.where(sub_mask & (labels >= 0))
        for k in range(len(xs_l)):
            bfs2.append((int(xs_l[k]), int(ys_l[k])))
        while bfs2:
            x, y = bfs2.popleft()
            L = int(labels[y, x])
            for nx, ny in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)):
                if 0 <= nx < bbox_w and 0 <= ny < bbox_h and sub_mask[ny, nx] and labels[ny, nx] == -1:
                    labels[ny, nx] = L
                    bfs2.append((nx, ny))

    labels, K = _compact_labels(labels, sub_mask)

    smooth_iters = 2 if avg_pixels < 100 else (3 if avg_pixels < 1000 else 4)
    labels = _smooth_boundaries(labels, sub_mask, iterations=smooth_iters, rng=rng)
    labels, K = _compact_labels(labels, sub_mask)

    final_sub_labels, final_K, merged_count = _merge_small_pieces(
        labels, sub_mask, K, int(min_pixels)
    )

    final_areas = (
        np.bincount(final_sub_labels[sub_mask], minlength=final_K).astype(np.int64).tolist()
        if final_K > 0 else []
    )

    full_labels = None
    if return_full_labels:
        full_labels = np.full((h, w), -1, dtype=np.int32)
        full_labels[bbox_y0:bbox_y1 + 1, bbox_x0:bbox_x1 + 1] = final_sub_labels

    return {
        "ok": True,
        "labels": full_labels,
        "sub_labels": final_sub_labels,
        "bbox": (bbox_x0, bbox_y0, bbox_x1, bbox_y1),
        "label_count": final_K,
        "areas": final_areas,
        "seed_count": len(seeds_with_pattern),
        "merged_count": merged_count,
        "min_pixels": int(min_pixels),
        "pattern_counts": {PATTERN_NAMES[k]: v for k, v in pattern_counts.items()},
    }

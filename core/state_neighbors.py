"""Rank useful state-file examples by boundary, connection, then proximity."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
import math
from typing import Iterable, Literal

import numpy as np

from .definitions import Province


@dataclass(frozen=True)
class StateNeighbour:
    state_id: int
    relation: Literal["border", "connection", "nearby"]
    shared_edges: int = 0
    connection_count: int = 0
    distance: float | None = None


def _packed_rgb(rgb: tuple[int, int, int]) -> int:
    return (int(rgb[0]) << 16) | (int(rgb[1]) << 8) | int(rgb[2])


def _count_border_neighbours_in_roi(
    roi_states: np.ndarray, target: int
) -> Counter[int]:
    counts: Counter[int] = Counter()
    for first, second in (
        (roi_states[:, :-1], roi_states[:, 1:]),
        (roi_states[:-1, :], roi_states[1:, :]),
    ):
        t_first = first == target
        t_second = second == target
        if t_first.any():
            nb1 = second[t_first]
            nb1 = nb1[(nb1 > 0) & (nb1 != target)]
            if nb1.size:
                ids, edge_counts = np.unique(nb1, return_counts=True)
                for sid, cnt in zip(ids.tolist(), edge_counts.tolist()):
                    counts[int(sid)] += int(cnt)
        if t_second.any():
            nb2 = first[t_second]
            nb2 = nb2[(nb2 > 0) & (nb2 != target)]
            if nb2.size:
                ids, edge_counts = np.unique(nb2, return_counts=True)
                for sid, cnt in zip(ids.tolist(), edge_counts.tolist()):
                    counts[int(sid)] += int(cnt)
    return counts


def rank_adjacent_states(
    provinces_arr: np.ndarray,
    provinces: list[Province],
    assignments: dict[int, int],
    target_state_id: int,
    *,
    connected_province_pairs: Iterable[tuple[int, int]] = (),
    limit: int = 3,
) -> list[StateNeighbour]:
    """Prefer pixel neighbours, then explicit connections, then nearby states."""
    if provinces_arr.ndim != 3 or provinces_arr.shape[2] < 3 or limit <= 0:
        return []

    target = int(target_state_id)
    rgb = provinces_arr[..., :3]
    h, w = rgb.shape[:2]
    if h == 0 or w == 0:
        return []

    state_by_color: dict[int, int] = {}
    target_provs: list[Province] = []
    max_state_id = 0
    for p in provinces:
        if p.r == 0 and p.g == 0 and p.b == 0:
            continue
        sid = int(assignments.get(p.id, 0) or 0)
        if sid > 0:
            pk = (p.r << 16) | (p.g << 8) | p.b
            state_by_color[pk] = sid
            if sid > max_state_id:
                max_state_id = sid
            if sid == target:
                target_provs.append(p)

    counts: Counter[int] = Counter()
    if target_provs:
        r_lut = np.zeros(256, dtype=np.bool_)
        g_lut = np.zeros(256, dtype=np.bool_)
        b_lut = np.zeros(256, dtype=np.bool_)
        target_packed_list: list[int] = []
        for p in target_provs:
            r_lut[p.r] = True
            g_lut[p.g] = True
            b_lut[p.b] = True
            target_packed_list.append((p.r << 16) | (p.g << 8) | p.b)

        cand_mask = r_lut[rgb[..., 0]]
        cand_mask &= g_lut[rgb[..., 1]]
        cand_mask &= b_lut[rgb[..., 2]]
        cand_idx = np.flatnonzero(cand_mask)
        del cand_mask

        if cand_idx.size:
            flat_rgb = rgb.reshape(-1, 3)
            c_rgb = flat_rgb[cand_idx]
            c_packed = (
                (c_rgb[:, 0].astype(np.int32) << 16)
                | (c_rgb[:, 1].astype(np.int32) << 8)
                | c_rgb[:, 2].astype(np.int32)
            )
            t_arr = np.asarray(target_packed_list, dtype=np.int32)
            exact_idx = cand_idx[np.isin(c_packed, t_arr)]
            if exact_idx.size:
                ys, xs = np.divmod(exact_idx, w)
                y0 = max(0, int(ys.min()) - 1)
                y1 = min(h, int(ys.max()) + 2)
                x0 = max(0, int(xs.min()) - 1)
                x1 = min(w, int(xs.max()) + 2)
                roi = rgb[y0:y1, x0:x1]
                roi_packed = (
                    (roi[..., 0].astype(np.int32) << 16)
                    | (roi[..., 1].astype(np.int32) << 8)
                    | roi[..., 2].astype(np.int32)
                )
                u_cols, inv = np.unique(roi_packed, return_inverse=True)
                state_by_u = np.fromiter(
                    (state_by_color.get(int(c), 0) for c in u_cols.tolist()),
                    dtype=np.int32,
                    count=u_cols.size,
                )
                roi_states = state_by_u[inv].reshape(roi_packed.shape)
                counts = _count_border_neighbours_in_roi(roi_states, target)

    ranked: list[StateNeighbour] = [
        StateNeighbour(state_id=sid, relation="border", shared_edges=count)
        for sid, count in sorted(
            counts.items(), key=lambda item: (-item[1], item[0])
        )
    ]
    selected = {item.state_id for item in ranked}

    connection_counts: Counter[int] = Counter()
    for first_province_id, second_province_id in connected_province_pairs:
        first_state = int(assignments.get(int(first_province_id), 0) or 0)
        second_state = int(assignments.get(int(second_province_id), 0) or 0)
        if first_state == target and second_state > 0 and second_state != target:
            connection_counts[second_state] += 1
        elif second_state == target and first_state > 0 and first_state != target:
            connection_counts[first_state] += 1
    for sid, count in sorted(
        connection_counts.items(), key=lambda item: (-item[1], item[0])
    ):
        if sid in selected:
            continue
        ranked.append(StateNeighbour(
            state_id=sid,
            relation="connection",
            connection_count=count,
        ))
        selected.add(sid)

    if len(ranked) < limit and target_provs and max_state_id > 0:
        lut = np.zeros(1 << 24, dtype=np.int32)
        if state_by_color:
            c_keys = np.fromiter(state_by_color.keys(), dtype=np.int32, count=len(state_by_color))
            c_vals = np.fromiter(state_by_color.values(), dtype=np.int32, count=len(state_by_color))
            lut[c_keys] = c_vals
        lut[0] = 0

        packed = np.empty((h, w), dtype=np.int32)
        packed[:] = rgb[..., 0]
        packed <<= 8
        packed |= rgb[..., 1]
        packed <<= 8
        packed |= rgb[..., 2]

        starts = np.ones((h, w), dtype=bool)
        if w > 1:
            starts[:, 1:] = packed[:, 1:] != packed[:, :-1]
        offsets = np.flatnonzero(starts)
        lengths = np.diff(np.append(offsets, h * w))
        rows, cols = np.divmod(offsets, w)
        run_sids = lut[packed.ravel()[offsets]]
        del lut, packed, starts

        keep = run_sids > 0
        if np.any(keep):
            vsids = run_sids[keep]
            vl = lengths[keep].astype(np.float64)
            vr = rows[keep].astype(np.float64)
            vc = cols[keep].astype(np.float64)
            minlength = max_state_id + 1
            pixel_counts = np.bincount(vsids, weights=vl, minlength=minlength)
            if pixel_counts[target] > 0:
                sum_x = np.bincount(
                    vsids, weights=vl * vc + vl * (vl - 1.0) * 0.5, minlength=minlength
                )
                sum_y = np.bincount(vsids, weights=vl * vr, minlength=minlength)
                present_sids = np.flatnonzero(pixel_counts > 0)
                target_x = float(sum_x[target] / pixel_counts[target])
                target_y = float(sum_y[target] / pixel_counts[target])
                width_f = float(w)
                nearby: list[tuple[float, int]] = []
                for sid_int in present_sids.tolist():
                    sid = int(sid_int)
                    if sid == target or sid in selected:
                        continue
                    cx = float(sum_x[sid] / pixel_counts[sid])
                    cy = float(sum_y[sid] / pixel_counts[sid])
                    dx = abs(cx - target_x)
                    if width_f > 0:
                        dx = min(dx, width_f - dx)
                    dy = cy - target_y
                    nearby.append((math.hypot(dx, dy), sid))
                for distance, sid in sorted(nearby, key=lambda item: (item[0], item[1])):
                    ranked.append(StateNeighbour(
                        state_id=sid,
                        relation="nearby",
                        distance=distance,
                    ))
                    selected.add(sid)
                    if len(ranked) >= limit:
                        break

    return ranked[:limit]

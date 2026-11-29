"""Generate HOI4's half-resolution 24-bit world_normal.bmp."""
from __future__ import annotations

import numpy as np
from PIL import Image


NORMAL_MAP_DOWNSCALE = 2


def _generate_full_resolution_normal(heightmap: np.ndarray) -> np.ndarray:
    """Encode heightmap slopes as an RGB normal map at source resolution.

    Processed in 256-row strips so float32 scratch buffers stay inside CPU L3
    cache (~16 MiB total instead of ~350 MiB of full-frame temporaries).
    """
    height, width = heightmap.shape
    result = np.empty((height, width, 3), dtype=np.uint8)
    chunk = 256
    max_rows = min(chunk, height)

    # Reusable float32 scratch buffers for one strip (+2 halo rows for h_buf)
    h_buf = np.empty((max_rows + 2, width), dtype=np.float32)
    nx_buf = np.empty((max_rows, width), dtype=np.float32)
    ny_buf = np.empty((max_rows, width), dtype=np.float32)
    len_buf = np.empty((max_rows, width), dtype=np.float32)
    u8_buf = np.empty((max_rows, width), dtype=np.float32)

    for y0 in range(0, height, chunk):
        y1 = min(height, y0 + chunk)
        rows = y1 - y0
        top_src = y0 - 1 if y0 > 0 else 0
        bot_src = y1 if y1 < height else height - 1

        # Fill strip with 1-row north/south halo scaled by 1/10
        h_view = h_buf[:rows + 2]
        h_view[0] = heightmap[top_src]
        h_view[1:rows + 1] = heightmap[y0:y1]
        h_view[rows + 1] = heightmap[bot_src]
        h_view *= 0.1

        mid = h_view[1:rows + 1]
        nx = nx_buf[:rows]
        ny = ny_buf[:rows]
        inv_len = len_buf[:rows]
        tmp = u8_buf[:rows]

        # East/west seam wraps around; normal_x = -slope_x = (west - east) * 0.5
        if width > 2:
            np.subtract(mid[:, :-2], mid[:, 2:], out=nx[:, 1:-1])
            nx[:, 1:-1] *= 0.5
        nx[:, 0] = (mid[:, -1] - mid[:, 1]) * 0.5
        nx[:, -1] = (mid[:, -2] - mid[:, 0]) * 0.5

        # South/north slope; boundary rows use one-sided difference
        np.subtract(h_view[2:rows + 2], h_view[:rows], out=ny)
        ny *= 0.5
        if y0 == 0 and height >= 2:
            ny[0] = h_view[2] - h_view[1]
        if y1 == height and height >= 2:
            ny[rows - 1] = h_view[rows] - h_view[rows - 1]

        # inv_len = 1 / sqrt(nx^2 + ny^2 + 1)
        np.multiply(nx, nx, out=inv_len)
        np.multiply(ny, ny, out=tmp)
        inv_len += tmp
        inv_len += 1.0
        np.sqrt(inv_len, out=inv_len)
        np.divide(1.0, inv_len, out=inv_len)

        # Encode R, G, B in [0, 255]
        nx *= inv_len
        nx *= 127.5
        nx += 127.5
        np.rint(nx, out=nx)
        np.clip(nx, 0.0, 255.0, out=nx)
        result[y0:y1, :, 0] = nx

        ny *= inv_len
        ny *= 127.5
        ny += 127.5
        np.rint(ny, out=ny)
        np.clip(ny, 0.0, 255.0, out=ny)
        result[y0:y1, :, 1] = ny

        inv_len *= 127.5
        inv_len += 127.5
        np.rint(inv_len, out=inv_len)
        np.clip(inv_len, 0.0, 255.0, out=inv_len)
        result[y0:y1, :, 2] = inv_len

    return result


def generate_world_normal(heightmap: np.ndarray) -> np.ndarray:
    """Return HOI4's half-resolution RGB normal map from height values.

    Heightmap values map to world height by ``value / 10``. The map wraps
    east/west, while its image Y axis points south, so the encoded northward
    normal component uses the opposite image-axis convention. HOI4 requires
    ``world_normal.bmp`` to be half the heightmap's width and height, so the
    full-resolution normals are reduced with cubic interpolation before being
    returned.
    """
    if heightmap is None or getattr(heightmap, "ndim", 0) != 2:
        raise ValueError("heightmap must be a two-dimensional 8-bit image")
    if heightmap.size == 0:
        raise ValueError("heightmap must not be empty")
    height, width = heightmap.shape
    if height < NORMAL_MAP_DOWNSCALE or width < NORMAL_MAP_DOWNSCALE:
        raise ValueError("heightmap width and height must both be at least 2 pixels")
    if height % NORMAL_MAP_DOWNSCALE or width % NORMAL_MAP_DOWNSCALE:
        raise ValueError("heightmap width and height must both be even")

    full_normal = _generate_full_resolution_normal(heightmap)
    image = Image.fromarray(full_normal, mode="RGB")
    try:
        resized = image.resize(
            (width // NORMAL_MAP_DOWNSCALE, height // NORMAL_MAP_DOWNSCALE),
            resample=Image.Resampling.BICUBIC,
        )
        try:
            return np.array(resized, dtype=np.uint8)
        finally:
            resized.close()
    finally:
        image.close()

"""One channel of a stack as the uint8 volume the 3D view draws.

Planes are prepared side by side: numpy and scipy let other threads run while
they work on one. Everything here gives the same bytes as doing it plane after
plane in floating point, which is what the self-test compares it with.
"""

from __future__ import annotations

import math
import os
from concurrent.futures import ThreadPoolExecutor

import numpy as np

import plate
from processor import auto_contrast_from_counts

#: Distinct values a uint16 pixel can take.
LEVELS = 65536

#: Every plane in work needs several larger copies of itself, so this limits how
#: many are, whatever the number of processors.
_WORK_BYTES = 256 * 1024 * 1024
_BYTES_PER_PIXEL = 12


def workers(height: int, width: int) -> int:
    """How many planes of this size to prepare at the same time."""
    return max(1, min(8, os.cpu_count() or 1,
                      _WORK_BYTES // (_BYTES_PER_PIXEL * height * width)))


def source_plane(z: int, planes: int, source_planes: int) -> int:
    """The section shown as plane `z` of a stack reduced to `planes`.

    The nearest one, as the plate figures take it. Interpolating across Z would
    invent signal between real optical sections.
    """
    if planes == source_planes:
        return z
    return min(source_planes - 1,
               int(round(z * (source_planes - 1) / max(planes - 1, 1))))


def data_range(planes: np.ndarray, pool: ThreadPoolExecutor) -> tuple[int, int]:
    """The raw values to store as 0 and 255: the range the data really has.

    NOT an auto-contrast percentile. The 99.9th-percentile window this used to
    take clips everything above it to a flat 1.0 — and a MIP displays exactly
    those voxels. These files record a full-scale LUT (0..4095), so 2D opens with
    that window while 3D showed its brightest structures at the clip level:
    measured on a real well, 3D rendered CH1 at 0.18x and CH3 at 0.16x of their
    2D brightness. It also made brightness a function of the quality setting,
    because the percentile moves with the downsample. Packing the true range
    clips nothing, so the shader's window maths reproduces 2D exactly at any
    resolution.

    One guard: a lone hot pixel far above the distribution would stretch the
    packing and quantise the real signal into a few uint8 steps. If the maximum
    is more than twice the 99.999th percentile, it is treated as noise and the
    percentile wins — that one pixel saturates instead of everything else banding.
    """
    extremes = list(pool.map(lambda plane: (int(plane.min()), int(plane.max())), planes))
    low, high = min(pair[0] for pair in extremes), max(pair[1] for pair in extremes)

    # Whether the percentile reaches half the maximum is a matter of counting the
    # pixels that do. Only when too few do is its value needed at all.
    half = (high + 1) // 2
    bright = sum(pool.map(lambda plane: int(np.count_nonzero(plane >= half)), planes))
    rank = math.floor((100.0 - 0.001) / 100.0 * (planes.size - 1))
    if bright >= planes.size - rank:
        return low, high
    counts = sum(pool.map(
        lambda plane: np.bincount(plane.reshape(-1), minlength=LEVELS), planes))
    _, typical = auto_contrast_from_counts(counts, 0.001)
    return low, high if high <= 2 * max(typical, 1.0) else int(typical)


def pack(source: np.ndarray, out: np.ndarray, pool: ThreadPoolExecutor) -> tuple[int, int]:
    """Fill `out` (Z, Y, X) from uint16 `source`; returns the values shown as 0 and 255."""
    planes = source
    if out.shape != source.shape:
        # Staged at the OUTPUT size, so the biggest thing alive is the answer
        # rather than another copy of the source.
        planes = np.empty(out.shape, dtype=np.uint16)

        def reduce(z: int) -> None:
            plane = source[source_plane(z, len(out), len(source))]
            if out.shape[1:] != plane.shape:
                # Not bare ndzoom: order=1 alone is point sampling, and 1.3.0
                # measured it erasing 26 of 31 thin 2 px structures at plate
                # resolutions. The view, the plate PDF and the 3D export all
                # shrink with this one helper.
                plane = plate._resize_plane(plane, *out.shape[1:])
                np.clip(plane, 0, LEVELS - 1, out=plane)
            planes[z] = plane
        list(pool.map(reduce, range(len(out))))

    low, high = data_range(planes, pool)
    values = np.arange(LEVELS, dtype=np.uint16).astype(np.float32)
    table = (np.clip((values - low) / max(float(high - low), 1.0), 0, 1) * 255).astype(np.uint8)
    list(pool.map(
        lambda z: np.take(table, planes[z], out=out[z], mode="clip"), range(len(out))))
    return low, high


def _plane_by_plane(source: np.ndarray, shape: tuple[int, int, int]) -> tuple[np.ndarray, int, int]:
    """What `pack` must equal: every step for every pixel, nothing shared."""
    stage = np.empty(shape, dtype=np.uint16)
    counts = np.zeros(LEVELS, dtype=np.int64)
    for z in range(shape[0]):
        plane = source[source_plane(z, shape[0], len(source))]
        stage[z] = np.clip(plate._resize_plane(plane, *shape[1:]), 0, LEVELS - 1)
        counts += np.bincount(stage[z].reshape(-1), minlength=LEVELS)
    present = np.flatnonzero(counts)
    low, high = int(present[0]), int(present[-1])
    _, typical = auto_contrast_from_counts(counts, 0.001)
    if high > 2 * max(typical, 1.0):
        high = int(typical)
    normed = np.clip((stage.astype(np.float32) - low) / max(float(high - low), 1.0), 0, 1)
    return (normed * 255).astype(np.uint8), low, high


def selftest() -> int:
    """Threads and tables change the time a volume takes, and nothing else."""
    try:
        rng = np.random.default_rng(3)
        tissue = np.minimum(4095, rng.gamma(1.2, 220, (6, 90, 130))).astype(np.uint16) + 7
        hot = tissue.clip(0, 900)
        hot[2, 40, 50] = 4095
        # Just enough pixels at the top for the percentile to believe them, or one fewer.
        some = {n: tissue.clip(0, 900) for n in range(1, 4)}
        for count, volume in some.items():
            volume[1, 5, :count] = 4095
        cases = {
            "ordinary": tissue, "a hot pixel": hot, "a turned view": tissue[:, ::-1, :].swapaxes(1, 2),
            "nothing": np.zeros_like(tissue), "one value": np.full_like(tissue, 1234),
            "full scale": rng.integers(0, LEVELS, tissue.shape, dtype=np.uint16),
            "barely anything": (rng.random(tissue.shape) > 0.9999).astype(np.uint16),
            **{f"{count} bright pixels": volume for count, volume in some.items()},
        }
        with ThreadPoolExecutor(3) as pool:
            for name, source in cases.items():
                z, h, w = source.shape
                for shape in ((z, h, w), (z, h // 2, w // 2), (4, h, w), (4, h // 3, w // 3)):
                    out = np.empty(shape, dtype=np.uint8)
                    got = pack(source, out, pool)
                    expected, *window = _plane_by_plane(source, shape)
                    if list(got) != window or not np.array_equal(out, expected):
                        raise AssertionError(f"{name} at {shape}: {got} instead of {window}")
            low, high = data_range(hot, pool)
        if low != 7 or not 900 <= high < 4095 / 2:
            raise AssertionError(f"a single hot pixel decided the range: {low}-{high}")
        if workers(8, 8) < 1 or workers(100_000, 100_000) != 1 or workers(2929, 2909) > 3:
            raise AssertionError("large planes are not limited to few at a time")
    except Exception as e:
        print(f"selftest FAILED: volume packing -> {type(e).__name__}: {e}", flush=True)
        return 34
    print("selftest: volume packing OK (same bytes as plane by plane, hot pixels, bounded work)",
          flush=True)
    return 0

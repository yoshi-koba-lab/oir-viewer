"""Small raw-value pictures of an open image, for looking at many images at once.

These planes are the same projection the viewer shows, one response per image.
An image larger than the size asked for is averaged down to it, which bounds the
memory a page of images needs.

The values stay raw uint16 rather than being contrasted here. That is the point
of the view: the page puts one Min/Max on every image, so a difference in
brightness is a difference in the sample.

Raw values averaged before Min/Max do not look quite like the image itself: a
spot beyond Max spreads, and noise that Min cuts through disappears. The page
therefore asks for a size that leaves usual images whole, and reduces what it
has drawn.
"""

from __future__ import annotations

import json
import threading
from collections import OrderedDict
from collections.abc import Hashable
from dataclasses import dataclass

import numpy as np
from PIL import Image

from processor import auto_contrast, auto_contrast_from_counts

MIN_SIZE = 64
MAX_SIZE = 1024
_LEVELS = 65536


@dataclass(frozen=True)
class PlaneSpec:
    """Which plane of the stack a picture shows, clamped to that stack."""

    method: str      # "slice", "max", "min" or "avg"
    t: int
    z_from: int      # 0-based, inclusive
    z_to: int

    @classmethod
    def resolve(cls, *, num_z: int, num_t: int, z: int, t: int, mip: bool,
                proj: bool, proj_method: str, proj_z_from: int, proj_z_to: int) -> "PlaneSpec":
        last_z = max(0, num_z - 1)
        t = max(0, min(int(t), max(0, num_t - 1)))
        if proj:
            if proj_method not in ("max", "min", "avg"):
                raise ValueError(f"Unknown projection method: {proj_method!r}")
            z_from = max(0, min(int(proj_z_from), last_z))
            z_to = last_z if proj_z_to < 0 else max(z_from, min(int(proj_z_to), last_z))
            return cls(proj_method, t, z_from, z_to)
        if mip:
            return cls("max", t, 0, last_z)
        z = max(0, min(int(z), last_z))
        return cls("slice", t, z, z)


def fitted_size(width: int, height: int, size: int) -> tuple[int, int]:
    """Width and height of `shrink`'s result."""
    scale = min(1.0, size / max(height, width))
    return max(1, round(width * scale)), max(1, round(height * scale))


def shrink(plane: np.ndarray, size: int) -> np.ndarray:
    """Area average to fit `size` x `size`, keeping the aspect; never enlarges.

    Every source pixel contributes, so a structure thinner than one output pixel
    becomes dimmer instead of disappearing, and the mean signal is preserved.
    """
    out = fitted_size(plane.shape[1], plane.shape[0], size)
    if out == plane.shape[::-1]:
        return np.ascontiguousarray(plane, dtype="<u2")
    reduced = Image.fromarray(np.ascontiguousarray(plane, dtype=np.float32)).resize(
        out, Image.Resampling.BOX)
    return np.rint(np.asarray(reduced)).clip(0, 65535).astype("<u2")


def full_plane(reader, spec: PlaneSpec, channel: int) -> np.ndarray:
    if spec.method == "slice":
        return reader.get_slice(channel, spec.z_from, spec.t)
    return reader.get_projection(channel, spec.t, spec.z_from, spec.z_to, spec.method)


def build(reader, spec: PlaneSpec, size: int, describe: dict) -> bytes:
    """One response: uint32 header length, JSON header, then the uint16 planes.

    `levels` are the auto Min/Max of the full-size plane, so Auto means the same
    here as in the ordinary view; `maxima` size the sliders.
    """
    planes: list[np.ndarray] = []
    levels: list[list[float]] = []
    maxima: list[int] = []
    for c in range(reader.metadata.num_channels):
        full = full_plane(reader, spec, c)
        counts = np.bincount(full.reshape(-1).astype(np.uint16, copy=False),
                             minlength=_LEVELS)
        low, high = auto_contrast_from_counts(counts)
        # Whole numbers, exactly as the plane endpoint reports them.
        levels.append([int(low), int(high)])
        maxima.append(int(np.flatnonzero(counts)[-1]))
        planes.append(shrink(full, size))
    height, width = planes[0].shape
    header = json.dumps({
        **describe,
        "width": width, "height": height,
        "levels": levels, "maxima": maxima,
        "plane": {"method": spec.method, "t": spec.t,
                  "z_from": spec.z_from, "z_to": spec.z_to},
    }, separators=(",", ":")).encode("utf-8")
    # Pad so the planes start on an even offset and can be viewed without a copy.
    header += b" " * (-(4 + len(header)) % 4)
    return b"".join([len(header).to_bytes(4, "little"), header,
                     *(plane.tobytes() for plane in planes)])


class ResponseCache:
    """Built responses, least recently used dropped first, within a byte limit.

    Worth keeping because the pixels behind them may not stay: with many images
    open the older ones are unloaded, and rebuilding means reading a file again.
    """

    def __init__(self, limit_bytes: int):
        self._limit = limit_bytes
        self._items: OrderedDict[Hashable, bytes] = OrderedDict()
        self._bytes = 0
        self._lock = threading.Lock()

    def get(self, key: Hashable) -> bytes | None:
        with self._lock:
            body = self._items.get(key)
            if body is not None:
                self._items.move_to_end(key)
            return body

    def put(self, key: Hashable, body: bytes) -> None:
        with self._lock:
            self._bytes -= len(self._items.pop(key, b""))
            if len(body) > self._limit:
                return
            self._items[key] = body
            self._bytes += len(body)
            while self._bytes > self._limit:
                _, dropped = self._items.popitem(last=False)
                self._bytes -= len(dropped)

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)


def decode(body: bytes) -> tuple[dict, np.ndarray]:
    """The inverse of `build`, for the checks here and in the endpoint's test."""
    size = int.from_bytes(body[:4], "little")
    header = json.loads(body[4:4 + size])
    planes = np.frombuffer(body, dtype="<u2", offset=4 + size)
    return header, planes.reshape(-1, header["height"], header["width"])


def selftest() -> int:
    """Return 0 when small pictures keep the values, the shape and the levels."""
    from reader import ImageReader

    try:
        rng = np.random.default_rng(7)
        # 3 channels, 5 planes, an odd non-square size so rounding is exercised.
        data = rng.integers(0, 4096, size=(1, 3, 5, 203, 331), dtype=np.uint16)
        reader = ImageReader()
        reader.data = data
        meta = reader.metadata
        meta.num_channels, meta.num_z, meta.num_t = 3, 5, 1
        meta.width, meta.height = 331, 203

        def spec(**kw) -> PlaneSpec:
            base = dict(num_z=5, num_t=1, z=0, t=0, mip=False, proj=False,
                        proj_method="max", proj_z_from=0, proj_z_to=-1)
            return PlaneSpec.resolve(**{**base, **kw})

        cases = {
            "mip": (spec(mip=True), data[0].max(axis=1)),
            "slice": (spec(z=3), data[0, :, 3]),
            "clamped slice": (spec(z=99, t=9), data[0, :, 4]),
            "partial average": (spec(proj=True, proj_method="avg", proj_z_from=1, proj_z_to=3),
                                np.rint(data[0, :, 1:4].mean(axis=1)).astype(np.uint16)),
        }
        for name, (chosen, full) in cases.items():
            header, planes = decode(build(reader, chosen, 100, {"id": "x"}))
            if (header["width"], header["height"]) != (100, 61) or header["id"] != "x":
                raise AssertionError(f"{name}: wrong shape {header['width']}x{header['height']}")
            for c in range(3):
                low, high = auto_contrast(full[c])
                if header["levels"][c] != [int(low), int(high)]:
                    raise AssertionError(f"{name}: levels differ from the full plane's")
                if header["maxima"][c] != int(full[c].max()):
                    raise AssertionError(f"{name}: maximum differs from the full plane's")
                if abs(planes[c].mean() - full[c].mean()) > 2.0:
                    raise AssertionError(f"{name}: mean signal moved when shrinking")
            native = decode(build(reader, chosen, 1024, {}))[1]
            if not np.array_equal(native, full):
                raise AssertionError(f"{name}: a small image was not passed through unchanged")

        # A one-pixel line has to survive a 16x reduction as a dimmer line.
        line = np.zeros((1600, 1600), dtype=np.uint16)
        line[:, 801] = 3200
        thin = shrink(line, 100)
        if thin.shape != (100, 100) or not np.all(thin[:, 50] == 200) or thin.sum() != 200 * 100:
            raise AssertionError("a one-pixel line was lost or smeared")

        # Rotated 90 degrees: the picture follows the displayed orientation.
        reader.set_orientation({"rotation": 90, "flipH": False, "flipV": False})
        header, _ = decode(build(reader, spec(mip=True), 100, {}))
        if (header["width"], header["height"]) != (61, 100):
            raise AssertionError("the picture ignored the image's orientation")

        cache = ResponseCache(100)
        cache.put("a", b"x" * 40)
        cache.put("b", b"x" * 40)
        cache.get("a")
        cache.put("c", b"x" * 40)
        cache.put("huge", b"x" * 101)
        if (cache.get("b") is not None or cache.get("a") is None
                or cache.get("c") is None or cache.get("huge") is not None or len(cache) != 2):
            raise AssertionError("the cache dropped the wrong item")
        try:
            spec(proj=True, proj_method="median")
            raise AssertionError("an unknown projection was accepted")
        except ValueError:
            pass
    except Exception as e:
        print(f"selftest FAILED: overview -> {type(e).__name__}: {e}", flush=True)
        return 29
    print("selftest: overview OK (area mean, full-plane levels, orientation, bounded cache)",
          flush=True)
    return 0

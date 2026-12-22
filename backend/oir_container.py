"""What an .oir file says about its acquisition, read from the file itself.

Two facts that do not survive the way through Bio-Formats: how many Z planes were
acquired, and which detector each channel came from.

Bio-Formats flattens the acquisition metadata into one key/value table and drops
two attributes on the way: whether an axis was switched on, and which of the
axis's parameter sets was the one in use. The microscope software keeps two sets
per Z axis -- typically "Start End" and "Range" -- and writes the unused one out
with whatever default it holds. Read from the flattened table the two cannot be
told apart, so a complete 10-plane stack whose unused set says 13 looked like a
stack missing three planes: the viewer called it a partial copy, and the plate
export refused it. A channel's detector is not passed on at all, and channels are
named CH1, CH2, …, so transmitted light could not be told from fluorescence.

Both are in the XML the file carries, so this reads that. Only the
index and a few block headers are touched; no pixel data is.

Layout, as observed (little-endian):

    0    16 bytes   signature
    40   int64      offset of the block index
    48   int64      number of blocks
    index           int32, then that many int64 block offsets

    block           int32 payload size, int32 type (0 = metadata XML)

Everything here answers None when the file does not match that layout exactly.
None means "ask the other source", never "nothing is missing".
"""
from __future__ import annotations

import os
import re
import struct
from pathlib import Path

#: The 16-byte signature at the start of every file of this format.
_SIGNATURE = bytes.fromhex("4f4c594d505553524157464f524d4154")
_HEADER_BYTES = 56
_INDEX_OFFSET_AT = 40
_BLOCK_COUNT_AT = 48

#: More blocks than any real acquisition; a corrupt count must not become a
#: multi-gigabyte index read.
_MAX_BLOCKS = 20_000_000
#: Metadata blocks run to megabytes. Skipping small blocks keeps this to a few
#: dozen header reads on a file with tens of thousands of blocks.
_MIN_METADATA_BYTES = 64 * 1024
#: And if a file somehow has more large blocks than this, it is not one of ours.
_MAX_LARGE_BLOCKS = 8192
#: The axis definitions sit in the first tens of kilobytes of the block.
_METADATA_HEAD_BYTES = 1024 * 1024

_METADATA_BLOCK = 0

_Z_AXIS_TAG = re.compile(rb"<[\w.-]*:?axis\s[^>]*?ZAxisParam\"[^>]*>")
_NEXT_AXIS_TAG = re.compile(rb"<[\w.-]*:?axis\s[^>]*?xsi:type=")
_MAX_SIZE = re.compile(rb"<[\w.-]*:?maxSize>\s*(\d+)\s*</")

_CHANNEL = re.compile(
    rb"<([\w.-]*:?channel)\s[^>]*?xsi:type=[^>]*>(.*?)</\1>", re.S)
_CHANNEL_NAME = re.compile(rb"<[\w.-]*:?name>\s*([^<]*?)\s*</")
_DEVICE_NAME = re.compile(rb"<[\w.-]*:?deviceName>\s*([^<]*?)\s*</")


def _flag(tag: bytes, name: bytes) -> bool | None:
    """An XML boolean attribute of an opening tag; None when it is absent."""
    m = re.search(rb"\s" + name + rb"\s*=\s*\"([^\"]*)\"", tag)
    if m is None:
        return None
    value = m.group(1).strip().lower()
    if value in (b"true", b"1"):
        return True
    if value in (b"false", b"0"):
        return False
    return None


def _z_claims(xml: bytes) -> list[int] | None:
    """Z lengths in use, per Z axis entry in `xml`; None if any is unreadable.

    An axis that is switched off claims no planes. A parameter set that was not
    the one in use says nothing either way, so it is passed over: taken for "no
    planes", it would call a stack complete when the set in use was not read.
    The image description repeats the axis without either flag, and keeps a
    stack length there even for a single plane taken with Z switched off -- so
    an entry that carries no flag is passed over too.
    """
    claims: list[int] = []
    for m in _Z_AXIS_TAG.finditer(xml):
        if b"nable=" not in m.group(0):
            continue
        enabled = _flag(m.group(0), b"enable")
        in_use = _flag(m.group(0), b"paramEnable")
        if enabled is None or in_use is None:
            return None
        if not enabled:
            claims.append(0)
            continue
        if not in_use:
            continue
        # Stop at the next axis: its size must never be read as this one's.
        following = _NEXT_AXIS_TAG.search(xml, m.end())
        size = _MAX_SIZE.search(xml, m.end(), following.start() if following else len(xml))
        if size is None:
            return None
        claims.append(int(size.group(1)))
    return claims


def _metadata_heads(path: str | os.PathLike) -> list[bytes] | None:
    """The leading part of every metadata block, or None for an unknown layout."""
    size = os.path.getsize(path)
    with open(path, "rb") as fh:
        header = fh.read(_HEADER_BYTES)
        if len(header) < _HEADER_BYTES or not header.startswith(_SIGNATURE):
            return None
        index_at = struct.unpack_from("<q", header, _INDEX_OFFSET_AT)[0]
        count = struct.unpack_from("<q", header, _BLOCK_COUNT_AT)[0]
        if not (0 < count <= _MAX_BLOCKS and _HEADER_BYTES <= index_at < size):
            return None
        fh.seek(index_at)
        raw = fh.read(4 + 8 * count)
        if len(raw) != 4 + 8 * count:
            return None
        offsets = struct.unpack_from(f"<{count}q", raw, 4)
        if min(offsets) < _HEADER_BYTES or max(offsets) >= index_at:
            return None

        # The index stores no lengths, so a block ends where the next begins.
        ordered = sorted(set(offsets))
        large = [
            (start, end - start)
            for start, end in zip(ordered, ordered[1:] + [index_at])
            if end - start >= _MIN_METADATA_BYTES
        ]
        if len(large) > _MAX_LARGE_BLOCKS:
            return None
        heads: list[bytes] = []
        for start, length in large:
            fh.seek(start)
            kind = fh.read(8)
            if len(kind) != 8:
                return None
            if struct.unpack("<2i", kind)[1] != _METADATA_BLOCK:
                continue
            head = fh.read(min(length, _METADATA_HEAD_BYTES) - 8)
            heads.append(head)
        return heads


def acquired_z_length(path: str | os.PathLike) -> int | None:
    """Z planes this acquisition was set to record.

    0 when the Z axis was off, and None when the file cannot answer -- not this
    container, a cut-off copy, or metadata that names no Z axis. The caller must
    then fall back to its other source rather than treat None as "complete".

    A read error is raised, not turned into None: a drive that drops out halfway
    through must not look like a file with nothing to say.
    """
    heads = _metadata_heads(path)
    if not heads:
        return None
    found: list[int] = []
    for head in heads:
        claims = _z_claims(head)
        if claims is None:
            return None
        found.extend(claims)
    # Written once at the start of the acquisition and once at its end. Take the
    # larger if they ever disagree: over-warning is recoverable, a stack passed
    # off as complete is not.
    return max(found) if found else None


def channel_detectors(path: str | os.PathLike) -> dict[str, str]:
    """Detector name per channel name; empty when the file does not say.

    A channel name that two entries give different detectors is left out: the
    caller matches by name, and a guess would label the wrong channel.
    """
    found: dict[str, str] = {}
    unclear: set[str] = set()
    for head in _metadata_heads(path) or []:
        for m in _CHANNEL.finditer(head):
            name, device = _CHANNEL_NAME.search(m.group(2)), _DEVICE_NAME.search(m.group(2))
            if name is None or device is None or not name.group(1) or not device.group(1):
                continue
            key = name.group(1).decode("utf-8", "replace")
            value = device.group(1).decode("utf-8", "replace")
            if found.setdefault(key, value) != value:
                unclear.add(key)
    return {name: device for name, device in found.items() if name not in unclear}


def _synthetic(tmp: Path, name: str, blocks: list[tuple[int, bytes]], *,
               signature: bytes = _SIGNATURE, cut: int = 0) -> Path:
    """A minimal container holding `blocks` as (type, payload)."""
    body = bytearray()
    offsets = []
    base = 96
    for kind, payload in blocks:
        offsets.append(base + len(body))
        body += struct.pack("<2i", len(payload), kind) + payload
    index_at = base + len(body)
    header = bytearray(base)
    header[:16] = signature
    struct.pack_into("<2q", header, _INDEX_OFFSET_AT, index_at, len(offsets))
    raw = bytes(header) + bytes(body) + struct.pack("<i", -1) + struct.pack(
        f"<{len(offsets)}q", *offsets)
    path = tmp / name
    path.write_bytes(raw[:len(raw) - cut] if cut else raw)
    return path


def synthetic_z_metadata(entries: list[tuple[str, str, int]]) -> bytes:
    """Metadata XML with Z parameter sets as (enable, paramEnable, maxSize).

    Decoys are part of the shape: other axes carry a maxSize too, the inner
    element repeats the outer one's name, and the image description names a Z
    length without saying whether it was acquired.
    """
    def axis(kind: str, name: str, enable: str, in_use: str, size: int) -> str:
        return (
            f'<commonparam:axis xsi:type="commonparam:{kind}" enable="{enable}" '
            f'paramEnable="{in_use}">\n  <commonparam:axis>{name}</commonparam:axis>\n'
            f"  <commonparam:startPosition>0.0</commonparam:startPosition>\n"
            f"  <commonparam:maxSize>{size}</commonparam:maxSize>\n</commonparam:axis>\n"
        )
    text = '<?xml version="1.0" encoding="UTF-8"?>\n' + axis(
        "LambdaAxisParam", "LAMBDA", "true", "true", 97)
    text += (
        '<commonimage:axis xsi:type="commonparam:ZAxisParam">\n'
        "  <commonparam:axis>ZSTACK</commonparam:axis>\n"
        "  <commonparam:maxSize>96</commonparam:maxSize>\n</commonimage:axis>\n"
    )
    for enable, in_use, size in entries:
        text += axis("ZAxisParam", "ZSTACK", enable, in_use, size)
    text += axis("TAxisParam", "TIMELAPSE", "true", "true", 98)
    # Real metadata blocks are megabytes; pad past the "large block" threshold.
    return b"\0" * 40 + text.encode() + b" " * (2 * _MIN_METADATA_BYTES)


def _synthetic_channels(channels: list[tuple[str, str | None]]) -> bytes:
    """Metadata XML with channels as (name, detector), shaped like the real thing."""
    text = "".join(
        f'<commonphase:channel id="{i}" order="{i}">\n</commonphase:channel>\n'
        f'<commonphase:channel xsi:type="lsmimage:NormalChannel" order="{i}" enable="true">\n'
        f"  <commonphase:name>{name}</commonphase:name>\n"
        + (f"  <commonphase:deviceName>{device}</commonphase:deviceName>\n" if device else "")
        + "</commonphase:channel>\n"
        for i, (name, device) in enumerate(channels, 1)
    )
    return text.encode() + b" " * (2 * _MIN_METADATA_BYTES)


def write_synthetic_oir(path: Path, entries: list[tuple[str, str, int]]) -> Path:
    """An .oir-shaped file declaring these Z parameter sets, for other selftests."""
    return _synthetic(path.parent, path.name, [
        (4, b"\1" * (2 * _MIN_METADATA_BYTES)), (0, synthetic_z_metadata(entries)),
    ])


def selftest() -> int:
    """Prove the in-use Z length and the detectors are read, and doubt is not guessed."""
    import tempfile

    from reader import _detect_channel_types

    pixels = (4, b"\1" * (2 * _MIN_METADATA_BYTES))
    small = (3, b"\2" * 64)

    def case(tmp: Path, name: str, *metadata: list[tuple[str, str, int]], **kw):
        blocks = [small, pixels]
        for entries in metadata:
            blocks += [(0, synthetic_z_metadata(entries)), small, pixels]
        return acquired_z_length(_synthetic(tmp, name, blocks, **kw))

    try:
        with tempfile.TemporaryDirectory() as d:
            tmp = Path(d)
            expected = [
                # The case this module exists for: the unused set is the larger.
                (case(tmp, "complete", [("true", "true", 10), ("true", "false", 13)]), 10),
                (case(tmp, "used-second", [("true", "false", 13), ("true", "true", 50)]), 50),
                # A single plane, Z switched off: no claim, whatever the sets say.
                (case(tmp, "z-off", [("false", "true", 14), ("false", "false", 13)]), 0),
                # Two copies of the metadata: the larger claim wins.
                (case(tmp, "two", [("true", "true", 10)], [("true", "true", 12)]), 12),
                # Not answerable, so not answered.
                (case(tmp, "only-unused", [("true", "false", 13)]), None),
                (case(tmp, "no-z", []), None),
                (case(tmp, "no-metadata"), None),
                (case(tmp, "signature", [("true", "true", 10)], signature=b"X" * 16), None),
                (case(tmp, "cut", [("true", "true", 10)], cut=9), None),
                (case(tmp, "unknown-flag", [("maybe", "true", 10)]), None),
            ]
            empty = tmp / "empty.oir"
            empty.write_bytes(b"")
            expected.append((acquired_z_length(empty), None))
            def detectors(name: str, *metadata: list[tuple[str, str | None]]):
                blocks = [small, *((0, _synthetic_channels(m)) for m in metadata), pixels]
                return channel_detectors(_synthetic(tmp, name, blocks))

            expected += [
                (detectors("detectors", [("CH1", "HSD1"), ("CH5", "TD")],
                           [("CH1", "HSD1"), ("CH5", "TD")]), {"CH1": "HSD1", "CH5": "TD"}),
                # Unnamed or contradictory detectors are not guessed at.
                (detectors("unnamed", [("CH1", None), ("CH2", "TD")]), {"CH2": "TD"}),
                (detectors("contradiction", [("CH1", "HSD1")], [("CH1", "TD")]), {}),
                (channel_detectors(empty), {}),
            ]
            # What the reader makes of them: CH5 is transmitted light by its detector alone.
            mixed = _synthetic(tmp, "mixed.oir", [
                small, (0, _synthetic_channels([("CH1", "HSD1"), ("CH5", "TD")])), pixels])
            expected.append((_detect_channel_types(None, 3, ["CH1", "CH5", "CH6"], mixed),
                             ["fluorescence", "transmitted", "fluorescence"]))
            for index, (got, want) in enumerate(expected):
                if got != want or (got is None) != (want is None):
                    raise AssertionError(f"case {index}: {got!r}, expected {want!r}")
    except Exception as e:
        print(f"selftest FAILED: container metadata -> {type(e).__name__}: {e}", flush=True)
        return 27
    print("selftest: container metadata OK (Z in use, detectors by name; doubt falls back)",
          flush=True)
    return 0

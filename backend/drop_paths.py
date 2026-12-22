"""What to open when files and folders are dropped on the window.

The desktop shell can tell the page where a dropped file lives, so a drop opens
the original in place. Uploading a copy instead cut a split .oir off from its
continuation files, gave the copy an identity of its own (so saved contrast did
not come back the next time the same file was dropped), and filled the disk.

This only sorts paths; it opens nothing and changes nothing.
"""
from __future__ import annotations

import os
import re
from pathlib import Path

from plate import find_matl

IMAGE_SUFFIXES = (".oir", ".oib", ".oif", ".tif", ".tiff", ".nd2", ".lif", ".czi")
_CHUNK_NAME = re.compile(r"(?P<stem>.+)_\d{5}$")


def _natural_key(name: str) -> list[tuple[int, int, str]]:
    """Sort `img_2` before `img_10`, which is how a folder reads to a person."""
    return [
        (0, int(part), "") if part.isdigit() else (1, 0, part.casefold())
        for part in re.split(r"(\d+)", name) if part
    ]


def _hidden(name: str) -> bool:
    # `._name.oir` is the resource-fork twin macOS leaves on exFAT/SMB volumes:
    # it carries the image's extension and is not an image.
    return name.startswith(".")


def _is_image(path: Path) -> bool:
    return path.suffix.lower() in IMAGE_SUFFIXES


def _main_of_chunk(path: Path) -> Path | None:
    """`<name>_00001` belongs to `<name>.oir`; the main file, if it is there."""
    match = _CHUNK_NAME.fullmatch(path.name)
    if match is None:
        return None
    wanted = f"{match['stem']}.oir".casefold()
    try:
        with os.scandir(path.parent) as entries:
            for entry in entries:
                if entry.name.casefold() == wanted and entry.is_file():
                    return Path(entry.path)
    except OSError:
        return None
    return None


def _images_in(folder: Path) -> list[Path]:
    with os.scandir(folder) as entries:
        found = [
            Path(entry.path) for entry in entries
            if not _hidden(entry.name) and entry.is_file() and _is_image(Path(entry.name))
        ]
    return sorted(found, key=lambda p: _natural_key(p.name))


def resolve(paths: list[str]) -> dict:
    """Sort dropped paths into images to open, plate folders, and leftovers.

    `skipped` names everything that will not be opened and why, so a drop of ten
    items that opens eight never leaves the other two unexplained.
    """
    files: list[str] = []
    seen: set[str] = set()
    plates: list[str] = []
    skipped: list[dict] = []

    def add(path: Path) -> None:
        # The same image can arrive twice: a chunk and its main file together,
        # or a file and the folder that holds it.
        key = os.path.normcase(os.path.realpath(path))
        if key not in seen:
            seen.add(key)
            files.append(str(path))

    def skip(path: Path, reason: str) -> None:
        skipped.append({"name": path.name or str(path), "reason": reason})

    for raw in paths:
        path = Path(raw)
        if not raw or not path.is_absolute():
            skip(path, "場所を特定できません")
            continue
        try:
            if path.is_dir():
                if find_matl(str(path)) is not None:
                    plates.append(str(path))
                    continue
                inside = _images_in(path)
                if not inside:
                    skip(path, "フォルダ直下に開ける画像がありません")
                for image in inside:
                    add(image)
            elif not path.is_file():
                skip(path, "ファイルが見つかりません")
            elif _hidden(path.name):
                skip(path, "対応していない形式です")
            elif _is_image(path):
                add(path)
            elif _CHUNK_NAME.fullmatch(path.name):
                main = _main_of_chunk(path)
                if main is None:
                    skip(path, "分割保存の続きだけでは開けません（本体の .oir が同じ場所にありません）")
                else:
                    add(main)
            else:
                skip(path, "対応していない形式です")
        except OSError as e:
            skip(path, f"読み取れません（{e.strerror or type(e).__name__}）")
    return {"files": files, "plates": plates, "skipped": skipped}


def selftest() -> int:
    """Prove the sorting on a folder shaped like the ones people drop."""
    import tempfile

    try:
        with tempfile.TemporaryDirectory() as d:
            root = Path(d).resolve()
            loose = root / "loose"
            matl = root / "matl"
            empty = root / "empty"
            for folder in (loose, matl, empty):
                folder.mkdir()
            for name in ("img_10.oir", "img_2.oir", "._img_2.oir", "notes.txt",
                         "big.oir", "big_00001", "big_00002", "photo.TIF", "orphan_00001"):
                (loose / name).write_bytes(b"x")
            (matl / "matl.omp2info").write_bytes(b"<x/>")
            (matl / "tile_0001.oir").write_bytes(b"x")

            def names(result: dict) -> list[str]:
                return [Path(p).name for p in result["files"]]

            by_folder = resolve([str(loose)])
            if names(by_folder) != ["big.oir", "img_2.oir", "img_10.oir", "photo.TIF"]:
                raise AssertionError(f"folder listing: {names(by_folder)}")
            if by_folder["skipped"] or by_folder["plates"]:
                raise AssertionError("a folder drop reported leftovers for ordinary contents")

            # A split file dropped whole is one image, not three.
            split = resolve([str(loose / n) for n in ("big_00002", "big.oir", "big_00001")])
            if names(split) != ["big.oir"] or split["skipped"]:
                raise AssertionError(f"split drop: {split}")

            # A dot in the name is not an extension.
            for name in ("x1.5 zoom.oir", "x1.5 zoom_00001"):
                (matl / name).write_bytes(b"x")
            dotted = resolve([str(matl / "x1.5 zoom_00001")])
            if names(dotted) != ["x1.5 zoom.oir"]:
                raise AssertionError(f"a part of a file with a dot in its name: {dotted}")

            # The order given is kept for files; only folders are sorted.
            ordered = resolve([str(loose / "img_10.oir"), str(loose / "img_2.oir")])
            if names(ordered) != ["img_10.oir", "img_2.oir"]:
                raise AssertionError(f"drop order changed: {names(ordered)}")

            mixed = resolve([
                str(matl), str(empty), str(loose / "notes.txt"),
                str(loose / "orphan_00001"), str(root / "gone.oir"), "relative.oir", "",
                str(loose / "._img_2.oir"),
            ])
            if mixed["files"] or mixed["plates"] != [str(matl)]:
                raise AssertionError(f"plate folder was not recognised: {mixed}")
            if len(mixed["skipped"]) != 7:
                raise AssertionError(f"an item vanished without a reason: {mixed['skipped']}")
    except Exception as e:
        print(f"selftest FAILED: dropped paths -> {type(e).__name__}: {e}", flush=True)
        return 28
    print("selftest: dropped paths OK (originals in place, chunks folded, leftovers named)",
          flush=True)
    return 0

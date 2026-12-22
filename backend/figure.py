"""Figure panels: rendered images in a labelled grid, as one picture or one PDF.

A figure is laid out once, in points on the printed page, as a list of pictures,
boxes and words. That list is then painted into pixels (PNG, TIFF, the preview)
or written to a PDF in which every picture, bar and label stays an object that a
drawing program can move and edit. With a single list, the preview and the two
kinds of file cannot disagree.

Sizes belong to the page and not to the pixels: an 8 pt label is 8 pt in print
whatever the resolution of the images around it.
"""

from __future__ import annotations

import hashlib
import math
import re
import tempfile
import threading
import unicodedata
import zlib
from collections.abc import Sequence
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont

import plate

PT_PER_MM = 72 / 25.4

Color = tuple[int, int, int]
BLACK: Color = (0, 0, 0)
WHITE: Color = (255, 255, 255)
_BORDER: Color = (128, 128, 128)

# Proportions of the label size.
_LINE = 1.2          # from one baseline to the next
_DESCENT = 0.21
_LABEL_GAP = 0.25    # between a label and the picture it names
_CAPS = 0.72         # height of a capital, and of a legend square
_BAR_TEXT = 0.875    # the scale bar's own label, a little smaller

#: Narrower than this a picture no longer shows anything.
_MIN_CELL = 5 * PT_PER_MM

#: Arial first, as on every scale bar here: the usual journal face, and it has
#: Greek and the micro sign. The Japanese-capable face of the plate PDF follows.
_FACES = ("Arial.ttf", "arial.ttf", "LiberationSans-Regular.ttf", "DejaVuSans.ttf")


@dataclass(frozen=True)
class Cell:
    """One picture of the grid, before it is rendered."""

    name: str              # used in messages only
    width: int             # pixels
    height: int
    label: str = ""        # printed above the picture
    bar_px: float = 0.0    # length of its scale bar in those pixels; 0 = none


@dataclass(frozen=True)
class Style:
    width: float           # of the page, in points like everything below
    font: float
    gap: float             # between pictures
    bar_text: str = ""     # "" draws the bar alone
    bar_color: Color = WHITE
    #: Left end and baseline as fractions of the picture; None = bottom left.
    bar_pos: tuple[float, float] | None = None


@dataclass(frozen=True)
class Picture:
    index: int             # of the cell it shows
    x: float
    y: float
    w: float
    h: float


@dataclass(frozen=True)
class Box:
    x: float
    y: float
    w: float
    h: float
    color: Color
    border: bool = False


@dataclass(frozen=True)
class Words:
    text: str
    x: float               # start of the baseline, or its middle when `centred`
    y: float
    size: float
    color: Color = BLACK
    centred: bool = False
    turned: bool = False   # reads from bottom to top
    edge: float = 0.0      # width of a contrasting outline


@dataclass(frozen=True)
class Page:
    width: float
    height: float
    items: tuple[Picture | Box | Words, ...]


# ---- Text -----------------------------------------------------------------


@lru_cache(maxsize=1)
def _faces() -> tuple[str, ...]:
    """Font files on this machine that can draw labels, preferred one first."""
    found = []
    for name in (*_FACES, plate.resolve_font_name()[0]):
        try:
            path = str(ImageFont.truetype(name, 24).path) if name else ""
        except OSError:
            continue
        if path and path not in found:
            found.append(path)
    return tuple(found)


@lru_cache(maxsize=64)
def _font(face: str, size: float) -> ImageFont.FreeTypeFont:
    return ImageFont.truetype(face, size)


@lru_cache(maxsize=1024)
def _face_for(text: str) -> str:
    """The first face that has every character: a box in a label is an error."""
    missing = text
    for face in _faces():
        missing = plate.glyph_gaps(_font(face, 24), text)
        if not missing:
            return face
    raise ValueError(f"このパソコンの書体では描けない文字があります: {missing}")


def clean(text: str) -> str:
    """One line of composed characters. File names often arrive decomposed."""
    return plate.normalize_text(unicodedata.normalize("NFC", " ".join(text.split())))


def text_width(text: str, size: float) -> float:
    return _font(_face_for(text), 1000).getlength(text) * size / 1000 if text else 0.0


def wrap(text: str, size: float, limit: float) -> list[str]:
    """`text` in lines no wider than `limit`, broken after a separator if possible.

    Nothing is dropped or abbreviated. A label cut short on a figure names
    something else.
    """
    lines: list[str] = []
    line = ""
    for char in text:
        if line and text_width((line + char).rstrip(), size) > limit:
            cut = max(line.rfind(mark) for mark in " /_-、") + 1 or len(line)
            lines.append(line[:cut].rstrip())
            line = line[cut:].lstrip()
        line += char
    if line.strip():
        lines.append(line.rstrip())
    if any(text_width(line, size) > limit + 1e-6 for line in lines):
        raise ValueError(f"「{text}」が入る幅がありません。文字を小さくするか、図の幅を広げてください。")
    return lines


# ---- Layout ---------------------------------------------------------------


def _outline(color: Color) -> Color:
    luminance = (0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]) / 255
    return BLACK if luminance > 0.45 else WHITE


def _scale_bar(cell: Cell, picture: Picture, style: Style) -> list[Box | Words]:
    """The bar of one picture. Refused, never shortened, when it does not fit."""
    size = style.font * _BAR_TEXT
    thickness, edge, pad = size * 0.17, size * 0.08, size * 0.7
    length = cell.bar_px * picture.w / cell.width
    widest = max(length, text_width(style.bar_text, size))
    above = size * 0.35 if style.bar_text else 0.0
    height = thickness + (above + size * _CAPS if style.bar_text else 0.0)
    if widest > picture.w - 2 * pad or height > picture.h - 2 * pad:
        raise ValueError(
            f"{cell.name}: スケールバー{f' {style.bar_text}' if style.bar_text else ''}が画像に収まりません。"
            "長さを短くするか、文字を小さくするか、図の幅を広げてください。")
    if style.bar_pos is None:
        left, bottom = picture.x + pad, picture.y + picture.h - pad
    else:
        left = picture.x + style.bar_pos[0] * picture.w
        bottom = picture.y + style.bar_pos[1] * picture.h
    left = min(max(left, picture.x + pad), picture.x + picture.w - pad - widest)
    bottom = min(max(bottom, picture.y + pad + height), picture.y + picture.h - pad)
    top = bottom - thickness
    items: list[Box | Words] = [
        Box(left - edge, top - edge, length + 2 * edge, thickness + 2 * edge,
            _outline(style.bar_color)),
        Box(left, top, length, thickness, style.bar_color),
    ]
    if style.bar_text:
        items.append(Words(style.bar_text, left, top - above, size, style.bar_color, edge=edge))
    return items


def lay_out(cells: Sequence[Cell], columns: int, style: Style,
            column_labels: Sequence[str] = (), row_labels: Sequence[str] = (),
            legend: Sequence[tuple[Color, str]] = ()) -> Page:
    """Place `cells`, row by row, on a page of the requested width.

    Every picture fills the width of its column and keeps its own proportions,
    so the page is as tall as its contents. ValueError when something cannot be
    placed legibly.
    """
    rows = math.ceil(len(cells) / columns)
    if not cells or len(column_labels) not in (0, columns) or len(row_labels) not in (0, rows):
        raise ValueError("図の行と列の数が、画像やラベルの数と合いません。")
    font, line = style.font, style.font * _LINE
    margin = max(style.gap, font * 0.3)

    def band(lines: int) -> float:
        return lines * line + font * _LABEL_GAP if lines else 0.0

    def baselines(edge: float, lines: Sequence[str]) -> list[tuple[str, float]]:
        """Lines stacked so that the last one sits just before `edge`."""
        last = edge - font * (_LABEL_GAP + _DESCENT)
        return [(text, last - (len(lines) - 1 - i) * line) for i, text in enumerate(lines)]

    # Row labels are turned, so the lines they need depend on the height of the
    # pictures, which depends on the width the labels leave over.
    turned_lines = 1 if any(row_labels) else 0
    while True:
        left = margin + band(turned_lines)
        cell_w = (style.width - left - margin - style.gap * (columns - 1)) / columns
        if cell_w < _MIN_CELL:
            raise ValueError("画像1枚の幅が5 mm未満になります。図の幅を広げるか、横に並べる数を減らしてください。")
        heights = [max(cell_w * cell.height / cell.width
                       for cell in cells[row * columns:(row + 1) * columns])
                   for row in range(rows)]
        turned = [wrap(label, font, height) for label, height in zip(row_labels, heights)]
        needed = max(map(len, turned), default=0)
        if needed <= turned_lines:
            break
        turned_lines = needed

    pictures: list[Picture] = []
    extras: list[Box | Words] = []
    y = margin

    if legend:
        side = font * _CAPS
        x = left
        baseline = y + side
        for color, label in legend:
            width = side + font * 0.35 + text_width(label, font)
            if width > style.width - left - margin:
                raise ValueError(f"凡例の「{label}」が図の幅に収まりません。")
            if x > left and x + width > style.width - margin:
                x, baseline = left, baseline + line
            extras.append(Box(x, baseline - side, side, side, color, border=True))
            extras.append(Words(label, x + side + font * 0.35, baseline, font))
            x += width + font * 1.2
        y = baseline + font * (_DESCENT + 0.5)

    headers = [wrap(label, font, cell_w) for label in column_labels]
    y += band(max(map(len, headers), default=0))
    for column, lines in enumerate(headers):
        middle = left + column * (cell_w + style.gap) + cell_w / 2
        extras += [Words(text, middle, base, font, centred=True) for text, base in baselines(y, lines)]

    for row in range(rows):
        members = list(enumerate(cells))[row * columns:(row + 1) * columns]
        captions = [wrap(cell.label, font, cell_w) for _, cell in members]
        y += band(max(map(len, captions)))
        for column, ((index, cell), lines) in enumerate(zip(members, captions)):
            x = left + column * (cell_w + style.gap)
            picture = Picture(index, x, y, cell_w, cell_w * cell.height / cell.width)
            pictures.append(picture)
            extras += [Words(text, x, base, font) for text, base in baselines(y, lines)]
            if cell.bar_px > 0:
                extras += _scale_bar(cell, picture, style)
        if turned:
            middle = y + heights[row] / 2
            extras += [Words(text, base, middle, font, centred=True, turned=True)
                       for text, base in baselines(left, turned[row])]
        y += heights[row] + style.gap
    return Page(style.width, y - style.gap + margin, (*pictures, *extras))


def text_page(lines: Sequence[str], width: float, font: float) -> Page:
    """Plain text on a page of its own, continuation lines indented."""
    margin, indent, line = font * 1.5, font * 1.5, font * 1.45
    items = []
    y = margin + font
    for text in lines:
        for i, part in enumerate(wrap(text, font, width - 2 * margin - indent)):
            items.append(Words(part, margin + (indent if i else 0.0), y, font))
            y += line
    return Page(width, y - line + font * _DESCENT + margin, tuple(items))


def native_scale(page: Page, cells: Sequence[Cell]) -> float:
    """Pixels per point at which the most detailed picture keeps every pixel."""
    return max(cells[item.index].width / item.w for item in page.items
               if isinstance(item, Picture))


def pixel_size(page: Page, scale: float) -> tuple[int, int]:
    return max(1, round(page.width * scale)), max(1, round(page.height * scale))


# ---- As pixels ------------------------------------------------------------


def reduced(picture: np.ndarray, size: tuple[int, int]) -> np.ndarray:
    """`picture` averaged down to `size` (width, height), so that every pixel counts."""
    if picture.shape[1::-1] == size:
        return picture
    return np.asarray(Image.fromarray(picture).resize(size, Image.Resampling.BOX))


def paint(page: Page, pictures: Sequence[np.ndarray], scale: float) -> np.ndarray:
    """The page as RGB pixels, `scale` of them to a point."""
    canvas = Image.new("RGB", pixel_size(page, scale), WHITE)
    draw = ImageDraw.Draw(canvas)
    for item in page.items:
        if isinstance(item, Picture):
            picture = Image.fromarray(pictures[item.index])
            size = max(1, round(item.w * scale)), max(1, round(item.h * scale))
            if picture.size != size:
                smaller = size[0] <= picture.width
                picture = picture.resize(
                    size, Image.Resampling.BOX if smaller else Image.Resampling.BICUBIC)
            canvas.paste(picture, (round(item.x * scale), round(item.y * scale)))
        elif isinstance(item, Box):
            x, y = round(item.x * scale), round(item.y * scale)
            w, h = max(1, round(item.w * scale)), max(1, round(item.h * scale))
            draw.rectangle((x, y, x + w - 1, y + h - 1), fill=item.color,
                           outline=_BORDER if item.border else None)
        else:
            font = _font(_face_for(item.text), item.size * scale)
            if item.turned:
                _paint_turned(canvas, item, font, scale)
                continue
            draw.text((item.x * scale, item.y * scale), item.text, font=font, fill=item.color,
                      anchor="ms" if item.centred else "ls",
                      stroke_width=round(item.edge * scale), stroke_fill=_outline(item.color))
    return np.asarray(canvas)


def _paint_turned(canvas: Image.Image, item: Words, font: ImageFont.FreeTypeFont,
                  scale: float) -> None:
    length = font.getlength(item.text)
    pad = math.ceil(item.size * scale)
    strip = Image.new("L", (math.ceil(length) + 2 * pad, 3 * pad), 0)
    ImageDraw.Draw(strip).text((pad, 2 * pad), item.text, fill=255, font=font, anchor="ls")
    # A quarter turn takes (u, v) to (v, width - 1 - u): the text now starts at
    # the bottom, `pad` above the lower end of the strip.
    start = item.y * scale + (length / 2 if item.centred else 0.0)
    corner = round(item.x * scale) - 2 * pad, round(start) + pad - strip.width
    canvas.paste(item.color, corner, strip.rotate(90, expand=True))


def save_pixels(path: str, pixels: np.ndarray, scale: float, description: str) -> None:
    """Write a PNG or TIFF that opens at its printed size."""
    dpi = scale * 72
    if path.endswith(".tif"):
        import tifffile
        tifffile.imwrite(path, pixels, photometric="rgb", resolution=(dpi, dpi),
                         resolutionunit="INCH", metadata=None,
                         description=description.encode("utf-8") or None)
        return
    from PIL.PngImagePlugin import PngInfo
    info = PngInfo()
    if description:
        info.add_itxt("Description", description)
    Image.fromarray(pixels).save(path, format="PNG", dpi=(dpi, dpi), pnginfo=info)


# ---- As a PDF -------------------------------------------------------------


_pdf_fonts: dict[str, str] = {}
#: A registered font collects the letters each document uses, so two documents
#: cannot be written at the same time.
_pdf_lock = threading.Lock()


def _pdf_font(face: str) -> str:
    """Name under which a font file is known to the PDF writer."""
    from reportlab.pdfbase import pdfmetrics, ttfonts
    if face not in _pdf_fonts:
        name = f"figure{len(_pdf_fonts)}"
        try:
            pdfmetrics.registerFont(ttfonts.TTFont(name, face))
        except ttfonts.TTFError as e:
            raise ValueError(
                f"書体 {Path(face).name} は PDF に埋め込めません。TIFF または PNG で保存してください。") from e
        _pdf_fonts[face] = name
    return _pdf_fonts[face]


class _NoMask(str):
    """No mask, but with a text of its own.

    The PDF writer recognises an image by its bytes and the text of its mask. By
    the bytes alone, an upright and a wide picture without any signal are the
    same image, and only the first was stored.
    """

    def __bool__(self) -> bool:
        return False


def write_pdf(path: str, pages: Sequence[Page], pictures: Sequence[np.ndarray],
              title: str) -> None:
    """Lossless pictures, vector bars and real text in embedded fonts."""
    with _pdf_lock:
        _write_pdf(path, pages, pictures, title)


def _write_pdf(path: str, pages: Sequence[Page], pictures: Sequence[np.ndarray],
               title: str) -> None:
    from reportlab import rl_config
    from reportlab.lib.colors import Color as PdfColor
    from reportlab.lib.utils import ImageReader
    from reportlab.pdfgen.canvas import Canvas

    def ink(color: Color) -> PdfColor:
        return PdfColor(*(value / 255 for value in color))

    rl_config.useA85 = 0    # binary streams: a fifth smaller, and checked as written
    # Without a first font the writer names Helvetica on every page, unembedded,
    # which journals refuse even when no letter uses it.
    faces = _faces()
    pdf = Canvas(path, pageCompression=1, initialFontName=_pdf_font(faces[0]) if faces else None)
    pdf.setTitle(title)
    pdf.setCreator("OIR Viewer")
    for page in pages:
        pdf.setPageSize((page.width, page.height))
        for item in page.items:
            if isinstance(item, Picture):
                picture = pictures[item.index]
                pdf.drawImage(ImageReader(Image.fromarray(picture)),
                              item.x, page.height - item.y - item.h, item.w, item.h,
                              mask=_NoMask(picture.shape))
            elif isinstance(item, Box):
                pdf.setFillColor(ink(item.color))
                pdf.setStrokeColor(ink(_BORDER))
                pdf.setLineWidth(0.4)
                pdf.rect(item.x, page.height - item.y - item.h, item.w, item.h,
                         stroke=int(item.border), fill=1)
            else:
                name = _pdf_font(_face_for(item.text))
                start = -text_width(item.text, item.size) / 2 if item.centred else 0.0
                # The outline first, then the letters on top of it. Each in a state
                # of its own: the writer does not know that a render mode outlives
                # its text, and would draw the letters as a second outline.
                for mode in ((1, 0) if item.edge else (0,)):
                    pdf.saveState()
                    pdf.translate(item.x, page.height - item.y)
                    if item.turned:
                        pdf.rotate(90)
                    pdf.setFillColor(ink(item.color))
                    pdf.setStrokeColor(ink(_outline(item.color)))
                    pdf.setLineWidth(2 * item.edge)
                    pdf.setLineJoin(1)
                    text = pdf.beginText(start, 0)
                    text.setFont(name, item.size)
                    text.setTextRenderMode(mode)
                    text.textOut(item.text)
                    pdf.drawText(text)
                    pdf.restoreState()
        pdf.showPage()
    pdf.save()


_PDF_IMAGE = re.compile(rb"<<([^<>]*/Subtype /Image[^<>]*)>>\s*stream\r?\n")


def _digest(width: int, height: int, data: bytes) -> tuple[int, int, bytes]:
    return width, height, hashlib.sha256(data).digest()


def check_pdf(path: str, pictures: Sequence[np.ndarray]) -> None:
    """Reopen a written PDF and find every picture in it, pixel for pixel."""
    body = Path(path).read_bytes()
    if not body.startswith(b"%PDF-") or b"%%EOF" not in body[-64:]:
        raise ValueError("作成したPDFを確認できませんでした。何も保存していません。")

    def number(key: bytes, entries: bytes) -> int:
        found = re.search(rb"/" + key + rb" (\d+)", entries)
        return int(found[1]) if found else -1

    stored = set()
    for match in _PDF_IMAGE.finditer(body):
        width, height, length = (number(key, match[1]) for key in (b"Width", b"Height", b"Length"))
        try:
            data = zlib.decompress(body[match.end():match.end() + length])
        except zlib.error:
            continue
        stored.add(_digest(width, height, data))
    wanted = {_digest(p.shape[1], p.shape[0], p.tobytes()) for p in pictures}
    if not wanted <= stored:
        raise ValueError("作成したPDFの画像が元の画像と一致しません。何も保存していません。")


# ---- Self-test ------------------------------------------------------------


def drawn_in_pdf(path: str) -> tuple[list, list, list[int]]:
    """What the first page of a PDF draws, measured in the file itself.

    Pictures as ((x, y, w, h), pixel bytes) and boxes as (x, y, w, h), in points
    from the lower left; and how each string is drawn, 0 filled or 1 outlined.
    """
    body = Path(path).read_bytes()
    names = dict(re.findall(rb"/(FormXob\.\w+) (\d+) 0 R", body))
    streams: dict[bytes, bytes] = {}
    page = b""
    for match in re.finditer(rb"\n(\d+) 0 obj\s*<<[^<>]*>>\s*stream\r?\n", body):
        try:
            streams[match[1]] = zlib.decompressobj().decompress(body[match.end():])
        except zlib.error:
            continue
        if not page and b" Tf" in streams[match[1]]:
            page = streams[match[1]]
    number = rb"(-?[\d.]+) "
    pictures = [
        (tuple(map(float, (x, y, w, h))), streams[names[name]]) for w, h, x, y, name
        in re.findall(number + rb"0 0 " + number * 3 + rb"cm\s+/(\S+) Do", page)]
    boxes = [tuple(map(float, box)) for box in re.findall(number * 4 + rb"re", page)]
    modes, mode, saved = [], 0, []
    for token in re.finditer(rb"(?<!\S)(?:q|Q|(\d) Tr|T[jJ])(?!\S)", re.sub(rb"\([^)]*\)", b"() ", page)):
        if token[0] == b"q":
            saved.append(mode)
        elif token[0] == b"Q":
            mode = saved.pop()
        elif token[1]:
            mode = int(token[1])
        else:
            modes.append(mode)
    return pictures, boxes, modes


def longest_run(pixels: np.ndarray, color: Color) -> int:
    """The longest horizontal line of exactly `color`: a painted bar, measured."""
    rows = (pixels == color).all(axis=2)
    return max(len(run) for row in rows
               for run in "".join("x" if hit else " " for hit in row).split(" "))


def selftest() -> int:
    """Return 0 when both kinds of file show the same, exact figure."""
    try:
        rng = np.random.default_rng(3)
        style = Style(width=300, font=8, gap=3, bar_text="50 μm")
        cells = [Cell("a", 120, 90, bar_px=40), Cell("b", 120, 90), Cell("c", 120, 90, bar_px=40)]
        pictures = [rng.integers(0, 256, (90, 120, 3), dtype=np.uint8) for _ in cells]
        page = lay_out(cells, 2, style, ["DAPI", "α-SMA"], ["Control", "群B"],
                       [((0, 0, 255), "DAPI"), ((0, 255, 0), "α-SMA")])
        scale = native_scale(page, cells)
        pixels = paint(page, pictures, scale)
        placed = [item for item in page.items if isinstance(item, Picture)]
        bar = next(item for item in page.items
                   if isinstance(item, Box) and item.color == WHITE and not item.border)
        if len(placed) != 3 or abs(bar.w * scale - 40) > 1e-6:
            raise AssertionError("a picture or the length of the scale bar is wrong")
        for item in placed:
            x, y = round(item.x * scale), round(item.y * scale)
            shown, source = pixels[y:y + 90, x:x + 120], pictures[item.index]
            # Only the picture with a bar may differ, and only around that bar.
            if item.index == 1 and not np.array_equal(shown, source):
                raise AssertionError("a picture without a bar was altered")
            if not np.array_equal(shown[:45, 60:], source[:45, 60:]):
                raise AssertionError("a picture was moved or resampled")
            painted = longest_run(shown, WHITE)
            if painted != (40 if cells[item.index].bar_px else 0):
                raise AssertionError(f"a painted bar is {painted} pixels long instead of 40")
        outside = pixels.copy()
        for item in placed:
            x, y = round(item.x * scale), round(item.y * scale)
            outside[y:y + 90, x:x + 120] = 255
        if outside[:, :round(placed[0].x * scale)].min() > 60:
            raise AssertionError("the row labels were not drawn")

        for bad in (lambda: lay_out([Cell("wide", 100, 100, bar_px=99)], 1, style),
                    lambda: lay_out(cells, 60, style, [], []),
                    lambda: lay_out(cells, 2, style, ["only one"]),
                    lambda: wrap("WWWW", 8, 2)):
            try:
                bad()
            except ValueError:
                continue
            raise AssertionError("an impossible layout was accepted")
        long = "sample-A_CD31/x20 long name"
        if "".join(wrap(long, 8, 40)).replace(" ", "") != long.replace(" ", ""):
            raise AssertionError("a wrapped label lost characters")

        with tempfile.TemporaryDirectory() as folder:
            path = str(Path(folder) / "figure.pdf")
            write_pdf(path, [page, text_page(["Range: CH1 0-4095"] * 3, 300, 7)], pictures, "t")
            check_pdf(path, pictures)
            written, boxes, modes = drawn_in_pdf(path)
            planned = {kind: [(item.x, page.height - item.y - item.h, item.w, item.h)
                              for item in page.items if isinstance(item, kind)]
                       for kind in (Picture, Box)}
            if (not np.allclose([place for place, _ in written], planned[Picture], atol=1e-3)
                    or [data for _, data in written] != [pictures[i].tobytes() for i in range(3)]):
                raise AssertionError("the PDF shows a picture in another place")
            if not np.allclose(boxes, planned[Box], atol=1e-3):
                raise AssertionError("a bar or a legend square of the PDF has another size")
            # Four labels, then each bar with its row label: outline, letters on top.
            if modes != [0] * 4 + [1, 0] + [0] + [1, 0] + [0]:
                raise AssertionError(f"PDF text is not drawn as planned: {modes}")
            # Without any signal two pictures have the same bytes whatever their shape.
            blank = [np.zeros((90, 120, 3), np.uint8), np.zeros((120, 90, 3), np.uint8)]
            write_pdf(path, [lay_out([Cell("wide", 120, 90, "a"), Cell("tall", 90, 120)], 2, style)],
                      blank, "t")
            check_pdf(path, blank)
            try:
                check_pdf(path, [blank[0] ^ 1])
            except ValueError:
                pass
            else:
                raise AssertionError("a PDF with other pixels passed the check")
            for name in ("figure.tif", "figure.png"):
                path = str(Path(folder) / name)
                save_pixels(path, pixels, scale, "Range: 群B")
                with Image.open(path) as saved:
                    saved.load()
                    if (not np.array_equal(np.asarray(saved.convert("RGB")), pixels)
                            or abs(float(saved.info["dpi"][0]) - scale * 72) > 0.1):
                        raise AssertionError(f"{name}: pixels or printed size differ")
    except Exception as e:
        print(f"selftest FAILED: figure -> {type(e).__name__}: {e}", flush=True)
        return 33
    print("selftest: figure OK (exact pictures, calibrated bar, same page as PDF and pixels)",
          flush=True)
    return 0

"""SVG -> EPS without a vendor tool.

RDKit's SVG is deliberately small: one white ``<rect>`` plus ``<path>`` elements
that only use M/L/Q/Z, stroked in a flat colour at a fixed width. That is exactly
the subset PostScript expresses directly, so EPS export needs no ChemDraw, no
Ghostscript and no rasterisation -- curves stay curves and the file opens in
Illustrator, Inkscape and every journal's production system.

The one real trap is the coordinate system: SVG counts y downward from the top,
PostScript counts it upward from the bottom, so every y is mirrored through the
page height before it is written.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

PT_PER_MM = 72.0 / 25.4

PATH_TOKEN = re.compile(r"[MLQZmlqz]|-?\d*\.?\d+(?:e-?\d+)?")


def _numbers(text):
    return [float(value) for value in re.findall(r"-?\d*\.?\d+(?:e-?\d+)?", text)]


def parse_style(style):
    """'fill:none;stroke:#000000;stroke-width:2.0px' -> dict."""
    out = {}
    for part in (style or "").split(";"):
        if ":" not in part:
            continue
        key, value = part.split(":", 1)
        out[key.strip().lower()] = value.strip()
    return out


def parse_color(value):
    """'#RRGGBB' / '#RGB' / 'none' -> (r, g, b) in 0..1, or None for none."""
    if not value or value.lower() == "none":
        return None
    match = re.match(r"#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})", value)
    if not match:
        return (0.0, 0.0, 0.0)
    digits = match.group(1)
    if len(digits) == 3:
        digits = "".join(ch * 2 for ch in digits)
    return tuple(int(digits[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def parse_path(d):
    """Yield (command, points) with absolute coordinates, Q kept as Q."""
    tokens = PATH_TOKEN.findall(d or "")
    index = 0
    command = None
    current = (0.0, 0.0)
    out = []
    while index < len(tokens):
        token = tokens[index]
        if token.isalpha():
            command = token.upper()
            index += 1
            if command == "Z":
                out.append(("Z", []))
                continue
            continue
        if command is None:
            break
        if command in ("M", "L"):
            if index + 1 >= len(tokens):
                break
            x = float(tokens[index])
            y = float(tokens[index + 1])
            index += 2
            current = (x, y)
            out.append(("M" if command == "M" and not out else ("L" if command == "M" else command),
                        [(x, y)]))
            if command == "M":
                command = "L"  # subsequent pairs are implicit lineto
        elif command == "Q":
            if index + 3 >= len(tokens):
                break
            cx = float(tokens[index])
            cy = float(tokens[index + 1])
            x = float(tokens[index + 2])
            y = float(tokens[index + 3])
            index += 4
            out.append(("Q", [(cx, cy), (x, y)]))
            current = (x, y)
        elif command in ("C",):
            if index + 5 >= len(tokens):
                break
            points = [(float(tokens[index + i]), float(tokens[index + i + 1]))
                      for i in (0, 2, 4)]
            index += 6
            out.append(("C", points))
            current = points[-1]
        else:
            index += 1
    return out


def _emit_path(segments, height, flip):
    """Turn parsed segments into PostScript path operators."""
    lines = ["newpath"]
    last = (0.0, 0.0)
    for command, points in segments:
        if command == "M":
            x, y = points[0]
            lines.append("%.3f %.3f moveto" % (x, flip(y, height)))
            last = (x, y)
        elif command == "L":
            x, y = points[0]
            lines.append("%.3f %.3f lineto" % (x, flip(y, height)))
            last = (x, y)
        elif command == "Q":
            (cx, cy), (x, y) = points
            # Quadratic -> cubic: C1 = P0 + 2/3(C-P0), C2 = P2 + 2/3(C-P2)
            x0, y0 = last
            c1x = x0 + 2.0 / 3.0 * (cx - x0)
            c1y = y0 + 2.0 / 3.0 * (cy - y0)
            c2x = x + 2.0 / 3.0 * (cx - x)
            c2y = y + 2.0 / 3.0 * (cy - y)
            lines.append("%.3f %.3f %.3f %.3f %.3f %.3f curveto" % (
                c1x, flip(c1y, height), c2x, flip(c2y, height), x, flip(y, height)))
            last = (x, y)
        elif command == "C":
            (c1x, c1y), (c2x, c2y), (x, y) = points
            lines.append("%.3f %.3f %.3f %.3f %.3f %.3f curveto" % (
                c1x, flip(c1y, height), c2x, flip(c2y, height), x, flip(y, height)))
            last = (x, y)
        elif command == "Z":
            lines.append("closepath")
    return lines


def flip(y, height):
    return height - y


def to_eps(svg_text, width_mm, height_mm=None, creator="dsh-chem"):
    """Convert an RDKit SVG document to EPS text."""
    width_pt = float(width_mm) * PT_PER_MM
    if height_mm is None:
        match = re.search(r"height=['\"]?([\d.]+)", svg_text or "")
        ratio = float(match.group(1)) / max(1.0, float(
            (re.search(r"width=['\"]?([\d.]+)", svg_text or "") or ["", "1"])[1]))
        height_mm = float(width_mm) * ratio
    height_pt = float(height_mm) * PT_PER_MM

    root = ET.fromstring(svg_text.encode("utf-8") if isinstance(svg_text, str) else svg_text)
    ns = "{http://www.w3.org/2000/svg}"

    # Everything is drawn in SVG pixel space; scale the whole page once.
    view_box = (root.get("viewBox") or "").split()
    if len(view_box) == 4:
        src_w = float(view_box[2]) or 1.0
        src_h = float(view_box[3]) or 1.0
    else:
        src_w = float(re.sub(r"[^\d.]", "", root.get("width") or "1") or 1.0)
        src_h = float(re.sub(r"[^\d.]", "", root.get("height") or "1") or 1.0)

    scale_x = width_pt / src_w
    scale_y = height_pt / src_h

    body = []
    for element in root.iter():
        tag = element.tag.replace(ns, "")
        style = parse_style(element.get("style"))
        if tag == "rect":
            fill = parse_color(style.get("fill", "#FFFFFF"))
            if fill:
                x = float(element.get("x") or 0)
                y = float(element.get("y") or 0)
                w = float(element.get("width") or src_w)
                h = float(element.get("height") or src_h)
                body.append("%.3f %.3f %.3f setrgbcolor" % fill)
                body.append("%.3f %.3f %.3f %.3f rectfill" % (
                    x, flip(y + h, src_h), w, h))
            continue
        if tag != "path":
            continue
        segments = parse_path(element.get("d"))
        if not segments:
            continue
        stroke = parse_color(style.get("stroke", "#000000"))
        fill = parse_color(style.get("fill", "none"))
        width = float(re.sub(r"[^\d.]", "", style.get("stroke-width", "1")) or 1)
        body.extend(_emit_path(segments, src_h, flip))
        if fill:
            body.append("%.3f %.3f %.3f setrgbcolor" % fill)
            body.append("fill")
        if stroke:
            body.append("%.3f %.3f %.3f setrgbcolor" % stroke)
            body.append("%.3f setlinewidth" % width)
            body.append("1 setlinecap 1 setlinejoin")
            body.append("stroke")

    # f-strings, not %-formatting: "%%" collapses to "%" under the % operator and
    # DSC comments must keep their double percent sign.
    header = [
        "%!PS-Adobe-3.0 EPSF-3.0",
        f"%%BoundingBox: 0 0 {round(width_pt)} {round(height_pt)}",
        f"%%HiResBoundingBox: 0 0 {width_pt:.3f} {height_pt:.3f}",
        f"%%Creator: {creator}",
        "%%Title: chemical structure",
        "%%LanguageLevel: 2",
        "%%EndComments",
        "%%BeginProlog",
        "/m { moveto } bind def",
        "%%EndProlog",
        "gsave",
        f"{scale_x:.6f} {scale_y:.6f} scale",
        "1 setlinejoin 1 setlinecap",
    ]
    footer = ["grestore", "showpage", "%%EOF", ""]
    return "\n".join(header + body + footer)

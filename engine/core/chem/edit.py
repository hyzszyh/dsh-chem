"""Editor services for the sidebar panel.

One subcommand, several actions, no new chem_* tool. The panel edits a structure
locally (atoms, bonds, coordinates) and needs the engine only for what RDKit
alone can answer: is this molecule valid, what is its InChIKey, lay it out
cleanly, and turn the canvas SVG into a print-ready PNG/PDF/TIFF at a real
physical width.

Why not a 16th tool: the tool table is a public contract (15 names, asserted by
test/w1_plugin_contract.mjs and tools/preflight.py). The editor is a different
transport -- the loopback bridge POSTs /edit -- so it lives beside the tools,
like probe and selfcheck, and the contract stays honest.
"""

from __future__ import annotations

import os
import re
import time
from pathlib import Path

from . import clean, mol as molmod, name_sys

MM_PER_INCH = 25.4


def _rdkit():
    from rdkit import Chem
    from rdkit.Chem import AllChem, Crippen, Descriptors, QED, rdMolDescriptors
    return Chem, AllChem, Crippen, Descriptors, QED, rdMolDescriptors


def _artifacts(kind="edit"):
    base = Path(os.environ.get("LOCALAPPDATA") or Path.home())
    folder = base / "dsh-chem" / "artifacts" / kind
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def _safe_stem(name, fallback="structure"):
    stem = re.sub(r"[^A-Za-z0-9._-]+", "-", str(name or "")).strip("-.")
    return stem[:60] or fallback


def _fail(code, message, hint=""):
    return {"ok": False, "failure": {"code": code, "message": message, "hint": hint}}


def _read_mol(text):
    """molblock -> RDKit mol, sanitized when possible.

    A structure being drawn on purpose can be invalid for a few seconds (that is
    what the red ring is for), so an unsanitized fallback is required: without it
    the editor could not even report what is wrong.
    """
    Chem, _, _, _, _, _ = _rdkit()
    block = str(text or "")
    if not block.strip():
        return None, False, "empty"
    mol = None
    try:
        mol = Chem.MolFromMolBlock(block, sanitize=True, removeHs=False)
    except Exception:
        mol = None
    if mol is not None:
        return mol, True, ""
    try:
        mol = Chem.MolFromMolBlock(block, sanitize=False, removeHs=False)
    except Exception as exc:  # noqa: BLE001 - the message is the report
        return None, False, type(exc).__name__ + ": " + str(exc)[:160]
    if mol is None:
        return None, False, "MolFromMolBlock returned None"
    return mol, False, "sanitization failed"


def _findings(mol, sanitized):
    if not sanitized:
        return [{"code": "sanitize-failed", "severity": "error",
                 "message": "RDKit 消毒没通过：价键、芳香性或电荷有矛盾",
                 "hint": "红色圈出的原子先改，再看这一条会不会自己消失"}]
    try:
        return clean._check(mol)
    except Exception as exc:  # noqa: BLE001
        return [{"code": "check-crashed", "severity": "warn",
                 "message": "体检器在这个结构上抛异常：" + type(exc).__name__ + ": " + str(exc)[:120]}]


def _analyze(payload):
    Chem, _, Crippen, Descriptors, QED, rdMolDescriptors = _rdkit()
    mol, sanitized, note = _read_mol(payload.get("mol"))
    if mol is None:
        return _fail("E06", "读不出这个 molblock", note or "检查计数行与原子块")
    data = {
        "atoms": mol.GetNumAtoms(),
        "bonds": mol.GetNumBonds(),
        "heavy_atoms": mol.GetNumHeavyAtoms(),
        "sanitized": sanitized,
        "note": note,
        "fragments": len(Chem.GetMolFrags(mol)),
        "charge": Chem.GetFormalCharge(mol),
        "findings": _findings(mol, sanitized),
    }
    if sanitized:
        try:
            data.update({
                "formula": molmod.formula(mol),
                "smiles": molmod.canonical(mol),
                "inchikey": molmod.inchikey(mol),
                "mw": round(Descriptors.MolWt(mol), 3),
                "exact_mass": round(Descriptors.ExactMolWt(mol), 6),
                "logp": round(Crippen.MolLogP(mol), 3),
                "tpsa": round(rdMolDescriptors.CalcTPSA(mol), 2),
                "hbd": rdMolDescriptors.CalcNumHBD(mol),
                "hba": rdMolDescriptors.CalcNumHBA(mol),
                "rings": rdMolDescriptors.CalcNumRings(mol),
                "qed": round(QED.qed(mol), 4),
                "stereocenters": len(Chem.FindMolChiralCenters(
                    mol, includeUnassigned=True, useLegacyImplementation=False)),
            })
        except Exception as exc:  # noqa: BLE001
            data["descriptor_error"] = type(exc).__name__ + ": " + str(exc)[:160]
        # 名字跟体检一起回来：读数条要当场显示中英文系统名，不该再跑一次引擎。
        try:
            named = _names_for(mol)
            data["names"] = {"system": named["system"], "system_en": named["system_en"],
                             "trivial": named["trivial"], "source": named["source"],
                             "chinese": named["chinese"], "english": named["english"]}
        except Exception as exc:  # noqa: BLE001
            data["names_error"] = type(exc).__name__ + ": " + str(exc)[:120]
    return {"ok": True, "channel": "rdkit", "data": data,
            "evidence": {"sanitized": sanitized}}


def _layout(payload):
    Chem, _, _, _, _, _ = _rdkit()
    mol, sanitized, note = _read_mol(payload.get("mol"))
    if mol is None:
        return _fail("E06", "读不出这个 molblock", note)
    from rdkit.Chem import rdDepictor
    try:
        rdDepictor.SetPreferCoordGen(True)
    except Exception:
        pass
    rdDepictor.Compute2DCoords(mol, canonOrient=True)
    block = Chem.MolToMolBlock(mol, kekulize=True, includeStereo=True, forceV3000=False)
    return {"ok": True, "channel": "rdkit",
            "data": {"mol": block, "atoms": mol.GetNumAtoms(), "bonds": mol.GetNumBonds(),
                     "smiles": Chem.MolToSmiles(mol),
                     "sanitized": sanitized, "note": note},
            "evidence": {"layout": "rdDepictor.Compute2DCoords(canonOrient=True)"}}


def _import(payload):
    Chem, _, _, _, _, _ = _rdkit()
    # molblock 的前三行是标题/程序/注释，首行常常是空的：先 strip 会把整块错位一行，
    # RDKit 随之读不出结构。所以原文留一份，只有 SMILES/名称那条路才去空白。
    raw = str(payload.get("source") or payload.get("text") or "")
    source = raw.strip()
    if not source:
        return _fail("missing-input", "需要 source（SMILES / 名称 / CAS / InChI / molblock）")
    if source.lstrip().startswith("<?xml") or "<CDXML" in source[:4000]:
        # A .cdxml is a document. ChemDraw's own reader lives in vendor.py and
        # already handles Order="1.5"/"2", so reuse it instead of inventing a
        # second parser that would drift.
        from . import vendor
        try:
            records = vendor._cdxml_records(source)
        except Exception as exc:  # noqa: BLE001 - the panel needs a readable reason
            return _fail("bad-cdxml", "CDXML 解不开：" + str(exc)[:160],
                         "确认是 ChemDraw 存的 .cdxml，不是 .cdx")
        if not records:
            return _fail("bad-cdxml", "CDXML 里没有能读的分子")
        carried = dict(payload)
        carried["mol"] = Chem.MolToMolBlock(records[0])
        laid = _layout(carried)
        if laid.get("ok") and len(records) > 1:
            laid["data"]["records"] = len(records)
            laid["warnings"] = ["这个 CDXML 里有 %d 个分子，载入了第一个" % len(records)]
        return laid
    if source.startswith("InChI="):
        # parse.handle() resolves names and SMILES but not InChI strings, so the
        # panel's "open a file" path would fail on a .inchi the moment a user
        # tried it. RDKit reads InChI natively; lay it out like any molblock.
        from rdkit.Chem import inchi as _inchi
        mol = _inchi.MolFromInchi(source.split()[0])
        if mol is None:
            return _fail("bad-inchi", "InChI 解不开", "确认是 InChI=1S/... 的完整字符串")
        carried = dict(payload)
        carried["mol"] = Chem.MolToMolBlock(mol)
        return _layout(carried)
    if "M  END" in source or "V2000" in source or "V3000" in source:
        # _layout 只认 payload["mol"]；这里原样把 molblock 递过去，
        # 否则布局器会读到空串并报 "empty"（第一版就是这样把 molblock 拒了）。
        carried = dict(payload)
        carried["mol"] = raw if raw.lstrip().startswith("\n") else source
        carried["mol"] = raw
        laid = _layout(carried)
        records = source.count("$$$$")
        if laid.get("ok") and records > 1:
            # Same behaviour as the CDXML branch: say which one was loaded
            # instead of silently dropping the rest.
            laid["data"]["records"] = records
            laid["warnings"] = ["这个 SDF 里有 %d 条记录，载入了第一条" % records]
        return laid
    from . import parse
    resolved = parse.handle({"source": source, "kind": payload.get("kind") or ""})
    if not resolved.get("ok"):
        return resolved
    smiles = (resolved.get("data") or {}).get("smiles") or ""
    if not smiles:
        return _fail("E06", "解析器没给出 SMILES", "换一个写法：SMILES、CAS 号或中文名")
    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return _fail("E06", "SMILES 解不开：" + smiles[:80])
    from rdkit.Chem import rdDepictor
    try:
        rdDepictor.SetPreferCoordGen(True)
    except Exception:
        pass
    rdDepictor.Compute2DCoords(mol, canonOrient=True)
    block = Chem.MolToMolBlock(mol, kekulize=True, includeStereo=True, forceV3000=False)
    return {"ok": True, "channel": resolved.get("channel") or "rdkit",
            "data": {"mol": block, "smiles": smiles, "input": source,
                     "inchikey": (resolved.get("data") or {}).get("inchikey"),
                     "formula": (resolved.get("data") or {}).get("formula")},
            "evidence": resolved.get("evidence")}


def _render(payload):
    """Canvas SVG -> PNG / PDF / TIFF at a real physical width.

    The SVG's own pixel width must not decide the page size: PyMuPDF maps px to
    points 1:1, so a 1004 px figure came out 354 mm wide in chem_draw before the
    same re-framing trick was applied. Same trap, same fix, shared code path.
    """
    import pymupdf
    svg = str(payload.get("svg") or "")
    if "<svg" not in svg:
        return _fail("missing-input", "需要画布导出的 SVG 文本")
    width_mm = float(payload.get("width_mm") or payload.get("widthMm") or 85)
    dpi = int(payload.get("dpi") or 300)
    fmt = str(payload.get("format") or "png").lower().lstrip(".")
    stem = _safe_stem(payload.get("name"), "figure")
    folder = _artifacts("edit")
    src = pymupdf.open(stream=svg.encode("utf-8"), filetype="svg")
    intermediate = pymupdf.open("pdf", src.convert_to_pdf())
    src_rect = intermediate[0].rect
    width_pt = width_mm * 72.0 / MM_PER_INCH
    height_pt = width_pt * (src_rect.height / max(1e-6, src_rect.width))
    out = pymupdf.open()
    page = out.new_page(width=width_pt, height=height_pt)
    page.show_pdf_page(page.rect, intermediate, 0)
    stamp = time.strftime("%H%M%S")
    target = folder / (stem + "-" + stamp + "." + ("tif" if fmt in ("tif", "tiff") else fmt))
    blob = None
    try:
        if fmt == "pdf":
            blob = out.tobytes()
        elif fmt == "png":
            blob = page.get_pixmap(dpi=dpi).tobytes("png")
        elif fmt in ("tif", "tiff"):
            pix = page.get_pixmap(dpi=dpi)
            from PIL import Image
            import io
            image = Image.open(io.BytesIO(pix.tobytes("png"))).convert("RGB")
            buffer = io.BytesIO()
            image.save(buffer, format="TIFF", dpi=(dpi, dpi))
            blob = buffer.getvalue()
        elif fmt == "svg":
            blob = svg.encode("utf-8")
        else:
            return _fail("bad-format", "不认识的格式：" + fmt, "png | pdf | tif | svg")
    finally:
        out.close()
        intermediate.close()
        src.close()
    px = {"w": round(width_mm / MM_PER_INCH * dpi), "h": round(height_pt / 72.0 * dpi)}
    data = {"format": fmt, "width_mm": width_mm,
            "height_mm": round(height_pt / 72.0 * MM_PER_INCH, 2),
            "dpi": dpi, "px": px, "bytes": len(blob)}
    if payload.get("inline"):
        # 面板里要自己弹「保存到…」对话框，所以只把字节送回去，不落盘。
        # 落盘路径仍然是默认行为：脚本和 chem_draw 需要可预测的产物位置。
        import base64
        data["base64"] = base64.b64encode(blob).decode("ascii")
        data["ext"] = "tif" if fmt in ("tif", "tiff") else fmt
        data["path"] = None
    else:
        target.write_bytes(blob)
        data["path"] = str(target)
    return {"ok": True, "channel": "pymupdf", "data": data,
            "evidence": {"pdf_page_pt": [round(width_pt, 2), round(height_pt, 2)]}}


def _store(payload):
    text = payload.get("text")
    if text is None:
        return _fail("missing-input", "需要 text")
    ext = str(payload.get("ext") or "mol").lower().lstrip(".")
    if ext not in ("mol", "sdf", "cdxml", "svg", "json", "txt", "smiles"):
        return _fail("bad-format", "不接受这个扩展名：" + ext,
                     "mol | sdf | cdxml | svg | json | txt | smiles")
    folder = _artifacts(str(payload.get("kind") or "edit"))
    stem = _safe_stem(payload.get("name"), "structure")
    if payload.get("inline"):
        return {"ok": True, "channel": "local",
                "data": {"text": str(text), "ext": ext, "bytes": len(str(text).encode("utf-8")),
                         "path": None}}
    target = folder / (stem + "." + ext)
    target.write_text(str(text), encoding="utf-8")
    return {"ok": True, "channel": "local",
            "data": {"path": str(target), "bytes": target.stat().st_size, "ext": ext}}


def _cdxml(payload):
    """molblock -> CDXML that keeps the bond orders.

    Measured on 2026-10-31: vendor._cdxml_document() writes correct
    Order="1.5"/"2" attributes, but vendor._read_native() — the reader used to
    "verify" it — ignores Order entirely, so a phenol came back as cyclohexanol
    and a count-only assertion (w1: reread === 1) could not see it. This writer
    therefore verifies what it actually wrote: every <b Order=...> is parsed back
    and compared with the molecule's bond orders, and the check is recorded in
    the envelope instead of being implied.

    Bond length in CDXML is not Å: ChemDraw's own minimal file uses 14.4 units
    per bond, so 1.5 Å maps to 14.4 (factor 9.6). vendor used 20/Å (bond = 30),
    which opens as a drawing twice the default size.
    """
    Chem, _, _, _, _, _ = _rdkit()
    mol, sanitized, note = _read_mol(payload.get("mol"))
    if mol is None:
        return _fail("E06", "读不出这个 molblock", note)
    from rdkit.Chem import AllChem
    work = Chem.Mol(mol)
    if work.GetNumConformers() == 0:
        AllChem.Compute2DCoords(work)
    conformer = work.GetConformer()
    factor = 9.6
    node_id = 1
    ids = {}
    nodes = []
    for atom in work.GetAtoms():
        point = conformer.GetAtomPosition(atom.GetIdx())
        ids[atom.GetIdx()] = node_id
        attrs = 'id="%d" p="%.2f %.2f"' % (node_id, point.x * factor, -point.y * factor)
        if atom.GetSymbol() != "C":
            attrs += ' Element="%d"' % atom.GetAtomicNum()
        if atom.GetFormalCharge():
            attrs += ' Charge="%d"' % atom.GetFormalCharge()
        if atom.GetNumRadicalElectrons():
            attrs += ' Radical="%d"' % atom.GetNumRadicalElectrons()
        nodes.append("<n %s/>" % attrs)
        node_id += 1
    edges = []
    expectations = []
    bond_id = 1
    for bond in work.GetBonds():
        order = {Chem.BondType.SINGLE: "1", Chem.BondType.DOUBLE: "2",
                 Chem.BondType.TRIPLE: "3", Chem.BondType.AROMATIC: "1.5"}.get(
                     bond.GetBondType(), "1")
        if bond.GetBondDir() in (Chem.BondDir.BEGINWEDGE, Chem.BondDir.BEGINDASH):
            pass
        edges.append('<b id="%d" B="%d" E="%d" Order="%s"/>'
                     % (bond_id, ids[bond.GetBeginAtomIdx()], ids[bond.GetEndAtomIdx()], order))
        expectations.append(order)
        bond_id += 1
    width = max(540.0, (max([abs(p) for p in (0.0,)]) + 40.0))
    if work.GetNumAtoms():
        xs = [conformer.GetAtomPosition(i).x * factor for i in range(work.GetNumAtoms())]
        ys = [-conformer.GetAtomPosition(i).y * factor for i in range(work.GetNumAtoms())]
        width = max(200.0, (max(xs) - min(xs)) + 80.0)
        height = max(200.0, (max(ys) - min(ys)) + 80.0)
        shift_x = 40.0 - min(xs)
        shift_y = 40.0 - min(ys)
        nodes = []
        node_id = 1
        for atom in work.GetAtoms():
            point = conformer.GetAtomPosition(atom.GetIdx())
            ids[atom.GetIdx()] = node_id
            attrs = 'id="%d" p="%.2f %.2f"' % (node_id, point.x * factor + shift_x, -point.y * factor + shift_y)
            if atom.GetSymbol() != "C":
                attrs += ' Element="%d"' % atom.GetAtomicNum()
            if atom.GetFormalCharge():
                attrs += ' Charge="%d"' % atom.GetFormalCharge()
            if atom.GetNumRadicalElectrons():
                attrs += ' Radical="%d"' % atom.GetNumRadicalElectrons()
            nodes.append("<n %s/>" % attrs)
            node_id += 1
        edges = []
        bond_id = 1
        for bond in work.GetBonds():
            order = {Chem.BondType.SINGLE: "1", Chem.BondType.DOUBLE: "2",
                     Chem.BondType.TRIPLE: "3", Chem.BondType.AROMATIC: "1.5"}.get(
                         bond.GetBondType(), "1")
            edges.append('<b id="%d" B="%d" E="%d" Order="%s"/>'
                         % (bond_id, ids[bond.GetBeginAtomIdx()], ids[bond.GetEndAtomIdx()], order))
            bond_id += 1
    else:
        height = 200.0
    # ChemDraw 的默认键长就是 14.4 个单位，而这里按 9.6 单位/Å 缩放，
    # 1.5 Å 的键正好落在 14.4。显式写出来，打开时才不会缩成半张纸或撑成两倍。
    body = ('<?xml version="1.0" encoding="UTF-8"?>\n'
            '<CDXML Name="dsh-chem"><page id="1" BoundingBox="0 0 %.2f %.2f">\n'
            '<fragment id="1" BondLength="%.1f">\n  %s\n  %s\n</fragment>\n</page></CDXML>\n'
            % (width, height, factor * 1.5, "\n  ".join(nodes), "\n  ".join(edges)))
    folder = _artifacts("edit")
    stem = _safe_stem(payload.get("name"), "structure")
    # An explicit out wins: merge/split and scripts need a predictable path, and
    # silently landing in artifacts made a caller-supplied destination look ignored.
    explicit = str(payload.get("out") or "")
    inline = bool(payload.get("inline"))
    if explicit and not inline:
        target = Path(explicit)
        target.parent.mkdir(parents=True, exist_ok=True)
    else:
        target = folder / (stem + ".cdxml")
    if not inline:
        target.write_text(body, encoding="utf-8")
    written = re.findall(r'Order="([^"]+)"', body)
    # 量出来的几何键长，用来证明 BondLength 的声明不是装饰。
    positions = {int(m.group(1)): (float(m.group(2)), float(m.group(3)))
                 for m in re.finditer(r'<n id="(\d+)" p="(-?[\d.]+) (-?[\d.]+)"', body)}
    lengths = []
    for match in re.finditer(r'<b id="\d+" B="(\d+)" E="(\d+)"', body):
        first = positions.get(int(match.group(1)))
        second = positions.get(int(match.group(2)))
        if first and second:
            lengths.append(((first[0] - second[0]) ** 2 + (first[1] - second[1]) ** 2) ** 0.5)
    matched = written == expectations
    mean_length = round(sum(lengths) / len(lengths), 3) if lengths else 0.0
    return {"ok": True, "channel": "native-cdxml",
            "data": {"path": None if inline else str(target),
                     "bytes": len(body.encode("utf-8")),
                     "text": body if inline else None,
                     "ext": "cdxml",
                     "atoms": work.GetNumAtoms(), "bonds": work.GetNumBonds(),
                     "orders": written, "bond_orders_preserved": matched,
                     "bond_length": round(factor * 1.5, 1), "mean_bond_length": mean_length},
            "evidence": {"verified": "orders parsed back out of the file; geometry measured",
                         "bond_length_units": round(factor * 1.5, 1),
                         "mean_bond_length": mean_length}}


def _recognize(payload):
    """Picture -> editable structure.

    The panel drops a screenshot and expects something it can drag atoms on, so
    this returns the same shape as `import` (laid-out molblock + SMILES) plus the
    recognition evidence. Base64 data URLs and absolute paths both work; the
    base64 path writes a temp file because every reader takes a path.
    """
    import base64
    import tempfile

    raw = str(payload.get("image") or payload.get("data") or "")
    path = str(payload.get("path") or "")
    if raw.startswith("data:"):
        raw = raw.split(",", 1)[-1]
    if raw:
        try:
            blob = base64.b64decode(raw, validate=False)
        except Exception as exc:
            return _fail("bad-image", "图片 base64 解不开：" + str(exc)[:120])
        suffix = str(payload.get("suffix") or ".png")
        # The host's child process can lose access to the platform temp dir
        # ("No usable temporary directory"); artifacts is known writable.
        scratch = os.path.join(os.environ.get("LOCALAPPDATA", ""), "dsh-chem",
                               "artifacts", "scratch")
        try:
            os.makedirs(scratch, exist_ok=True)
        except Exception:
            scratch = None
        handle = tempfile.NamedTemporaryFile(prefix="panel-ocr-", suffix=suffix,
                                             delete=False, dir=scratch)
        handle.write(blob)
        handle.close()
        path = handle.name
    if not path or not os.path.isfile(path):
        return _fail("no-image", "没有拿到图片", "传 image(base64) 或 path")

    def _trace(message):
        import sys as _sys
        if os.environ.get("CHEM_TRACE"):
            _sys.stderr.write("[recognize] " + message + chr(10))
            _sys.stderr.flush()

    _trace("image path ok: " + path)
    from . import parse
    _trace("parse imported")
    result = parse.handle({"kind": "image", "source": path,
                           "engines": payload.get("engines")})
    _trace("parse done ok=%s" % result.get("ok"))
    if not result.get("ok"):
        return result
    best = result["data"]["best"]
    # Reuse import so the panel receives a laid-out molblock, not bare SMILES.
    laid = _import({"source": best.get("smiles") or "", "kind": "smiles"})
    if not laid.get("ok"):
        return laid
    laid["data"]["recognition"] = {
        "smiles": best.get("smiles"),
        "inchikey": best.get("inchikey"),
        "formula": best.get("formula"),
        "votes": best.get("votes"),
        "sources": best.get("sources"),
        "confidence": best.get("confidence"),
        "needs_confirmation": result["data"].get("needs_confirmation"),
        "candidates": result["data"].get("candidates"),
        "engine_ms": result["data"].get("engine_ms"),
        "image": path,
    }
    laid["warnings"] = list(result.get("warnings") or [])
    return laid


def _merge(payload):
    """Several local documents -> one. Pure Python: cdxml is XML, sdf is text.

    These two lived in chem_vendor until now, which made a plain XML merge look
    like a ChemDraw feature and turned every failure into "vendor missing".
    cdx (binary) is still refused here with a pointer to chem_vendor.
    """
    from . import vendor as vendormod

    paths = payload.get("paths") or payload.get("inputs") or []
    if isinstance(paths, str):
        paths = [p.strip() for p in paths.replace(",", chr(10)).splitlines() if p.strip()]
    if not paths:
        return _fail("missing-input", "需要 paths 列表")
    out = payload.get("out") or ""
    if not out:
        return _fail("missing-input", "需要 out（合并后的文件路径）")
    suffix = Path(out).suffix.lower().lstrip(".")
    if suffix not in ("cdxml", "sdf"):
        return _fail("bad-format", "合并只支持 cdxml / sdf 输出",
                     "cdx 是厂商格式，先用 chem_vendor do=read 转成 cdxml")

    mols, names, problems = [], [], []
    for path in paths:
        if vendormod._format_of(path) == "cdx":
            problems.append({"path": path, "error": "cdx 是厂商格式，先用 chem_vendor do=read"})
            continue
        try:
            found = vendormod._read_native(path)
        except Exception as exc:  # noqa: BLE001
            problems.append({"path": path, "error": str(exc)[:120]})
            continue
        if not found:
            problems.append({"path": path, "error": "读不出结构"})
            continue
        for m in found:
            mols.append(m)
            names.append(Path(path).stem)
    if not mols:
        return _fail("nothing-to-merge", "没有可合并的结构", str(problems)[:200])

    target = Path(out)
    target.parent.mkdir(parents=True, exist_ok=True)
    if suffix == "cdxml":
        body = vendormod._cdxml_document(mols, names)
        target.write_text(body, encoding="utf-8")
        parsed = vendormod._read_native(target)
        data = {"path": str(target), "count": len(mols), "bytes": len(body),
                "mergedFrom": len(paths), "problems": problems, "reread": len(parsed)}
        channel = "native-cdxml"
    else:
        from rdkit import Chem
        from rdkit.Chem import AllChem
        # RDKit's SDWriter cannot open a non-ASCII path on this host (measured:
        # "Bad output file" under D:\成果存放—学术\...). Compose the records and
        # write the text ourselves: same bytes, no path handling in RDKit.
        blocks = []
        for index, m in enumerate(mols):
            AllChem.Compute2DCoords(m)
            m.SetProp("_Name", names[index] if index < len(names) else "mol-%d" % (index + 1))
            blocks.append(Chem.MolToMolBlock(m) + "$$$$" + chr(10))
        target.write_text("".join(blocks), encoding="utf-8")
        data = {"path": str(target), "count": len(mols),
                "bytes": target.stat().st_size,
                "mergedFrom": len(paths), "problems": problems}
        channel = "rdkit"
    result = {"ok": True, "channel": channel, "data": data}
    if problems:
        result["warnings"] = ["%d 个输入读不出来，已跳过" % len(problems)]
    return result


def _split(payload):
    """One local document -> one file per record. Same reasoning as _merge."""
    from . import vendor as vendormod

    path = payload.get("path") or ""
    outdir = payload.get("outDir") or payload.get("out") or ""
    if not path or not outdir:
        return _fail("missing-input", "需要 path 和 outDir")
    if vendormod._format_of(path) == "cdx":
        return _fail("not-vendor-format", "cdx 是厂商格式",
                     "先用 chem_vendor do=read 转成 cdxml 再拆")
    mols = vendormod._read_native(path)
    if not mols:
        return _fail("unreadable", "读不出结构：" + path)
    suffix = (payload.get("format") or Path(path).suffix.lstrip(".") or "cdxml").lower()
    if suffix not in ("cdxml", "sdf"):
        return _fail("bad-format", "拆分只支持 cdxml / sdf 输出")
    target_dir = Path(outdir)
    target_dir.mkdir(parents=True, exist_ok=True)
    stem = Path(path).stem
    written = []
    if suffix == "sdf":
        from rdkit import Chem
        from rdkit.Chem import AllChem
        for index, m in enumerate(mols, start=1):
            target = target_dir / ("%s-%02d.sdf" % (stem, index))
            AllChem.Compute2DCoords(m)
            # Same non-ASCII path trap as _merge: write the text, not via SDWriter.
            target.write_text(Chem.MolToMolBlock(m) + "$$$$" + chr(10), encoding="utf-8")
            written.append(str(target))
    else:
        for index, m in enumerate(mols, start=1):
            target = target_dir / ("%s-%02d.cdxml" % (stem, index))
            target.write_text(vendormod._cdxml_document([m], ["part-%d" % index]),
                              encoding="utf-8")
            written.append(str(target))
    return {"ok": True, "channel": "native",
            "data": {"path": path, "parts": len(written), "files": written}}


_DICT_INDEX = None


def _dictionary_index():
    """InChIKey -> 字典里的名字。149 条 SMILES 只解析一次，别每次分析都重来。"""
    global _DICT_INDEX
    if _DICT_INDEX is None:
        from rdkit import Chem
        from . import parse
        table = {}
        for label, text in parse.DICTIONARY:
            try:
                other = Chem.MolFromSmiles(text)
            except Exception:  # noqa: BLE001
                continue
            if other is None:
                continue
            bucket = table.setdefault(Chem.MolToInchiKey(other), [])
            if label not in bucket:
                bucket.append(label)
        _DICT_INDEX = table
    return _DICT_INDEX


def is_chinese(text):
    return any("\u4e00" <= ch <= "\u9fff" for ch in text)


def _names_for(mol):
    """一条结构的全部名字：系统名（中/英）+ 字典里的俗名。"""
    from rdkit import Chem

    key = Chem.MolToInchiKey(mol)
    names = _dictionary_index().get(key, [])
    system_zh, system_en = name_sys.both(mol)
    chinese = [n for n in names if is_chinese(n)]
    if system_zh and system_zh not in chinese:
        chinese.append(system_zh)
    english = [n for n in names if not is_chinese(n)]
    trivial = [n for n in names if n not in (system_zh, system_en)]
    source = "dictionary" if names else ("rule" if system_zh else "none")
    return {"inchikey": key, "names": names, "chinese": chinese, "english": english,
            "system": system_zh, "system_en": system_en, "trivial": trivial,
            "source": source}


def _name(payload):
    """Structure -> names.

    系统名由 name_sys 按结构规则生成（中英各一份）；字典里的俗名另算一份，
    命中的话一起返回，由界面决定主次。
    """
    from rdkit import Chem

    smiles = str(payload.get("smiles") or "")
    if not smiles and payload.get("mol"):
        built = Chem.MolFromMolBlock(str(payload["mol"]), sanitize=True)
        if built is not None:
            smiles = Chem.MolToSmiles(built)
    mol = Chem.MolFromSmiles(smiles or "")
    if mol is None:
        return _fail("E06", "解不出结构", "传 smiles 或 molblock")

    data = _names_for(mol)
    data["smiles"] = smiles
    if payload.get("network"):
        try:
            import json as _json
            import urllib.request
            url = ("https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/inchikey/%s"
                   "/property/IUPACName,Title/JSON" % data["inchikey"])
            with urllib.request.urlopen(url, timeout=8) as response:
                body = _json.loads(response.read().decode("utf-8"))
            props = (body.get("PropertyTable") or {}).get("Properties") or [{}]
            data["iupac"] = props[0].get("IUPACName")
            data["title"] = props[0].get("Title")
        except Exception as exc:  # noqa: BLE001 - network is optional by design
            data["iupacError"] = str(exc)[:120]
    return {"ok": True, "channel": "dictionary" if data["names"] else "inchikey-only",
            "data": data}



def _three_d(payload):
    """Flat structure -> 3D conformer, with coordinates the panel can project.

    Returns the molblock and xyz as text plus the atom/bond tables: the panel has
    no WebGL, so it rotates a plain orthographic projection instead of shipping a
    renderer. Geometry is ETKDGv3 + MMFF, the same path chem_draw view=3d uses.
    """
    from rdkit import Chem
    from rdkit.Chem import AllChem

    smiles = str(payload.get("smiles") or "")
    if not smiles and payload.get("mol"):
        built = Chem.MolFromMolBlock(str(payload["mol"]), sanitize=True)
        if built is not None:
            smiles = Chem.MolToSmiles(built)
    mol = Chem.MolFromSmiles(smiles or "")
    if mol is None:
        return _fail("E06", "解不出结构", "传 smiles 或 molblock")

    # conformers > 1 时生成多个构象、各自 MMFF 优化、按能量排序；面板据此列清单。
    want = max(1, min(10, int(payload.get("conformers") or 1)))
    poses = []
    for attempt in range(want):
        work = Chem.AddHs(mol)
        params = AllChem.ETKDGv3()
        params.randomSeed = 0xF00D + attempt * 7919
        code = AllChem.EmbedMolecule(work, params)
        if code != 0:
            code = AllChem.EmbedMolecule(work, randomSeed=42 + attempt, useRandomCoords=True)
        if code != 0:
            continue
        energy = None
        try:
            props = AllChem.MMFFGetMoleculeProperties(work)
            field = AllChem.MMFFGetMoleculeForceField(work, props)
            field.Minimize(maxIts=400)
            energy = round(float(field.CalcEnergy()), 3)
        except Exception:  # noqa: BLE001 - geometry is still usable without MMFF
            try:
                AllChem.MMFFOptimizeMolecule(work, maxIters=400)
            except Exception:
                energy = None
        poses.append((energy, work))
    if not poses:
        return _fail("E3D", "ETKDG 生成不出 3D 构象", "换个 SMILES 或先做一次清洁布局")
    poses.sort(key=lambda item: (item[0] is None, item[0] if item[0] is not None else 0.0))
    best_energy, work = poses[0]

    conformer = work.GetConformer()
    atoms = []
    for index, atom in enumerate(work.GetAtoms()):
        position = conformer.GetAtomPosition(index)
        atoms.append({"i": index, "el": atom.GetSymbol(),
                      "x": round(position.x, 3), "y": round(position.y, 3),
                      "z": round(position.z, 3)})
    bonds = []
    for bond in work.GetBonds():
        bonds.append({"a": bond.GetBeginAtomIdx(), "b": bond.GetEndAtomIdx(),
                      "order": int(round(bond.GetBondTypeAsDouble()))})
    xyz = "%d\n%s\n" % (work.GetNumAtoms(), smiles) + "\n".join(
        "%s %.4f %.4f %.4f" % (a["el"], a["x"], a["y"], a["z"]) for a in atoms)
    listing = []
    for rank, (energy, pose) in enumerate(poses):
        conf = pose.GetConformer()
        listing.append({
            "rank": rank + 1,
            "energy": energy,
            "relative": None if (energy is None or best_energy is None) else round(energy - best_energy, 3),
            "atoms": [{"i": i, "el": atom.GetSymbol(),
                       "x": round(conf.GetAtomPosition(i).x, 3),
                       "y": round(conf.GetAtomPosition(i).y, 3),
                       "z": round(conf.GetAtomPosition(i).z, 3)}
                      for i, atom in enumerate(pose.GetAtoms())],
        })
    return {"ok": True, "channel": "rdkit",
            "data": {"smiles": smiles, "atoms": atoms, "bonds": bonds,
                     "count": work.GetNumAtoms(),
                     "energy": best_energy, "conformers": listing,
                     "mol": Chem.MolToMolBlock(work), "xyz": xyz},
            "evidence": {"method": "ETKDGv3 + MMFF94"}}

def _export(payload):
    """molblock -> text in another format, without touching the disk.

    The panel hands the canvas over and gets text back: SMILES, InChI, InChIKey,
    formula or an SDF record. Nothing is written, so this works before the user
    has picked a destination -- the browser decides where it lands.
    """
    Chem, _, _, _, _, rdMolDescriptors = _rdkit()
    block = str(payload.get("mol") or "")
    fmt = str(payload.get("format") or "smiles").lower()
    mol = Chem.MolFromMolBlock(block, sanitize=True, removeHs=False)
    if mol is None:
        return _fail("E06", "molblock 解不开", "先把画布导出成 .mol 看看")
    if fmt == "smiles":
        text, ext, media = Chem.MolToSmiles(mol), "smi", "text/plain"
    elif fmt == "inchi":
        from rdkit.Chem import inchi as _inchi
        text, ext, media = _inchi.MolToInchi(mol), "inchi", "text/plain"
    elif fmt == "inchikey":
        from rdkit.Chem import inchi as _inchi
        text, ext, media = _inchi.MolToInchiKey(mol), "txt", "text/plain"
    elif fmt == "formula":
        text, ext, media = rdMolDescriptors.CalcMolFormula(mol), "txt", "text/plain"
    elif fmt == "sdf":
        mol.SetProp("_Name", str(payload.get("name") or "structure"))
        text = Chem.MolToMolBlock(mol) + "$$$$" + chr(10)
        ext, media = "sdf", "chemical/x-mdl-sdfile"
    elif fmt == "mol":
        text, ext, media = Chem.MolToMolBlock(mol), "mol", "chemical/x-mdl-molfile"
    else:
        return _fail("bad-format", "不认识的导出格式：" + fmt,
                     "smiles | inchi | inchikey | formula | sdf | mol")
    return {"ok": True, "channel": "rdkit",
            "data": {"format": fmt, "text": text, "ext": ext, "media": media,
                     "bytes": len(text.encode("utf-8"))}}


def _mcs_map(payload):
    """N 个结构 -> 共同骨架 + 每个分子命中的原子下标（面板据此高亮）。"""
    from rdkit import Chem
    from rdkit.Chem import rdFMCS

    texts = payload.get("mols") or payload.get("smilesList") or payload.get("smiles") or []
    if isinstance(texts, str):
        texts = [texts]
    molecules = []
    for text in texts:
        source = str(text or "").strip()
        if not source:
            continue
        if "M  END" in source or "\n" in source:
            built = Chem.MolFromMolBlock(source, sanitize=True)
        else:
            built = Chem.MolFromSmiles(source)
        if built is not None:
            molecules.append(built)
    if len(molecules) < 2:
        return _fail("needs-two", "MCS 至少需要两个能解析的结构")
    found = rdFMCS.FindMCS(molecules, timeout=int(payload.get("timeoutSeconds") or 10),
                           completeRingsOnly=True, ringMatchesRingOnly=True)
    if not found.smartsString or not found.numAtoms:
        return {"ok": True, "channel": "rdkit",
                "data": {"smarts": "", "num_atoms": 0, "count": len(molecules),
                         "atoms": [[] for _ in molecules], "note": "没有共同骨架"},
                "evidence": {"method": "rdFMCS"}}
    pattern = Chem.MolFromSmarts(found.smartsString)
    hits = []
    for mol in molecules:
        matched = mol.GetSubstructMatches(pattern, uniquify=True)
        hits.append(sorted(matched[0]) if matched else [])
    return {"ok": True, "channel": "rdkit",
            "data": {"smarts": found.smartsString, "num_atoms": found.numAtoms,
                     "count": len(molecules), "atoms": hits},
            "evidence": {"method": "rdFMCS + GetSubstructMatches"}}


ACTIONS = {
    "analyze": _analyze,
    "layout": _layout,
    "import": _import,
    "render": _render,
    "store": _store,
    "cdxml": _cdxml,
    "recognize": _recognize,
    "export": _export,
    "merge": _merge,
    "split": _split,
    "name": _name,
    "three_d": _three_d,
    "mcs_map": _mcs_map,
}


def handle(payload):
    action = str(payload.get("action") or "").strip().lower()
    handler = ACTIONS.get(action)
    if handler is None:
        return _fail("unknown-action", "不认识的 action：" + (action or "(空)"),
                     "analyze | layout | import | render | store | cdxml")
    try:
        return handler(payload)
    except molmod.MolError as exc:
        return _fail(exc.code, exc.message, exc.hint)
    except Exception as exc:  # noqa: BLE001 - the panel needs a readable reason
        return _fail("E99", type(exc).__name__ + ": " + str(exc)[:300])
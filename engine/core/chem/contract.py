"""Adapter between the tool surface and the engine handlers.

The two halves of this plugin named their arguments independently: lib/index.js
speaks op / data / target / kind / input, while the handlers speak action / path
/ labelColumn / smiles. Nothing translated between them, so every mismatch landed
on a handler default instead of an error. That is how ``op=sim`` ran a
*substructure* search (action defaulted to search, mode to substructure), how
``op=dedupe`` returned the whole library, and how ``op=import`` answered an empty
filter: three calls that all looked green.

Normalising here -- in the one function every tool call passes through -- keeps
the model-visible schema unchanged and makes each op arrive at the action it
names. An op this adapter does not know is an error, never a default: a tool that
answers a question you did not ask is worse than one that refuses.

Rules:
  * never drop a key; engine-only keys pass through untouched
  * map only what the tool surface actually sends
  * unknown op/mode -> {"ok": False, "failure": {...}} with a code and a hint
"""
from __future__ import annotations

import json
from pathlib import Path

_LIST_SUFFIXES = (".csv", ".sdf", ".sd", ".mol", ".smi", ".smiles", ".txt", ".tsv")

DB_OPS = {
    "import": "add", "add": "add", "load": "add", "ingest": "add",
    "get": "get", "fetch": "get",
    "sub": "sub", "substructure": "sub", "smarts": "sub",
    "sim": "sim", "similar": "sim", "similarity": "sim",
    "search": "search", "query": "search", "filter": "filter",
    "dedupe": "dedupe", "dedup": "dedupe", "uniq": "dedupe",
    "list": "list", "stats": "stats", "path": "path",
    "export": "export", "remove": "remove", "delete": "remove",
}

SPECTRA_KINDS = {
    "nmr": "predict", "nmr1h": "predict", "1h": "predict", "h1": "predict",
    "nmr13c": "predict", "13c": "predict", "c13": "predict",
    "predict": "predict", "table": "predict",
    "ms": "ms", "mass": "ms", "hrms": "ms", "msms": "ms",
    "formula": "formula", "molecularformula": "formula", "分子式": "formula",
    "compare": "compare", "match": "compare", "peakmatch": "compare",
    "ir": "ir", "ftir": "ir",
}


def _fail(code, message, hint=None):
    return {"ok": False, "failure": {"code": code, "message": message, "hint": hint}}


def _as_list(value):
    """Normalise the three shapes a list argument arrives in."""
    if value is None:
        return None
    if isinstance(value, (list, tuple)):
        return list(value)
    text = str(value).strip()
    if not text:
        return []
    if text[0] in "[{":
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, list):
            return parsed
    return [part for part in text.replace(",", "\n").splitlines() if part.strip()]


def _as_source(payload, key="input"):
    """`input` is a path, an inline block, or a list -- the handlers want one of
    `path` / `text`. Deciding here means no handler has to guess from a suffix."""
    if key not in payload:
        return payload
    raw = payload[key]
    if raw is None:
        return payload
    if isinstance(raw, (list, tuple)):
        payload = dict(payload)
        payload["text"] = "\n".join(str(item) for item in raw)
        return payload
    text = str(raw)
    stripped = text.strip()
    if not stripped:
        return payload
    payload = dict(payload)
    if payload.get("path") or payload.get("text"):
        return payload
    looks_like_path = len(stripped) < 400 and stripped.lower().endswith(_LIST_SUFFIXES)
    is_file = False
    if len(stripped) < 400:
        try:
            is_file = Path(stripped).is_file()
        except OSError:
            is_file = False
    if is_file:
        payload["path"] = stripped
        return payload
    if looks_like_path:
        # A suffix but no such file: this is a real error, and an error is
        # clearer than letting the reader treat the path as a molecule name.
        if "\n" not in stripped and " " not in stripped:
            return {"ok": False, "failure": {
                "code": "no-such-file", "path": stripped,
                "message": "找不到这个文件：" + stripped,
                "hint": "传绝对路径；或者直接把分子列表放在 input 里（换行/逗号分隔）"}}
    payload["text"] = text
    return payload


# ------------------------------------------------------------------ chem_db
def _db(payload):
    if "action" in payload:
        return payload  # already engine-shaped; leave it alone
    raw_op = payload.get("op") or payload.get("operation") or "get"
    op = str(raw_op).strip().lower()
    engine_action = DB_OPS.get(op)
    if engine_action is None:
        return _fail("bad-op", "不认识的 op：" + op,
                     "import | get | sub | sim | dedupe（也接受 list / stats / export / remove）")
    payload = dict(payload)
    payload["action"] = engine_action if engine_action in ("add", "get", "dedupe", "list", "stats",
                                                           "path", "export", "remove") else "search"
    if engine_action in ("sub", "sim", "search", "filter"):
        requested = str(payload.get("mode") or "").strip().lower()
        if engine_action == "sim":
            mode = requested or "similarity"
        elif engine_action == "sub":
            mode = requested or "substructure"
        elif engine_action == "filter":
            mode = requested or "filter"
        else:
            mode = requested or ("substructure" if payload.get("query") else "filter")
        payload["mode"] = mode
    if engine_action == "add":
        return _as_source(payload)
    if engine_action == "dedupe":
        return _as_source(payload)
    return payload


# ------------------------------------------------------------------ chem_ml
def _ml(payload):
    payload = dict(payload)
    if "data" in payload and not payload.get("path"):
        moved = _as_source({"input": payload["data"]}, "input")
        if moved.get("ok") is False:
            return moved
        payload.pop("data", None)
        payload.update({k: v for k, v in moved.items() if k != "input"})
    if "target" in payload and not payload.get("labelColumn"):
        payload["labelColumn"] = payload.pop("target")
    # `out` is documented as "model and report output directory"; make it one.
    out = payload.get("out")
    if out:
        payload.setdefault("dir", out)
    payload.setdefault("action", "train")
    action = str(payload["action"]).strip().lower()
    if action in ("predict", "score"):
        # The tool surface uses `model` for the algorithm (rf/gb/linear), but a
        # prediction names a *trained* model. `name` is that name; without it the
        # engine would look for a file called "rf".
        payload["model"] = str(payload.get("name") or payload.get("model") or "").strip()
        if not payload["model"]:
            return _fail("missing-input", "predict 需要 name（train 返回的 model 名）",
                         "先跑 action=train，把返回的 data.model 传给 name")
    return payload


# ------------------------------------------------------------------ chem_spectra
def _spectra(payload):
    payload = dict(payload)
    kind = str(payload.get("kind") or "").strip().lower()
    if kind and "action" not in payload:
        action = SPECTRA_KINDS.get(kind)
        if action is None:
            return _fail("bad-kind", "不认识的 kind：" + kind,
                         "nmr | ms | formula | compare | ir")
        payload["action"] = action
    action = str(payload.get("action") or "predict").strip().lower()
    raw_input = payload.get("input")
    if raw_input is not None and not payload.get("smiles"):
        text = str(raw_input).strip()
        if action == "formula":
            if not payload.get("mass"):
                payload["mass"] = text
        elif action == "compare":
            if not payload.get("peaks"):
                payload["peaks"] = text
        elif action == "predict":
            # A SMILES given as `input` is the common case. A name or a file is
            # NOT parsed here: the handler must be the one that says "I do not
            # read spectra files", so a bad path cannot become a bad-SMILES error.
            try:
                from . import mol as molmod
                molmod.parse_struct(text)
                payload["smiles"] = text
            except Exception:  # noqa: BLE001 - leave `input` for the handler
                pass
        else:
            payload["smiles"] = text
    if payload.get("peaks") is not None:
        payload["peaks"] = _as_list(payload["peaks"])
    return payload


# ------------------------------------------------------------------ chem_draw
def _arrows(value):
    """Arrows arrive as [[from, to, bend], ...] or ["2,3,0.25", ...]."""
    if value is None:
        return None
    if isinstance(value, str):
        items = [chunk for chunk in value.replace(";", "\n").splitlines() if chunk.strip()]
    elif isinstance(value, (list, tuple)):
        items = list(value)
    else:
        return value
    parsed = []
    for item in items:
        if isinstance(item, (list, tuple)):
            parsed.append(list(item))
            continue
        parts = [piece for piece in str(item).replace(">", "").split(",") if piece.strip()]
        try:
            parsed.append([int(float(parts[0])), int(float(parts[1]))]
                          + ([float(parts[2])] if len(parts) > 2 else []))
        except (IndexError, ValueError):
            parsed.append(item)  # let the handler report it
    return parsed


def _draw(payload):
    payload = dict(payload)
    if "arrows" in payload:
        payload["arrows"] = _arrows(payload["arrows"])
    return payload


# ------------------------------------------------------------------ chem_table
def _table(payload):
    payload = dict(payload)
    for key in ("x", "y"):
        if key in payload:
            value = payload[key]
            if isinstance(value, str) or (isinstance(value, (list, tuple)) and
                                          any(isinstance(v, str) for v in value)):
                items = _as_list(value) or []
                parsed = []
                for item in items:
                    try:
                        parsed.append(float(item))
                    except (TypeError, ValueError):
                        parsed.append(item)
                payload[key] = parsed
    return payload


# ------------------------------------------------------------------ chem_office
def _office(payload):
    payload = dict(payload)
    rows = payload.get("rows")
    if isinstance(rows, str):
        parsed = None
        try:
            parsed = json.loads(rows)
        except json.JSONDecodeError:
            parsed = None
        if isinstance(parsed, list):
            payload["rows"] = parsed
        else:
            return _fail("bad-rows", "rows 给的是字符串，但读不出 JSON 数组",
                         "传数组：[{smiles, mw, ...}]，或改用 db 指向库文件")
    columns = payload.get("columns")
    if isinstance(columns, str):
        payload["columns"] = [c.strip() for c in columns.replace(";", ",").split(",") if c.strip()]
    return payload


# ------------------------------------------------------------------ chem_exam
def _exam(payload):
    # `grade` is the documented default, so leaving action out still grades.
    payload = dict(payload)
    if not str(payload.get("action") or "").strip():
        payload["action"] = "grade"
    if str(payload["action"]).strip().lower() == "make" and not payload.get("answer") \
            and payload.get("answers"):
        payload["answer"] = payload["answers"]
    return payload


_HOOKS = {"db": _db, "ml": _ml, "spectra": _spectra, "draw": _draw,
          "table": _table, "office": _office, "exam": _exam}


def normalize(tool, payload):
    """Tool-shaped payload -> engine-shaped payload (or an explicit failure)."""
    payload = dict(payload or {})
    hook = _HOOKS.get(tool)
    if hook is None:
        return payload
    return hook(payload)

"""Image to structure: several readers, one arbiter (FR-I2, requirements §6).

A vision model alone is not evidence, and a single OCR engine fails on busy
layouts. So every reader proposes a structure, RDKit throws away anything that is
not a valid molecule, and agreement between independent readers is what buys
confidence. A single proposal is returned as a candidate, never as an answer.

The readers do not share a runtime. MolVec is a Java jar, OSRA is a native
binary, MolScribe wants torch plus an old albumentations, DECIMER pins
TensorFlow 2.15 / Keras 2. Each therefore lives in its own environment and is
called as a subprocess; this module only knows how to ask and how to weigh the
answers. That also keeps the drawing path fast: nothing here imports torch or
TensorFlow into the process that drives ChemDraw.
"""

import importlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
WORKER = os.path.join(HERE, "ocr_workers.py")
DAEMON = os.path.join(HERE, "ocr_daemon.py")
ROOT_ENV = os.environ.get("CHEM_DRAW_TOOL_ENGINES", "")

# One fixed loopback port per reader: predictable for /health probes and for the
# panel, and far enough from the plugin bridge (37373-37376) to never collide.
DAEMON_PORTS = {"decimer": 37390, "molscribe": 37391}


def _engine_root() -> str:
    if ROOT_ENV:
        return ROOT_ENV
    base = os.environ.get("LOCALAPPDATA", "")
    return os.path.join(base, "chem-draw-tool", "engines") if base else ""


def _model_root() -> str:
    base = os.environ.get("LOCALAPPDATA", "")
    return os.path.join(base, "chem-draw-tool", "models") if base else ""


def _first(*paths) -> str:
    for path in paths:
        if path and os.path.exists(path):
            return path
    return ""


def _timeout() -> int:
    try:
        return max(30, int(os.environ.get("CHEM_OCR_TIMEOUT", "600")))
    except ValueError:
        return 600


# --------------------------------------------------------------- 无窗口启动
#
# DSH 宿主是 Electron GUI 进程，本身没有控制台。这里起常驻 reader 原来用的是
#   DETACHED_PROCESS(0x8) | CREATE_NEW_PROCESS_GROUP(0x200)
# 而 DETACHED_PROCESS 的语义正是「不继承父控制台」——python.exe 是 console
# subsystem 程序，Windows 必须给它配一个控制台，于是新建了一个**可见**的控制台
# 窗口。DSH 每次启动都会 ocr-warm，依次拉起 decimer 与 molscribe，就弹出两个
# 黑框（Windows 11 默认终端接管后，标题是 venv 里 python.exe 的完整路径）。
#
# 真正不产生窗口的做法是别给它控制台：venv 里的 pythonw.exe 是 GUI subsystem，
# 天生没有控制台；stdout 已重定向进日志文件，print 照样写得进去。只有 pythonw
# 缺失时才退回 python.exe，并用 CREATE_NO_WINDOW + SW_HIDE 把它藏起来。
def _windowless(python: str) -> str:
    """同一个 venv 里的 pythonw.exe（GUI subsystem，永不创建控制台）。"""
    if os.name != "nt" or not python:
        return python
    folder, name = os.path.split(python)
    if name.lower() not in ("python.exe", "python3.exe"):
        return python
    candidate = os.path.join(folder, "pythonw.exe")
    return candidate if os.path.exists(candidate) else python


def _quiet() -> dict:
    """subprocess 的关键字参数，保证子进程不会新建可见控制台。

    CREATE_NO_WINDOW 是文档给的旗标；STARTF_USESHOWWINDOW/SW_HIDE 是兜底——受限
    令牌下 CREATE_NO_WINDOW 会让子进程以 STATUS_DLL_INIT_FAILED (0xC0000142) 死掉，
    而 SW_HIDE 没有这个副作用。两者同时给是安全的：旗标优先，startupinfo 被忽略。
    DETACHED_PROCESS 绝不能出现在这里，它正是弹窗的根因。
    """
    if os.name != "nt":
        return {}
    info = subprocess.STARTUPINFO()
    info.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    info.wShowWindow = subprocess.SW_HIDE
    return {"creationflags": 0x08000000 | 0x00000200, "startupinfo": info}


# Each spec answers two questions: can this engine run here, and if not, why.
# The "why" travels back to the caller -- an agent that is told "DECIMER: no
# interpreter at <path>" can act, one that is told "DECIMER: False" cannot.
def engine_specs() -> dict:
    engines = _engine_root()
    models = _model_root()
    java = shutil.which("java") or ""
    return {
        "molvec": {
            "kind": "java",
            "java": java,
            "jar": _first(os.path.join(engines, "molvec", "molvec.jar")),
            "needs": "a JDK and molvec-0.9.8-jar-with-dependencies.jar",
        },
        "molscribe": {
            "kind": "python",
            "python": _first(os.path.join(engines, "molscribe", "Scripts",
                                           "python.exe"),
                             os.path.join(engines, "molscribe", "bin", "python")),
            "model": _first(os.path.join(models, "swin_base_char_aux_1m.pth")),
            "needs": "its own venv plus the swin_base checkpoint",
        },
        "decimer": {
            "kind": "python",
            "python": _first(os.path.join(engines, "decimer", "Scripts",
                                           "python.exe"),
                             os.path.join(engines, "decimer", "bin", "python")),
            "needs": "its own venv with TensorFlow 2.15 / Keras 2",
        },
        "osra": {
            "kind": "exe",
            "exe": _first(os.path.join(engines, "osra", "osra.exe"),
                          shutil.which("osra") or ""),
            "needs": "the standalone OSRA binary",
        },
    }


def _probe_cache_path() -> str:
    root = _engine_root()
    return os.path.join(root, ".probe.json") if root else ""


def _read_cache() -> dict:
    path = _probe_cache_path()
    if not path or not os.path.exists(path):
        return {}
    try:
        with open(path, encoding="utf-8") as stream:
            return json.load(stream)
    except Exception:
        return {}


def _write_cache(rows: dict) -> None:
    path = _probe_cache_path()
    if not path:
        return
    try:
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as stream:
            json.dump(rows, stream, indent=2)
    except Exception:
        pass


def _importable(python: str, module: str, fresh: bool) -> tuple:
    """Ask the engine's own interpreter whether the module imports.

    A venv on disk proves nothing -- the first MolScribe install here had a venv,
    a checkpoint and a broken dependency. So the answer is measured, cached for a
    day (TensorFlow takes seconds to import), and refreshed on demand.
    """
    cache = _read_cache()
    row = cache.get(module) or {}
    age = time.time() - float(row.get("at") or 0)
    if not fresh and row and age < 86400:
        return bool(row.get("ok")), row.get("detail", "")
    argv = [python, "-c", "import %s" % module]
    try:
        done = subprocess.run(argv, capture_output=True, timeout=240, **_quiet())
        ok = done.returncode == 0
        detail = "" if ok else (done.stderr or b"").decode("utf-8", "replace").strip().splitlines()[-1:]
        detail = detail[0][:160] if detail else ""
    except Exception as exc:
        ok = False
        detail = "%s: %s" % (type(exc).__name__, str(exc)[:120])
    cache[module] = {"ok": ok, "at": time.time(), "detail": detail}
    _write_cache(cache)
    return ok, detail


MOLSCRIBE_CAPABILITY = """
import inspect
from molscribe import MolScribe  # noqa: F401
try:
    from onmt.modules import MultiHeadedAttention as M
except Exception as exc:
    print("no-onmt:", exc)
    raise SystemExit(0)
ok = "layer_cache" in inspect.signature(M.forward).parameters
print("capable" if ok else "onmt-too-new")
"""


def _molscribe_capable(python: str, fresh: bool) -> tuple:
    """Importing is not enough: MolScribe calls an attention API that onmt 3.x
    removed. Asking for the specific capability is cheaper and more honest than
    loading a 1.1 GB checkpoint and watching it fail."""
    cache = _read_cache()
    row = cache.get("molscribe-capability") or {}
    age = time.time() - float(row.get("at") or 0)
    if not fresh and row and age < 86400:
        return bool(row.get("ok")), row.get("detail", "")
    try:
        done = subprocess.run([python, "-c", MOLSCRIBE_CAPABILITY],
                              capture_output=True, timeout=240, **_quiet())
        text = (done.stdout or b"").decode("utf-8", "replace").strip()
        ok = text.endswith("capable")
        detail = "" if ok else (text or (done.stderr or b"").decode(
            "utf-8", "replace").strip().splitlines()[-1:][0][:120])
    except Exception as exc:
        ok = False
        detail = "%s: %s" % (type(exc).__name__, str(exc)[:120])
    cache["molscribe-capability"] = {"ok": ok, "at": time.time(),
                                     "detail": detail}
    _write_cache(cache)
    return ok, detail


def engine_reports(specs=None) -> dict:
    """Every engine with a verdict and, when unusable, the missing piece."""
    specs = engine_specs() if specs is None else specs
    report = {}
    for name, spec in specs.items():
        kind = spec["kind"]
        if kind == "java":
            if not spec["java"]:
                report[name] = {"available": False, "reason": "no java on PATH",
                                "needs": spec["needs"]}
            elif not spec["jar"]:
                report[name] = {"available": False,
                                "reason": "molvec.jar not found",
                                "needs": spec["needs"]}
            else:
                report[name] = {"available": True, "reason": "jar + java",
                                "path": spec["jar"]}
        elif kind == "python":
            if not spec["python"]:
                report[name] = {"available": False,
                                "reason": "no interpreter for this engine",
                                "needs": spec["needs"]}
            elif name == "molscribe" and not spec.get("model"):
                report[name] = {"available": False,
                                "reason": "checkpoint missing",
                                "needs": spec["needs"]}
            else:
                module = "molscribe" if name == "molscribe" else "DECIMER"
                fresh = os.environ.get("CHEM_OCR_REFRESH") == "1"
                ok, detail = _importable(spec["python"], module, fresh)
                broken = ""
                if ok and name == "molscribe":
                    ok, detail = _molscribe_capable(spec["python"], fresh)
                    if not ok:
                        broken = "needs the OpenNMT-py 2.x attention API"
                if ok:
                    report[name] = {"available": True,
                                    "reason": "interpreter imports " + module,
                                    "path": spec["python"]}
                else:
                    report[name] = {"available": False,
                                    "reason": broken or (
                                        "%s does not import: %s" % (
                                            module,
                                            detail or "unknown error")),
                                    "needs": spec["needs"]}
        else:
            if spec["exe"]:
                report[name] = {"available": True, "reason": "binary found",
                                "path": spec["exe"]}
            else:
                report[name] = {"available": False, "reason": "binary not found",
                                "needs": spec["needs"]}
    return report


def engines_available() -> dict:
    """Which readers can run right now (kept for callers from v2.0)."""
    return {name: row["available"] for name, row in engine_reports().items()}


def _engine_env(name: str) -> dict:
    """Engine-specific environment: DECIMER looks for weights under pystow."""
    if name != "decimer":
        return {}
    home = os.environ.get("CHEM_OCR_PYSTOW", "")
    if not home:
        root = _model_root()
        home = os.path.join(root, "decimer", "pystow") if root else ""
    return {"PYSTOW_HOME": home} if home else {}


def _run_json(argv, cwd="", env=None) -> dict:
    """Call an engine and read the single JSON line it prints."""
    merged = dict(os.environ)
    merged.update(env or {})
    # stdin must be closed: spawned from the host, this child inherits a pipe
    # that never ends, and any engine that touches stdin then blocks forever
    # (seen as a 240 s bridge timeout with no error).
    completed = subprocess.run(argv, cwd=cwd or None, env=merged,
                               capture_output=True, timeout=_timeout(),
                               stdin=subprocess.DEVNULL, **_quiet())
    text = (completed.stdout or b"").decode("utf-8", "replace").strip()
    line = text.splitlines()[-1] if text else ""
    if not line:
        error = (completed.stderr or b"").decode("utf-8", "replace").strip()
        raise RuntimeError(error[-300:] or "engine wrote nothing")
    payload = json.loads(line)
    if not payload.get("ok", True):
        raise RuntimeError(payload.get("error", "engine failed"))
    return payload


def _mol_from_text(text: str, suffix: str) -> list:
    """Turn a molfile/SMILES blob into canonical SMILES via RDKit."""
    from rdkit import Chem, RDLogger
    RDLogger.DisableLog("rdApp.*")
    # Never strip a molfile: its first line is the (empty) title, and trimming it
    # shifts the counts line up by one, which makes RDKit read the header as atoms.
    blob = text or ""
    if not blob.strip():
        return []
    mol = None
    if suffix == ".mol" or "V2000" in blob or "V3000" in blob:
        mol = Chem.MolFromMolBlock(blob, sanitize=False)
        if mol is not None:
            try:
                Chem.SanitizeMol(mol)
            except Exception:
                mol = None
    if mol is None:
        mol = Chem.MolFromSmiles(blob.strip())
    if mol is None:
        return []
    return [Chem.MolToSmiles(mol)]


def _run_molvec(path: str, spec: dict) -> list:
    folder = _scratch_dir("molvec-")
    # Java's ImageIO cannot open a non-ASCII path on this host -- the workbench
    # lives under "D:\成果存放—学术\..." and molvec answered every such call with
    # "Can't read input file!" (an IIOException, not a molvec bug). Give it an
    # ASCII copy inside the temp folder instead of teaching it about encodings.
    suffix = os.path.splitext(path)[1] or ".png"
    local = os.path.join(folder, "input" + suffix)
    shutil.copy2(path, local)
    out = os.path.join(folder, "out.mol")
    completed = subprocess.run([spec["java"], "-jar", spec["jar"],
                                "-f", local, "-o", out],
                               capture_output=True, timeout=_timeout(),
                               stdin=subprocess.DEVNULL, **_quiet())
    if not os.path.exists(out):
        error = (completed.stderr or b"").decode("utf-8", "replace").strip()
        raise RuntimeError(error[-300:] or "molvec wrote no molfile")
    with open(out, encoding="utf-8", errors="replace") as stream:
        return _mol_from_text(stream.read(), ".mol")


def _scratch_dir(prefix: str) -> str:
    """A writable scratch directory that does not depend on TEMP being usable.

    Spawned from the DSH host, this Python inherits an environment where every
    tempfile candidate fails ``os.access(W_OK)`` and tempfile raises
    "No usable temporary directory found" -- while the same call from a plain
    shell works. The artifacts folder is known writable (the tools write figures
    there), so prefer it and only fall back to the platform temp directory.
    """
    base = os.environ.get("LOCALAPPDATA", "")
    candidates = []
    if base:
        candidates.append(os.path.join(base, "dsh-chem", "artifacts", "scratch"))
    try:
        candidates.append(tempfile.gettempdir())
    except Exception:
        pass
    errors = []
    for candidate in candidates:
        try:
            os.makedirs(candidate, exist_ok=True)
            return tempfile.mkdtemp(prefix=prefix, dir=candidate)
        except Exception as exc:
            errors.append("%s -> %s: %s" % (candidate, type(exc).__name__,
                                            str(exc)[:140]))
    raise RuntimeError("no writable scratch directory: " + " | ".join(errors))


def _daemon_state_path(name: str) -> str:
    root = _engine_root()
    return os.path.join(root, ".daemon-%s.json" % name) if root else ""


def daemon_status(name: str, timeout: float = 0.7) -> dict:
    """The resident reader's /health payload, or {} when it is not running."""
    import urllib.request
    state_path = _daemon_state_path(name)
    if not state_path:
        return {}
    try:
        with open(state_path, encoding="utf-8") as stream:
            state = json.load(stream)
    except Exception:
        return {}
    port = int(state.get("port") or 0)
    if not port:
        return {}
    try:
        with urllib.request.urlopen("http://127.0.0.1:%d/health" % port,
                                    timeout=timeout) as response:
            health = json.loads(response.read().decode("utf-8"))
    except Exception:
        return {}
    health["port"] = port
    return health


def start_daemon(name: str, spec: dict = None, wait: float = 0) -> dict:
    """Start the resident reader in the background.

    ``wait=0`` returns immediately (the caller only wants it warmed up for the
    next call); ``wait>0`` blocks until the model reports loaded or the budget
    runs out. Never raises: a missing daemon just means the one-shot worker is
    used, which is slower but identical in behaviour.
    """
    specs = engine_specs() if spec is None else {name: spec}
    spec = specs.get(name) or {}
    python = spec.get("python")
    if not python:
        return {"ok": False, "error": "no interpreter for %s" % name}
    health = daemon_status(name)
    if health.get("loaded"):
        return {"ok": True, "already": True, **health}
    state_path = _daemon_state_path(name)
    port = DAEMON_PORTS.get(name, 37390)
    # pythonw 是 GUI subsystem：连控制台都没有，谈不上"新建可见窗口"。
    # 这里绝不能再传 DETACHED_PROCESS —— 那正是每次 DSH 启动弹两个黑框的根因。
    runner = _windowless(python)
    argv = [runner, DAEMON, "--engine", name, "--port", str(port),
            "--state", state_path]
    if spec.get("model"):
        argv += ["--model", spec["model"]]
    log_path = os.path.join(_engine_root(), ".daemon-%s.log" % name)
    try:
        log = open(log_path, "ab")
        subprocess.Popen(argv, stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                         close_fds=True, cwd=os.path.dirname(python), **_quiet())
    except Exception as exc:
        return {"ok": False, "error": "%s: %s" % (type(exc).__name__, exc)}
    deadline = time.time() + max(0.0, wait)
    while time.time() < deadline:
        health = daemon_status(name)
        if health.get("loaded"):
            return {"ok": True, **health}
        time.sleep(0.5)
    return {"ok": True, "starting": True, "port": port}


def _daemon_read(name: str, path: str) -> list:
    import urllib.request
    health = daemon_status(name)
    if not health.get("loaded"):
        raise RuntimeError("daemon not ready")
    body = json.dumps({"image": path}).encode("utf-8")
    request = urllib.request.Request(
        "http://127.0.0.1:%d/read" % health["port"], data=body,
        headers={"content-type": "application/json"})
    with urllib.request.urlopen(request, timeout=_timeout()) as response:
        payload = json.loads(response.read().decode("utf-8"))
    if not payload.get("ok"):
        raise RuntimeError(payload.get("error") or "daemon failed")
    return _mol_from_text(payload.get("smiles", ""), ".smi")


def _run_python_engine(path: str, spec: dict, name: str) -> list:
    # Resident reader first: after the first load a picture costs ~2 s instead
    # of ~60 s. Anything unexpected falls through to the one-shot worker.
    try:
        return _daemon_read(name, path)
    except Exception:
        # Not resident yet: start it in the background so the *next* picture is
        # fast. This call still goes through the one-shot worker below, which
        # costs the model load -- but only this once. The plugin's startup
        # warm-up can lose a race with the host coming up (observed: TF started
        # at 12:40:48 and never printed its ready line), so this is the safety net.
        try:
            start_daemon(name, spec, wait=0)
        except Exception:
            pass
    argv = [spec["python"], WORKER, "--engine", name, "--image", path]
    if spec.get("model"):
        argv += ["--model", spec["model"]]
    payload = _run_json(argv, cwd=os.path.dirname(spec["python"]),
                        env=_engine_env(name))
    rows = payload.get("results") or [payload]
    found = []
    for row in rows:
        if row.get("ok") is False:
            raise RuntimeError(row.get("error", "engine failed"))
        found.extend(_mol_from_text(row.get("smiles", ""), ".smi"))
    return found


def read_batch(paths, engines, specs=None) -> dict:
    """One model load per engine, then every image: the cheap way to scan a set."""
    import time
    specs = engine_specs() if specs is None else specs
    reports = engine_reports(specs)
    answers = {name: {} for name in engines}
    timings = {}
    notes = []
    for name in engines:
        row = reports.get(name) or {}
        if not row.get("available"):
            notes.append("%s unavailable: %s" % (name, row.get("reason")))
            continue
        started = time.perf_counter()
        try:
            if name in ("molscribe", "decimer"):
                argv = [specs[name]["python"], WORKER, "--engine", name]
                for path in paths:
                    argv += ["--image", path]
                if specs[name].get("model"):
                    argv += ["--model", specs[name]["model"]]
                payload = _run_json(argv, cwd=os.path.dirname(
                    specs[name]["python"]), env=_engine_env(name))
                for row in payload.get("results") or []:
                    image = os.path.basename(row.get("image", ""))
                    answers[name][image] = _mol_from_text(
                        row.get("smiles", ""), ".smi") if row.get("ok") else []
                    if row.get("ok") is False:
                        notes.append("%s could not read %s: %s" % (
                            name, image, str(row.get("error"))[:80]))
            else:
                runner = (DEFAULT_RUNNERS().get(name))
                if runner is None:
                    notes.append("%s has no runner" % name)
                    continue
                for path in paths:
                    image = os.path.basename(path)
                    try:
                        answers[name][image] = runner(path)
                    except Exception as exc:
                        answers[name][image] = []
                        notes.append("%s could not read %s: %s" % (
                            name, image, str(exc)[:80]))
        except Exception as exc:
            notes.append("%s failed: %s" % (name, str(exc)[:120]))
        timings[name] = round((time.perf_counter() - started) * 1000, 1)
    return {"answers": answers, "engine_ms": timings, "notes": notes,
            "engines": reports}


def _run_osra(path: str, spec: dict) -> list:
    completed = subprocess.run([spec["exe"], "--format", "smi", path],
                               capture_output=True, timeout=_timeout())
    text = (completed.stdout or b"").decode("utf-8", "replace")
    return _mol_from_text(text, ".smi")


def DEFAULT_RUNNERS():
    """Built lazily: a runner closes over the spec it was probed from."""
    specs = engine_specs()
    reports = engine_reports(specs)
    runners = {}
    if reports["molvec"]["available"]:
        runners["molvec"] = lambda path: _run_molvec(path, specs["molvec"])
    if reports["molscribe"]["available"]:
        runners["molscribe"] = (lambda path:
                                _run_python_engine(path, specs["molscribe"],
                                                   "molscribe"))
    if reports["decimer"]["available"]:
        runners["decimer"] = (lambda path:
                              _run_python_engine(path, specs["decimer"],
                                                 "decimer"))
    if reports["osra"]["available"]:
        runners["osra"] = lambda path: _run_osra(path, specs["osra"])
    return runners


def _prepare(image_path: str, out_dir: str) -> str:
    """Grayscale, stretched, upscaled to 2k and thresholded.

    Measured on the twelve-case read-back set (tools/ocr_regression.py):
    plain grey scores 10/12, this version scores 11/12. The threshold is what
    fixes a flipped stereocentre on ibuprofen -- 1x binarised still got the
    wedge wrong, 2x binarised reads it correctly. ``CHEM_OCR_PREP=gray`` turns
    the threshold off for pictures where anti-aliasing carries the stereo.
    """
    from PIL import Image, ImageOps
    os.makedirs(out_dir, exist_ok=True)
    mode = (os.environ.get("CHEM_OCR_PREP") or "bw").strip().lower()
    with Image.open(image_path) as page:
        grey = page.convert("L")
        grey = ImageOps.autocontrast(grey)
        if grey.width < 2000:
            factor = 2000.0 / max(1, grey.width)
            grey = grey.resize((int(grey.width * factor),
                                int(grey.height * factor)), Image.LANCZOS)
        if mode != "gray":
            grey = grey.point(lambda value: 255 if value > 160 else 0)
        target = os.path.join(out_dir,
                              "prepared-%d-%s.png" % (int(os.path.getmtime(image_path)), mode))
        grey.save(target, "PNG")
    return target


def _canonical(smiles: str) -> dict:
    from rdkit import Chem, RDLogger
    from rdkit.Chem import rdMolDescriptors
    RDLogger.DisableLog("rdApp.*")
    mol = Chem.MolFromSmiles(smiles or "")
    if mol is None:
        return {}
    return {"smiles": Chem.MolToSmiles(mol),
            "inchikey": Chem.MolToInchiKey(mol),
            "formula": rdMolDescriptors.CalcMolFormula(mol)}


def vote(proposals, min_votes: int = 2) -> dict:
    """Group proposals by InChIKey and rank them by how many readers agree."""
    groups = {}
    rejected = []
    readers = []
    for proposal in proposals:
        smiles = (proposal or {}).get("smiles", "")
        source = (proposal or {}).get("source", "?")
        verified = _canonical(smiles)
        if not verified:
            rejected.append({"source": source, "smiles": smiles,
                             "reason": "RDKit could not read it"})
            readers.append({"source": source, "smiles": smiles,
                            "inchikey": "", "agrees": None,
                            "why": "RDKit could not read it"})
            continue
        readers.append({"source": source, "smiles": verified["smiles"],
                        "inchikey": verified["inchikey"], "agrees": None,
                        "why": ""})
        key = verified["inchikey"]
        entry = groups.setdefault(key, {
            "inchikey": key, "smiles": verified["smiles"],
            "formula": verified["formula"], "votes": 0, "sources": []})
        if source not in entry["sources"]:
            entry["sources"].append(source)
            entry["votes"] += 1
    ranked = sorted(groups.values(), key=lambda row: -row["votes"])
    best = ranked[0] if ranked else None
    if best:
        best = dict(best)
        best["confidence"] = ("high" if best["votes"] >= max(2, min_votes)
                              else "medium" if best["votes"] >= 1 else "low")
    # Which reader said what, and who broke ranks. When two engines disagree,
    # the agent needs the split, not just the winner: a wrong bond order from one
    # reader is invisible in a single "confidence: medium".
    # A tie is not a winner. Three readers giving three different structures is
    # the common case on heteroatom-rich drawings, and handing back the first of
    # them as "best" is exactly how a wrong bond order gets copied downstream.
    contested = bool(len(ranked) > 1 and ranked[0]["votes"] == ranked[1]["votes"])
    best_key = best["inchikey"] if best else ""
    for row in readers:
        if row["inchikey"]:
            row["agrees"] = row["inchikey"] == best_key
    differing = [row for row in readers if row["agrees"] is False]
    return {"candidates": ranked, "best": best, "rejected": rejected,
            "readers": readers, "differing": differing, "contested": contested,
            "needs_confirmation": (contested or not best
                                   or best["votes"] < max(2, min_votes))}


def read_image(image_path: str, llm_hint: str = "", engines=None,
               runners=None, out_dir: str = "", available=None) -> dict:
    """Read a picture with every available reader, then arbitrate."""
    import time
    runners = dict(DEFAULT_RUNNERS() if runners is None else runners)
    reports = engine_reports() if available is None else dict(available)
    wanted = list(runners) if engines is None else list(engines)
    proposals = []
    notes = []
    timings = {}
    prepared = ""
    # Always preprocess into an ASCII temp folder. Two reasons: autocontrast +
    # upscaling measurably helps every reader, and a prepared path keeps Java
    # (molvec) away from the Chinese directory names this workbench lives under.
    if os.path.exists(image_path):
        if not out_dir:
            out_dir = _scratch_dir("ocr-prep-")
        try:
            prepared = _prepare(image_path, out_dir)
        except Exception as exc:
            notes.append("preprocessing failed: %s" % str(exc)[:80])
    for name in wanted:
        row = reports.get(name)
        if isinstance(row, bool):
            row = {"available": row, "reason": "not installed"}
        row = row or {}
        if not row.get("available"):
            reason = row.get("reason") or "not installed"
            notes.append("%s unavailable: %s" % (name, reason))
            continue
        runner = runners.get(name)
        if runner is None:
            notes.append("%s has no runner wired up" % name)
            continue
        started = time.perf_counter()
        # MolScribe was trained on colour renderings; the binarising preprocess
        # erases pale glyphs (yellow S, luminance ~226, crosses the 160 cut), so
        # a xanthate came back with no sulfur. Give it the untouched picture.
        target = (image_path if name == "molscribe" and os.path.exists(image_path)
                  else (prepared or image_path))
        try:
            for smiles in runner(target) or []:
                proposals.append({"smiles": smiles, "source": name})
        except subprocess.TimeoutExpired:
            notes.append("%s timed out after %ds" % (name, _timeout()))
        except Exception as exc:
            notes.append("%s failed: %s" % (name, str(exc)[:120]))
        timings[name] = round((time.perf_counter() - started) * 1000, 1)
    if llm_hint:
        proposals.append({"smiles": llm_hint, "source": "llm"})
    result = vote(proposals)
    if result.get("contested"):
        notes.append("识别器之间互不认同（各一票）：best 只是排在最前面的那个，"
                     "不代表结论；按 candidates 逐一核对分子式再定。")
    result["proposals"] = proposals
    # read_image keeps readers/differing from vote(); nothing to add here.
    result["prepared_image"] = prepared
    result["engines"] = reports
    result["engine_ms"] = timings
    result["notes"] = notes
    return result

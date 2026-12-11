"""chem_name: 结构 ⇄ 名称。

四条独立的证据链，各自能单独失败，也不互相顶替：

  en     结构 → 英文 IUPAC 名          openclatura，规则生成，不用模型
  zh     结构 → 中文系统名              本机渲染器，按中国化学会构词规则
  read   名称 → 结构                    OPSIN，写错就解析不出来
  why    结构 → 逐段解释                母体/编号/取代基 + Blue Book 条款号
  check  名字与结构是否互相对应          OPSIN 回读 + InChIKey 逐位全等
  rule   本机规则词表查询              OPSIN 的规则 XML

写出去的每个名字都带回读状态（verified / mismatch / unparsable /
opsin-unavailable）。没有回读通过的名字不标成正确——这是本工具与"让模型自己
拼一个名字"的唯一区别：名字可以被机器复核，模型的记忆不能被复核。
"""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

from . import mol as molmod

# Blue Book（2013）章节号 → 管什么。只列命名判断真正会用到的段落；
# 编号与主题对应关系取自规则实现里实际引用到的条款（见 docs/NOMENCLATURE.md）。
BLUE_BOOK = {
    "P-10": "通用规则：构词、标点、大小写、位号与字母序",
    "P-14.2": "位号：写法与省略条件",
    "P-14.3": "位号在名字中的位置",
    "P-14.4": "同一母体上多个相同取代基的倍乘词",
    "P-15": "母体结构的种类（链、环、环系）",
    "P-16.5": "可拆分前缀（detachable prefix）",
    "P-22.2": "取代基前缀的构成",
    "P-25": "Hantzsch–Widman 杂环词干",
    "P-31": "官能团后缀的优先顺序",
    "P-41": "主特征基团的选择",
    "P-44": "母体结构的优先顺序",
    "P-45": "环与链的母体选择",
    "P-52": "杂环母体氢化物",
    "P-61": "羧酸及其衍生物",
    "P-62": "腈、酰胺、酰卤",
    "P-63": "醛、酮",
    "P-64": "醇、酚、硫醇",
    "P-65": "稠环与桥环的编号",
    "P-66": "稠环系的命名",
    "P-67": "环组合与环番",
    "P-72": "离子与盐的排列",
    "P-9": "立体描述符（R/S、E/Z、顺反）",
}


# ---------------------------------------------------------------- 引擎

def _openclatura():
    import openclatura  # noqa: F401  延迟导入：不碰命名的会话不付这份启动时间

    return openclatura


def _name_with_parts(smiles: str):
    """出英文名，同时把 openclatura 组装用的结构化字段抓出来。

    openclatura 没有公开"给我 AssemblyParts"的入口（它在 namer 内部现算现拼），
    所以在 assemble_name_raw 外面套一层把参数留下。这是内部接口，随版本可能变，
    抓不到就只给英文名——中文渲染会明确报"没有结构化字段"，不猜。
    """
    oc = _openclatura()
    try:
        import openclatura.namer as namer
    except Exception:  # noqa: BLE001
        return oc.name_smiles(smiles), None

    captured = []
    original = namer.assemble_name_raw

    def spy(parts):
        captured.append(parts)
        return original(parts)

    namer.assemble_name_raw = spy
    try:
        name = oc.name_smiles(smiles)
    finally:
        namer.assemble_name_raw = original
    return name, (captured[-1] if captured else None)


def _opsin_jar() -> str | None:
    """OPSIN jar 的优先级：环境变量 → 插件自带 → py2opsin 随包的那一份。"""
    explicit = os.environ.get("DSH_CHEM_OPSIN_JAR")
    if explicit and Path(explicit).is_file():
        return explicit
    local = Path(__file__).resolve().parents[3] / "opsin" / "opsin.jar"
    if local.is_file():
        return str(local)
    try:
        import py2opsin as pkg  # 只借它定位 jar，不用它的 run（见 _read_names 注释）

        base = Path(pkg.__file__).resolve().parent
    except Exception:  # noqa: BLE001
        return None
    for candidate in sorted(base.glob("opsin*.jar")):
        if "source" not in candidate.name:
            return str(candidate)
    return None


def _java() -> str | None:
    import shutil

    return os.environ.get("DSH_CHEM_JAVA") or shutil.which("java")


def _read_names(names: list[str]) -> tuple[list[str], str | None]:
    """名称 → SMILES 列表（与输入等长，解析不出来的位置是空串）。

    直接起 java 调 OPSIN 的 jar，不经 py2opsin 的 Python 包装：那个包装在
    stdout 被重定向时（引擎就是这么跑的）会用 sys.stdout.encoding=None 去
    decode，抛 TypeError 再把它当字符串拼进警告，异常本身反而丢了。
    """
    if not names:
        return [], None
    jar = _opsin_jar()
    if not jar:
        return [""] * len(names), "找不到 OPSIN jar（DSH_CHEM_OPSIN_JAR / 插件 opsin/ / py2opsin）"
    java = _java()
    if not java:
        return [""] * len(names), "找不到 java（OPSIN 要 JRE 11+）；设 DSH_CHEM_JAVA 指过去"
    tmpdir = tempfile.mkdtemp(prefix="dsh-opsin-")
    src = os.path.join(tmpdir, "names.txt")
    try:
        with open(src, "w", encoding="utf-8") as handle:
            for name in names:
                handle.write(str(name).replace("\n", " ") + "\n")
        import subprocess

        proc = subprocess.run([java, "-jar", jar, "-o", "smi", src],
                              capture_output=True, text=True,
                              encoding="utf-8", errors="replace", timeout=180)
    except Exception as exc:  # noqa: BLE001 - 报出来而不是炸掉
        return [""] * len(names), "OPSIN 调用失败：" + type(exc).__name__ + ": " + str(exc)[:160]
    finally:
        try:
            os.remove(src)
            os.rmdir(tmpdir)
        except OSError:
            pass
    # 文件模式下**每个输入恰好占一行**，解析不出来就是空行——空行不能过滤掉，
    # 否则后面所有结果整体错位一位（实测会张冠李戴到别的分子上）。
    raw = (proc.stdout or "").splitlines()
    if len(raw) > len(names) and not raw[-1].strip():
        raw = raw[:len(names)]
    lines = [line.strip() for line in raw[:len(names)]]
    lines = ["" if "is unparsable" in line.lower() else line for line in lines]
    if len(lines) < len(names):
        lines += [""] * (len(names) - len(lines))
    detail = None
    if (proc.returncode or 0) != 0:
        detail = "OPSIN 退出码 %d：%s" % (proc.returncode, (proc.stderr or "").strip()[:200])
    return lines[:len(names)], detail


def _judge(text: str, key_in: str, error: str | None) -> dict:
    """回读校验：名字再解析回结构，InChIKey 逐位全等才算通过。"""
    if error:
        return {"status": "opsin-unavailable", "detail": error}
    text = (text or "").strip()
    if not text:
        return {"status": "unparsable", "detail": "OPSIN 读不懂这个名字"}
    try:
        parsed = molmod.parse_struct(text)
        key_out = molmod.inchikey(parsed)
    except molmod.MolError as exc:
        return {"status": "parse-failed", "detail": exc.message}
    if key_out == key_in:
        return {"status": "verified", "smiles_back": molmod.canonical(parsed)}
    return {"status": "mismatch", "smiles_back": molmod.canonical(parsed),
            "inchikey_in": key_in, "inchikey_back": key_out}


def _nispo_name(smiles: str) -> str | None:
    """第二意见：NISPO 是纯 RDKit 的规则实现，不需要 Java，当独立票用。"""
    try:
        import nispo
    except Exception:  # noqa: BLE001 - 没装就少一票，不影响主链
        return None
    try:
        out = nispo.smiles_to_iupac(smiles)
    except Exception:  # noqa: BLE001
        return None
    text = str(out or "").strip()
    return text or None


# ---------------------------------------------------------------- 解释

def _explain(smiles: str, name_en: str, parts, trace) -> dict:
    """把命名拆成 母体 / 编号 / 取代基 / 立体 四段，每段带原子与条款。"""
    steps = []
    for segment in trace or []:
        atoms = segment.get("atoms") or []
        decisions = []
        for decision in (segment.get("decisions") or []) + (segment.get("nested_decisions") or []):
            decisions.append({
                "阶段": decision.get("phase"),
                "决定": decision.get("decision"),
                "理由": decision.get("reason"),
            })
        steps.append({
            "段": segment.get("label"),
            "片段文字": segment.get("name_terms") or [],
            "涉及原子": list(atoms)[:40],
            "条款": segment.get("rule_hint"),
            "判断": decisions,
        })

    numbering = {}
    if parts is not None:
        for segment in trace or []:
            if segment.get("key") != "parent":
                continue
            for decision in segment.get("decisions") or []:
                data = decision.get("data") or {}
                if data.get("atom_to_locant"):
                    numbering = data["atom_to_locant"]
    return {
        "name": name_en,
        "steps": steps,
        "atom_to_locant": numbering,
        "skeleton": _skeleton(parts),
    }


def _skeleton(parts) -> dict:
    if parts is None:
        return {}
    group = getattr(parts, "principal_group", None)
    rule = getattr(group, "resolved_rule", None) if group is not None else None
    return {
        "母体碳数": getattr(parts, "parent_length", None),
        "母体形态": ("环" if getattr(parts, "is_ring", False) else "链"),
        "保留名": getattr(parts, "retained_name", None),
        "主官能团": (getattr(rule, "suffix", None) if rule is not None
                     else getattr(group, "key", None) if group is not None else None),
        "主官能团位号": list(getattr(group, "locants", None) or []) if group is not None else [],
        "不饱和键": [{"键": getattr(i, "bond_key", None), "位号": list(getattr(i, "locants", None) or [])}
                    for i in getattr(parts, "unsaturations", None) or []],
        "取代基": [{"名": getattr(i, "name", None), "位号": list(getattr(i, "locants", None) or []),
                    "原子": sorted(getattr(i, "atom_ids", None) or [])}
                   for i in getattr(parts, "substituents", None) or []],
        "立体": [list(pair) for pair in getattr(parts, "stereo_features", None) or []],
        "前修饰": list(getattr(parts, "front_modifiers", None) or []),
    }


# ---------------------------------------------------------------- 规则词表

def _rules_home() -> Path:
    return Path(__file__).resolve().parent / "nomen_data" / "opsin-xml"


def _rule_files() -> list[Path]:
    home = _rules_home()
    return sorted(home.glob("*.xml")) if home.is_dir() else []


def _rule_lookup(query: str, limit: int = 40) -> dict:
    """在本地规则词表里找词：文件名命中就给内容预览，否则全文检索。"""
    needle = (query or "").strip().lower()
    files = _rule_files()
    if not files:
        return {"ok": False, "failure": {
            "code": "no-rule-data",
            "message": "本机没有 OPSIN 规则 XML（engine/core/chem/nomen_data/opsin-xml/）",
            "hint": "规则词表随插件源码分发；缺了这一层只能靠 en/zh/read 三条链工作",
        }}
    if not needle:
        return {"ok": True, "query": "", "index": BLUE_BOOK,
                "files": [{"文件": p.name, "字节": p.stat().st_size} for p in files]}

    by_name = [p for p in files if needle in p.name.lower()]
    if by_name:
        out = []
        for path in by_name:
            text = path.read_text(encoding="utf-8", errors="replace")
            out.append({"文件": path.name, "字节": len(text.encode("utf-8")),
                        "预览": text.splitlines()[:limit]})
        return {"ok": True, "query": needle, "matched_by": "filename", "files": out,
                "index": BLUE_BOOK}

    hits = []
    for path in files:
        text = path.read_text(encoding="utf-8", errors="replace")
        lines = [line.strip()[:200] for line in text.splitlines() if needle in line.lower()]
        if lines:
            hits.append({"文件": path.name, "命中": lines[:limit]})
    return {"ok": True, "query": needle, "matched_by": "content", "files": hits,
            "index": BLUE_BOOK}


# ---------------------------------------------------------------- 入口

def handle(payload):
    action = str(payload.get("action") or "en").strip().lower()
    payload = dict(payload or {})
    smiles = str(payload.get("smiles") or payload.get("structure") or payload.get("input") or "").strip()
    name = str(payload.get("name") or "").strip()
    style = str(payload.get("style") or "infix").strip().lower()
    order = str(payload.get("order") or "alpha").strip().lower()
    dialect = str(payload.get("dialect") or "c2017").strip().lower()
    want_verify = payload.get("verify")
    want_verify = True if want_verify is None else bool(want_verify)

    if action == "rule":
        return _rule_lookup(str(payload.get("query") or ""))

    if action == "read":
        if not name:
            return {"ok": False, "failure": {
                "code": "missing-name",
                "message": "action=read 要给 name（例如 spiro[4.5]decane）",
            }}
        back, error = _read_names([name])
        text = (back[0] if back else "").strip()
        if error:
            return {"ok": False, "failure": {"code": "opsin-unavailable", "message": error,
                                             "hint": "OPSIN 需要 Java 11+ 与 py2opsin"}}
        if not text:
            return {"ok": False, "failure": {
                "code": "unparsable",
                "message": "OPSIN 读不出这个名字：" + name,
                "hint": "位号写错、或超出 OPSIN 覆盖范围（无机、聚合物、部分俗名）",
            }}
        try:
            m = molmod.parse_struct(text)
        except molmod.MolError as exc:
            return {"ok": False, "failure": {"code": exc.code, "message": exc.message}}
        return {"ok": True, "channel": "nomenclature", "data": {
            "name": name, "smiles": molmod.canonical(m), "formula": molmod.formula(m),
            "inchikey": molmod.inchikey(m),
        }, "evidence": {"engine": "OPSIN (py2opsin)"}}

    if not smiles:
        return {"ok": False, "failure": {
            "code": "missing-structure",
            "message": "要给 smiles（或 structure）；名称转结构用 action=read",
        }}
    try:
        m = molmod.parse_struct(smiles)
    except molmod.MolError as exc:
        return {"ok": False, "failure": {"code": exc.code, "message": exc.message,
                                         "hint": "SMILES 或 molblock 都可"}}

    if action == "check":
        if not name:
            return {"ok": False, "failure": {"code": "missing-name",
                                             "message": "action=check 要同时给 name 与 smiles"}}
        back, error = _read_names([name])
        if error:
            return {"ok": False, "failure": {"code": "opsin-unavailable", "message": error}}
        text = (back[0] if back else "").strip()
        if not text:
            return {"ok": True, "channel": "nomenclature", "data": {
                "name": name, "status": "unparsable", "match": False,
                "detail": "OPSIN 读不懂这个名字，无法判定",
            }}
        parsed = molmod.parse_struct(text)
        key_name = molmod.inchikey(parsed)
        key_given = molmod.inchikey(m)
        return {"ok": True, "channel": "nomenclature", "data": {
            "name": name, "match": key_name == key_given, "status":
                "verified" if key_name == key_given else "mismatch",
            "inchikey_from_name": key_name, "inchikey_from_structure": key_given,
            "smiles_from_name": molmod.canonical(parsed),
        }, "evidence": {"engine": "OPSIN (py2opsin) + InChIKey"}}

    # en / zh / why 都要先出名字
    try:
        name_en, parts = _name_with_parts(molmod.canonical(m))
    except Exception as exc:  # noqa: BLE001 - openclatura 内部异常也要变成人话
        return {"ok": False, "failure": {
            "code": "naming-failed",
            "message": "openclatura 没能命名：" + type(exc).__name__ + ": " + str(exc)[:200],
            "hint": "覆盖范围外（聚合物、配位化合物、部分天然产物）时正常会出现这种情况",
        }}

    candidates = [{"engine": "openclatura", "name": name_en}]
    second = _nispo_name(molmod.canonical(m))
    if second and second != name_en:
        candidates.append({"engine": "nispo", "name": second})

    # 两个引擎各出一个名字，统一回读判谁站得住：InChIKey 与输入全等的那个优先。
    if want_verify:
        back, error = _read_names([c["name"] for c in candidates])
        key_in = molmod.inchikey(m)
        for candidate, text in zip(candidates, back):
            candidate["verification"] = _judge(text, key_in, error)
        verified = [c for c in candidates if c["verification"].get("status") == "verified"]
        primary = verified[0] if verified else candidates[0]
        for candidate in candidates:
            candidate["primary"] = candidate is primary
        name_en = primary["name"]
        if len(candidates) > 1:
            for candidate in candidates[1:]:
                candidate["agrees"] = (candidate["verification"].get("status") == "verified")

    data = {"name": name_en, "smiles": molmod.canonical(m), "formula": molmod.formula(m)}
    if want_verify:
        data["verification"] = (candidates[0].get("verification") if len(candidates) == 1
                                else next((c["verification"] for c in candidates
                                           if c.get("primary")), candidates[0].get("verification")))
        if len(candidates) > 1:
            data["candidates"] = candidates
            data["engines_agree"] = all(c["verification"].get("status") == "verified"
                                        for c in candidates)

    if action == "why":
        _oc = _openclatura()
        try:
            analysis = _oc.analyze_smiles(molmod.canonical(m))
            trace = analysis.trace_segments
        except Exception:  # noqa: BLE001
            trace = []
        data["explanation"] = _explain(molmod.canonical(m), name_en, parts, trace)

    if action == "zh":
        from . import nomen_zh
        rendered = nomen_zh.render(m, parts, name_en, style=style, order=order,
                                   dialect=dialect)
        data["name_zh"] = rendered["zh"]
        data["zh_rules"] = {
            "位号": style, "取代基序": order, "用字": dialect,
            "依据": ("中国化学会《有机化合物命名原则 2017》：取代基按英文字母序、"
                     "位号插入母体名；order=cip 给出 1980 规范的次序规则排法"),
        }
        if rendered["pending"]:
            data["pending"] = rendered["pending"]
            data["hint"] = ("中文渲染缺这些词条，所以整名不给（不做半截翻译）："
                            + "、".join(rendered["pending"][:8]))
        if rendered["notes"]:
            data["notes"] = rendered["notes"]

    return {"ok": True, "channel": "nomenclature", "data": data,
            "evidence": {"engines": [c["engine"] for c in candidates],
                         "rules": "IUPAC 2013 / 中国化学会命名原则 2017"}}

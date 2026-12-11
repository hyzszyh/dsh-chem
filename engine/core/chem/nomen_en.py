"""英文装配：把命名骨架拼成英文 IUPAC 名。

这一份只做英文。它不认识中文，也不调中文那一套；输入是 nomen_skeleton 的中性骨架，
输出是英文字符串。中文装配在 nomen_zh.py 里另写一份。

构词规则（IUPAC 2013，与中国化学会 2017 在顺序上一致）：
  1. 取代基按英文字母序，倍乘词 di/tri/tetra 不计入排序，bis/tris 计入。
  2. 复杂取代基（名内含位号）用 bis/tris 并加括号。
  3. 母体末字母 e 遇到元音开头的后缀要省掉：butane + ol → butan-2-ol；
     辅音开头的后缀不省：ethane + thiol → ethanethiol。
  4. 不饱和键带倍乘词时母体后加 a：but + a + 1,3-diene → buta-1,3-diene。
  5. 位号唯一时不写：ethanol、ethene、dichloromethane、methylbenzene。
  6. 立体描述符放最前，圆括号加连字符：(2R,3S)-butane-2,3-diol。

超出覆盖（骨架里有本模块词表没有的词）返回 None，由调用方决定要不要用引擎的成品名兜底。
"""
from __future__ import annotations

import re

from .nomen_skeleton import (PARENT_BICYCLO, PARENT_CHAIN, PARENT_RETAINED,
                             PARENT_RING, PARENT_SPIRO, PARENT_TRICYCLO, Node)

STEM_EN = {
    1: "meth", 2: "eth", 3: "prop", 4: "but", 5: "pent", 6: "hex", 7: "hept",
    8: "oct", 9: "non", 10: "dec", 11: "undec", 12: "dodec", 13: "tridec",
    14: "tetradec", 15: "pentadec", 16: "hexadec", 17: "heptadec",
    18: "octadec", 19: "nonadec", 20: "icos",
    30: "triacont", 40: "tetracont", 50: "pentacont",
    60: "hexacont", 70: "heptacont", 80: "octacont", 90: "nonacont",
}

SUFFIX_EN = {
    "ol": "ol", "one": "one", "al": "al",
    "oic_acid": "oic acid", "dioic_acid": "dioic acid",
    "carboxylic_acid": "carboxylic acid",
    "dicarboxylic_acid": "dicarboxylic acid",
    "amide": "amide", "diamide": "diamide",
    "nitrile": "nitrile", "dinitrile": "dinitrile",
    "amine": "amine", "diamine": "diamine", "aminium": "aminium",
    "thiol": "thiol", "thione": "thione",
    "sulfonic_acid": "sulfonic acid", "sulfinic_acid": "sulfinic acid",
    "sulfonamide": "sulfonamide", "sulfinamide": "sulfinamide",
    "sulfonate": "sulfonate", "carboxamide": "carboxamide", "imine": "imine",
}

RETAINED_EN = {
    "benzene": "benzene", "toluene": "toluene", "xylene": "xylene",
    "naphthalene": "naphthalene", "anthracene": "anthracene",
    "phenanthrene": "phenanthrene", "phenol": "phenol", "aniline": "aniline",
    "benzoic_acid": "benzoic acid", "oxalic_acid": "oxalic acid",
    "formic_acid": "formic acid", "acetic_acid": "acetic acid",
    "propionic_acid": "propionic acid", "butyric_acid": "butyric acid",
    "formamide": "formamide", "acetamide": "acetamide",
    "formonitrile": "formonitrile", "acetonitrile": "acetonitrile",
    "pyridine": "pyridine", "pyrimidine": "pyrimidine", "pyrazine": "pyrazine",
    "pyridazine": "pyridazine", "furan": "furan", "thiophene": "thiophene",
    "pyrrole": "pyrrole", "imidazole": "imidazole", "pyrazole": "pyrazole",
    "oxazole": "oxazole", "isoxazole": "isoxazole", "thiazole": "thiazole",
    "isothiazole": "isothiazole", "indole": "indole", "quinoline": "quinoline",
    "isoquinoline": "isoquinoline", "purine": "purine",
    "quinoxaline": "quinoxaline", "quinazoline": "quinazoline",
    "cinnoline": "cinnoline", "phthalazine": "phthalazine",
    "pteridine": "pteridine", "carbazole": "carbazole", "acridine": "acridine",
    "xanthene": "xanthene", "chromene": "chromene",
    "uracil": "uracil", "thymine": "thymine", "cytosine": "cytosine",
    "adenine": "adenine", "guanine": "guanine",
    "cyclopropane": "cyclopropane", "cyclobutane": "cyclobutane",
    "cyclopentane": "cyclopentane", "cyclohexane": "cyclohexane",
    "cycloheptane": "cycloheptane", "cyclooctane": "cyclooctane",
    "cubane": "cubane", "adamantane": "adamantane",
    "piperidine": "piperidine", "morpholine": "morpholine", "1,4-dioxane": "1,4-dioxane",
    "benzamide": "benzamide",
}

RETAINED_ESTER_EN = {
    "formate": "formate", "methanoate": "methanoate",
    "acetate": "acetate", "ethanoate": "ethanoate",
    "propanoate": "propanoate", "butanoate": "butanoate",
    "benzoate": "benzoate", "oxalate": "oxalate",
}

PREFIX_EN = {
    "methyl": "methyl", "ethyl": "ethyl", "propyl": "propyl", "butyl": "butyl",
    "pentyl": "pentyl", "hexyl": "hexyl", "heptyl": "heptyl", "octyl": "octyl",
    "nonyl": "nonyl", "decyl": "decyl",
    "isopropyl": "isopropyl", "isobutyl": "isobutyl", "sec-butyl": "sec-butyl",
    "tert-butyl": "tert-butyl", "isopentyl": "isopentyl", "neopentyl": "neopentyl",
    "cyclopropyl": "cyclopropyl", "cyclobutyl": "cyclobutyl",
    "cyclopentyl": "cyclopentyl", "cyclohexyl": "cyclohexyl",
    "phenyl": "phenyl", "benzyl": "benzyl", "naphthyl": "naphthyl",
    "vinyl": "vinyl", "ethenyl": "ethenyl", "allyl": "allyl",
    "hydroxy": "hydroxy", "amino": "amino", "imino": "imino",
    "chloro": "chloro", "bromo": "bromo", "fluoro": "fluoro", "iodo": "iodo",
    "nitro": "nitro", "nitroso": "nitroso", "azido": "azido",
    "oxo": "oxo", "methoxy": "methoxy", "ethoxy": "ethoxy", "propoxy": "propoxy",
    "butoxy": "butoxy", "phenoxy": "phenoxy", "benzyloxy": "benzyloxy",
    "formyl": "formyl", "acetyl": "acetyl", "carboxy": "carboxy",
    "carbamoyl": "carbamoyl", "cyano": "cyano", "isocyano": "isocyano",
    "oxy": "oxy", "carbonyl": "carbonyl", "carbonyloxy": "carbonyloxy",
    "sulfanyl": "sulfanyl", "mercapto": "mercapto", "sulfinyl": "sulfinyl",
    "sulfonyl": "sulfonyl", "sulfo": "sulfo",
    "methylsulfanyl": "methylsulfanyl", "acetyloxy": "acetyloxy",
    "acetoxy": "acetoxy", "acetamido": "acetamido",
    "methoxycarbonyl": "methoxycarbonyl", "ethoxycarbonyl": "ethoxycarbonyl",
    "aza": "aza", "oxa": "oxa", "thia": "thia",
}

MULT_EN = {1: "", 2: "di", 3: "tri", 4: "tetra", 5: "penta", 6: "hexa",
           7: "hepta", 8: "octa", 9: "nona", 10: "deca"}
MULT_BIS_EN = {2: "bis", 3: "tris", 4: "tetrakis", 5: "pentakis"}

UNSAT_EN = {"double": "ene", "triple": "yne"}

POLYCYCLE_EN = {PARENT_BICYCLO: "bicyclo", PARENT_TRICYCLO: "tricyclo",
                PARENT_SPIRO: "spiro"}

_VOWELS = "aeiou"
_NOT_COUNTED = ("sec-", "tert-", "n-", "o-", "m-", "p-")


class MissingWord(Exception):
    """词表里没有这个词。装配中止，调用方决定兜底还是报缺词。"""

    def __init__(self, word: str):
        super().__init__(word)
        self.word = word


# 这些后缀的位号天然在末端（1 位），英文名里也不写：butanoic acid / butanal / butanenitrile
_CHAIN_TERMINAL = {"oic_acid", "dioic_acid", "al", "dial", "nitrile", "dinitrile"}


def _principal_locants(skeleton) -> list:
    locants = [str(x) for x in (skeleton.principal_locants or [])]
    if not locants:
        return []
    # 链端后缀（酸/醛/腈）在中文化名里从不带位号；环上的羧酸、磺酸、甲醛
    # 则要看有没有取代基（吡啶-3-甲酸 vs 环己烷羧酸）
    if (skeleton.parent_kind == PARENT_CHAIN and skeleton.principal_key in _CHAIN_TERMINAL) \
            or skeleton.parent_length <= 1:
        return []
    quiet = ((not skeleton.groups and not skeleton.unsaturations)
             or skeleton.retained_key == "benzene")
    if locants == ["1"] and quiet:
        return []
    return locants


def _stem(n: int) -> str:
    if n in STEM_EN:
        return STEM_EN[n]
    raise MissingWord("母体碳数:%d" % n)


def _alpha_key(name: str) -> str:
    text = str(name or "").lower()
    for prefix in _NOT_COUNTED:
        if text.startswith(prefix) and len(text) > len(prefix):
            return text[len(prefix):]
    return text


def _join_base(stem: str, unsat_parts: list[tuple[str, list[str]]],
               suffix_word: str, suffix_locants: list[str],
               ring: bool, parent_length: int) -> str:
    """母体 + 不饱和 + 后缀，处理 e 的省略。"""
    base = ("cyclo" if ring else "") + stem
    if not unsat_parts and not suffix_word:
        return base + "ane"

    if unsat_parts:
        # -ene 一律写在 -yne 前（P-31.1.1），与位号大小无关
        unsat_parts = sorted(unsat_parts, key=lambda pair: 0 if pair[0] == "double" else 1)
        text = base
        for index, (kind, locants) in enumerate(unsat_parts):
            word = UNSAT_EN[kind]
            locants = sorted(locants, key=lambda x: int(x) if x.isdigit() else 0)
            # 乙烯 / 丙烯：位号唯一，不写
            if len(unsat_parts) == 1 and locants == ["1"] and parent_length <= 3:
                locants = []
            if len(locants) > 1:
                text += "a" + "-" + ",".join(locants) + "-" + MULT_EN.get(len(locants), "") + word
            elif locants:
                text += "-" + locants[0] + "-" + word
            else:
                text += word
            if index < len(unsat_parts) - 1 or suffix_word:
                text = text[:-1] if text.endswith("e") else text
        base = text
    else:
        base = base + "ane"

    if not suffix_word:
        return base

    # 元音开头的后缀：省掉母体末 e（butane → butan-2-ol）
    if suffix_word[0] in _VOWELS and base.endswith("e"):
        base = base[:-1]
    if suffix_locants:
        return base + "-" + ",".join(suffix_locants) + "-" + suffix_word
    return base + suffix_word


def _render_node(node: Node | None) -> str:
    """取代基短语节点 → 英文。"""
    if node is None:
        return ""
    word = ""
    if node.key:
        key = node.key
        if key in PREFIX_EN:
            word = PREFIX_EN[key]
        elif key in RETAINED_EN:
            word = RETAINED_EN[key]
        elif key in RETAINED_ESTER_EN:
            word = RETAINED_ESTER_EN[key]
        elif key.startswith("(") or node.inner is not None:
            word = ""
        else:
            # 拼合的取代基名：methylpropyl → methyl + propyl
            for candidate in sorted(PREFIX_EN, key=len, reverse=True):
                if key.startswith(candidate) and len(key) > len(candidate):
                    try:
                        word = PREFIX_EN[candidate] + _render_node(Node(key=key[len(candidate):]))
                        break
                    except MissingWord:
                        continue
            if not word:
                raise MissingWord("取代基:" + key)
    if node.inner is not None:
        inner = _render_node(node.inner)
        locants = ",".join(node.inner_locants) if node.inner_locants else ""
        block = ("(" + (locants + "-" if locants else "") + inner + ")")
        tail = _render_node(node.tail) if node.tail is not None else ""
        word = block + tail
    if not word:
        raise MissingWord("取代基:" + (node.key or node.raw or "?"))
    locants = ",".join(node.locants) if node.locants else ""
    return (locants + "-" + word) if locants else word


def assemble(skeleton) -> dict:
    """Skeleton → {"name": str|None, "pending": [...]}。"""
    pending: list[str] = []
    if skeleton is None:
        return {"name": None, "pending": ["没有骨架"]}
    if skeleton.hetero_uncovered and skeleton.parent_kind != PARENT_RETAINED:
        return {"name": None, "pending": ["母体杂原子未交代:%d" % skeleton.hetero_uncovered]}

    try:
        stereo = ""
        if skeleton.stereo:
            ordered = sorted(skeleton.stereo, key=lambda pair: int(pair[0]))
            stereo = "(" + ",".join(loc + desc for loc, desc in ordered) + ")-"

        # 酯：烷基 + 酸酯（methyl acetate）
        if (skeleton.retained_key in RETAINED_ESTER_EN and skeleton.front
                and not skeleton.groups and not skeleton.unsaturations):
            alkyl = " ".join(PREFIX_EN.get(key, key) for key in skeleton.front)
            return {"name": stereo + alkyl + " " + RETAINED_ESTER_EN[skeleton.retained_key],
                    "pending": []}

        rows = []
        seen: dict[str, dict] = {}
        for group in skeleton.groups:
            signature = group.node.raw or group.node.key
            if signature in seen:
                seen[signature]["locants"].extend(group.locants)
                continue
            entry = {"key": group.node.key, "signature": signature,
                     "locants": list(group.locants), "node": group.node}
            seen[signature] = entry
            rows.append(entry)

        pieces = []
        for entry in rows:
            word = _render_node(entry["node"])
            locants = sorted(list(entry["locants"]),
                             key=lambda x: int(x) if x.isdigit() else 0)
            if locants and all(x == "1" for x in locants) and skeleton.omit_redundant_locants:
                plain_ring = (skeleton.parent_kind == PARENT_RING
                              or skeleton.retained_key == "benzene")
                single = len(rows) == 1 and not skeleton.unsaturations
                if skeleton.parent_length == 1 \
                        or (skeleton.parent_length == 2 and single and not skeleton.principal_key) \
                        or (plain_ring and single):
                    locants = []
            complex_prefix = any(ch.isdigit() for ch in word)
            wrapped = word.startswith("(") and word.endswith(")")
            mult = (MULT_BIS_EN if complex_prefix else MULT_EN).get(len(entry["locants"]), "")
            text = mult + ("(" + word + ")" if complex_prefix and not wrapped else word)
            pieces.append((_alpha_key(entry["key"]), locants, text))

        pieces.sort(key=lambda row: (row[0], row[1]))

        # 酯：烷基 + 酸酯（ethyl 2-hydroxypropanoate）。酯基位号不写。
        ester_alkyl = ""
        if skeleton.principal_key == "oate" and skeleton.front:
            counts: dict[str, int] = {}
            for key in skeleton.front:
                counts[key] = counts.get(key, 0) + 1
            ester_alkyl = " ".join(MULT_EN.get(times, "") + PREFIX_EN.get(key, key)
                                   for key, times in counts.items())

        if skeleton.retained_key:
            base = RETAINED_EN.get(skeleton.retained_key)
            if base is None:
                pending.append("保留名:" + skeleton.retained_key)
                return {"name": None, "pending": pending}
            body = base
            if not skeleton.retained_absorbs_principal and skeleton.principal_key:
                word = SUFFIX_EN.get(skeleton.principal_key)
                if word is None:
                    pending.append("后缀:" + skeleton.principal_key)
                    return {"name": None, "pending": pending}
                word = MULT_EN.get(len(skeleton.principal_locants), "") + word
                locants = _principal_locants(skeleton)
                body += ("-" + ",".join(locants) + "-" + word) if locants else word
        else:
            stem = _stem(skeleton.parent_length)
            if skeleton.parent_kind in (PARENT_SPIRO, PARENT_BICYCLO, PARENT_TRICYCLO):
                head = POLYCYCLE_EN[skeleton.parent_kind]
                stem = head + "[" + (skeleton.descriptor or "0.0") + "]" + stem
                ring = False
            else:
                ring = skeleton.parent_kind == PARENT_RING
            unsat_parts = [(item["kind"], list(item["locants"]))
                           for item in skeleton.unsaturations]
            suffix_word, suffix_locants = "", []
            if skeleton.principal_key == "oate" and ester_alkyl:
                suffix_word = "dioate" if len(skeleton.principal_locants) > 1 else "oate"
                suffix_locants = []
            elif skeleton.principal_key:
                word = SUFFIX_EN.get(skeleton.principal_key)
                if word is None:
                    pending.append("后缀:" + skeleton.principal_key)
                    return {"name": None, "pending": pending}
                suffix_word = MULT_EN.get(len(skeleton.principal_locants), "") + word
                suffix_locants = _principal_locants(skeleton)

            body = _join_base(stem, unsat_parts, suffix_word, suffix_locants, ring,
                              skeleton.parent_length)

        head = "-".join(((",".join(loc) + "-") if loc else "") + text
                        for _, loc, text in pieces)
        return {"name": ester_alkyl + (" " if ester_alkyl else "") + stereo + head + body,
                "pending": []}
    except MissingWord as exc:
        pending.append(exc.word)
        return {"name": None, "pending": pending}

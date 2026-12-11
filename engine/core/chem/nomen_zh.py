"""中文装配：把命名骨架拼成中文系统名。

这一份只做中文。它不认识英文那一套，也不读英文成品名；输入是 nomen_skeleton 的
中性骨架，输出是中文字符串。英文装配在 nomen_en.py 里另写一份。

依据：中国化学会《有机化合物命名原则 2017》。
  1. 取代基按英文字母序（2017 起弃用 CIP 次序规则），倍乘词 二/三 不计入排序。
  2. 复杂取代基（名内含阿拉伯数字）用 双/三 并加括号：2,5-双(丙-2-基)。
  3. 位号写进母体名：丁烷-2-醇、丁-1,3-二烯；位号唯一时省：乙醇、乙烯。
  4. 后缀唯一时母体不带"烷"：乙醇 / 乙醛 / 丙酸；带位号时保留"烷"：丙烷-2-醇。
  5. 全套半角标点：位号间逗号，位号与名称间连字符。
  6. 立体描述符保留拉丁字母，放最前：(2R,3S)-丁烷-2,3-二醇。

只做 2017 这一套。1980 的写法（次序规则、2-丁醇、氧代）不在这里出现——
两套塞进一份代码，任何一个开关设错都会给出既不是 2017 也不是 1980 的名字。

超出覆盖（词表里没有的词）返回 None 并列出缺哪个词，不做半截翻译。
"""
from __future__ import annotations

import re

from .nomen_skeleton import (PARENT_BICYCLO, PARENT_CHAIN, PARENT_RETAINED,
                             PARENT_RING, PARENT_SPIRO, PARENT_TRICYCLO, Node)

STEM_ZH = {1: "甲", 2: "乙", 3: "丙", 4: "丁", 5: "戊",
           6: "己", 7: "庚", 8: "辛", 9: "壬", 10: "癸"}

SUFFIX_ZH = {
    "ol": "醇", "one": "酮", "al": "醛",
    "oic_acid": "酸", "dioic_acid": "二酸",
    "carboxylic_acid": "羧酸", "dicarboxylic_acid": "二羧酸",
    "amide": "酰胺", "diamide": "二酰胺",
    "nitrile": "腈", "dinitrile": "二腈",
    "amine": "胺", "diamine": "二胺", "aminium": "铵",
    "thiol": "硫醇", "thione": "硫酮",
    "sulfonic_acid": "磺酸", "sulfinic_acid": "亚磺酸",
    "sulfonamide": "磺酰胺", "sulfinamide": "亚磺酰胺",
    "sulfonate": "磺酸酯", "carboxamide": "甲酰胺", "imine": "亚胺",
    "carbaldehyde": "甲醛",
}

RETAINED_ZH = {
    "benzene": "苯", "toluene": "甲苯", "xylene": "二甲苯",
    "naphthalene": "萘", "anthracene": "蒽", "phenanthrene": "菲",
    "phenol": "苯酚", "aniline": "苯胺",
    "benzoic_acid": "苯甲酸", "benzaldehyde": "苯甲醛", "oxalic_acid": "草酸",
    "formic_acid": "甲酸", "acetic_acid": "乙酸",
    "propionic_acid": "丙酸", "butyric_acid": "丁酸",
    "formamide": "甲酰胺", "acetamide": "乙酰胺",
    "formonitrile": "甲腈", "acetonitrile": "乙腈",
    "pyridine": "吡啶", "pyrimidine": "嘧啶", "pyrazine": "吡嗪",
    "pyridazine": "哒嗪", "furan": "呋喃", "thiophene": "噻吩",
    "pyrrole": "吡咯", "imidazole": "咪唑", "pyrazole": "吡唑",
    "oxazole": "噁唑", "isoxazole": "异噁唑", "thiazole": "噻唑",
    "isothiazole": "异噻唑", "indole": "吲哚", "quinoline": "喹啉",
    "isoquinoline": "异喹啉", "purine": "嘌呤",
    "quinoxaline": "喹喔啉", "quinazoline": "喹唑啉", "cinnoline": "噌啉",
    "phthalazine": "酞嗪", "pteridine": "蝶啶", "carbazole": "咔唑",
    "acridine": "吖啶", "xanthene": "呫吨", "chromene": "色烯",
    "uracil": "尿嘧啶", "thymine": "胸腺嘧啶", "cytosine": "胞嘧啶",
    "adenine": "腺嘌呤", "guanine": "鸟嘌呤",
    "cyclopropane": "环丙烷", "cyclobutane": "环丁烷",
    "cyclopentane": "环戊烷", "cyclohexane": "环己烷",
    "cycloheptane": "环庚烷", "cyclooctane": "环辛烷",
    "cubane": "立方烷", "adamantane": "金刚烷",
    "piperidine": "哌啶", "morpholine": "吗啉", "1,4-dioxane": "1,4-二氧杂环己烷",
    "benzamide": "苯甲酰胺",
}

# 酯：中文是 酸 + 烷基 + 酯（乙酸甲酯），英文是 烷基 + 酸酯（methyl acetate），
# 词序相反，所以两边各自拼，不互相翻译。
RETAINED_ESTER_ZH = {
    "formate": "甲酸", "methanoate": "甲酸",
    "acetate": "乙酸", "ethanoate": "乙酸",
    "propanoate": "丙酸", "butanoate": "丁酸",
    "benzoate": "苯甲酸", "oxalate": "草酸",
}

PREFIX_ZH = {
    "methyl": "甲基", "ethyl": "乙基", "propyl": "丙基", "butyl": "丁基",
    "pentyl": "戊基", "hexyl": "己基", "heptyl": "庚基", "octyl": "辛基",
    "nonyl": "壬基", "decyl": "癸基",
    "isopropyl": "异丙基", "isobutyl": "异丁基", "sec-butyl": "仲丁基",
    "tert-butyl": "叔丁基", "isopentyl": "异戊基", "neopentyl": "新戊基",
    "cyclopropyl": "环丙基", "cyclobutyl": "环丁基",
    "cyclopentyl": "环戊基", "cyclohexyl": "环己基",
    "phenyl": "苯基", "benzyl": "苄基", "naphthyl": "萘基",
    "vinyl": "乙烯基", "ethenyl": "乙烯基", "allyl": "烯丙基",
    "hydroxy": "羟基", "amino": "氨基", "imino": "亚氨基",
    "chloro": "氯", "bromo": "溴", "fluoro": "氟", "iodo": "碘",
    "nitro": "硝基", "nitroso": "亚硝基", "azido": "叠氮基",
    "oxo": "氧亚基", "methoxy": "甲氧基", "ethoxy": "乙氧基",
    "propoxy": "丙氧基", "butoxy": "丁氧基", "phenoxy": "苯氧基",
    "benzyloxy": "苄氧基",
    "formyl": "甲酰基", "acetyl": "乙酰基", "carboxy": "羧基",
    "carbamoyl": "氨基甲酰基", "cyano": "氰基", "isocyano": "异氰基",
    "oxy": "氧基", "carbonyl": "羰基", "carbonyloxy": "羰氧基",
    "sulfanyl": "巯基", "mercapto": "巯基", "sulfinyl": "亚磺酰基",
    "sulfonyl": "磺酰基", "sulfo": "磺基",
    "methylsulfanyl": "甲硫基", "acetyloxy": "乙酰氧基",
    "acetoxy": "乙酰氧基", "acetamido": "乙酰氨基",
    "methoxycarbonyl": "甲氧羰基", "ethoxycarbonyl": "乙氧羰基",
    "aza": "氮杂", "oxa": "氧杂", "thia": "硫杂",
}

# 杂环词干：-yl 自由基形式用得到（thiazol-5-yl → 噻唑-5-基）
HETERO_STEM_ZH = {
    "pyridin": "吡啶", "pyrimidin": "嘧啶", "pyrazin": "吡嗪", "pyridazin": "哒嗪",
    "furan": "呋喃", "thiophen": "噻吩", "pyrrol": "吡咯",
    "imidazol": "咪唑", "pyrazol": "吡唑", "triazol": "三唑", "tetrazol": "四唑",
    "oxazol": "噁唑", "isoxazol": "异噁唑",
    "thiazol": "噻唑", "isothiazol": "异噻唑",
    "oxadiazol": "噁二唑", "thiadiazol": "噻二唑",
    "indol": "吲哚", "quinolin": "喹啉", "isoquinolin": "异喹啉",
    "benzoxazol": "苯并噁唑", "benzothiazol": "苯并噻唑", "benzimidazol": "苯并咪唑",
    "piperidin": "哌啶", "piperazin": "哌嗪", "morpholin": "吗啉",
    "thiomorpholin": "硫代吗啉",
    "pyrrolidin": "吡咯烷", "azetidin": "氮杂环丁烷", "aziridin": "氮杂环丙烷",
    "azepan": "氮杂环庚烷", "oxan": "氧杂环己烷", "oxolan": "氧杂环戊烷",
    "thiolan": "硫杂环戊烷", "thian": "硫杂环己烷",
    "indan": "茚满", "tetralin": "四氢萘",
}

MULT_ZH = {1: "", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六",
           7: "七", 8: "八", 9: "九", 10: "十"}
MULT_BIS_ZH = {2: "双", 3: "三", 4: "四", 5: "五"}

UNSAT_ZH = {"double": "烯", "triple": "炔"}

# 苯的单取代俗名：中文教材一律写甲苯、氯苯、硝基苯，全按系统名写成
# "甲基苯"反而不像中文文献。只有苯环 + 单个取代基 + 无位号歧义时启用。
BENZENE_COMMON_ZH = {
    "methyl": "甲苯", "ethyl": "乙苯",
    "chloro": "氯苯", "bromo": "溴苯", "fluoro": "氟苯", "iodo": "碘苯",
    "nitro": "硝基苯", "amino": "苯胺", "hydroxy": "苯酚",
    "methoxy": "苯甲醚", "carboxy": "苯甲酸",
    "ethenyl": "苯乙烯", "vinyl": "苯乙烯",
}

POLYCYCLE_ZH = {PARENT_BICYCLO: "双环", PARENT_TRICYCLO: "三环", PARENT_SPIRO: "螺"}

_CN_NUM = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]
_CHAIN_STEM_EN = {"meth": "甲", "eth": "乙", "prop": "丙", "but": "丁", "pent": "戊",
                  "hex": "己", "hept": "庚", "oct": "辛", "non": "壬", "dec": "癸"}
_RADICAL_RE = re.compile(r"^(?:[0-9]+[Hh]-)?([a-z]+)-([0-9]+)-yl$")
_UNSAT_RADICAL_RE = re.compile(r"^(?:[0-9]+[Hh]-)?([a-z]+)-([0-9]+)-(en|yn)-([0-9]+)-yl$")
_NOT_COUNTED = ("sec-", "tert-", "n-", "o-", "m-", "p-")


class MissingWord(Exception):
    """词表里没有这个词。装配中止，调用方报缺词。"""

    def __init__(self, word: str):
        super().__init__(word)
        self.word = word


# ---------------------------------------------------------------- 小工具

def _stem(n: int) -> str:
    """碳数 → 天干词干。1-10 用天干，11 起按中文数字组合（十一、二十一）。"""
    if n in STEM_ZH:
        return STEM_ZH[n]
    if 11 <= n <= 99:
        tens, ones = divmod(n, 10)
        head = "十" if tens == 1 else _CN_NUM[tens] + "十"
        return head + (_CN_NUM[ones] if ones else "")
    raise MissingWord("母体碳数:%d" % n)


def _locants(items) -> str:
    values = [str(x) for x in items]
    if values and all(v.isdigit() for v in values):
        values = [str(v) for v in sorted(int(v) for v in values)]
    return ",".join(values)


def _mult(count: int, complex_prefix: bool = False) -> str:
    if count <= 1:
        return ""
    table = MULT_BIS_ZH if complex_prefix else MULT_ZH
    return table.get(count, _CN_NUM[count] if count < len(_CN_NUM) else str(count))


def _alpha_key(name: str) -> str:
    text = str(name or "").lower()
    for prefix in _NOT_COUNTED:
        if text.startswith(prefix) and len(text) > len(prefix):
            return text[len(prefix):]
    return text


def _chain_stem_en(base: str) -> str | None:
    for key in sorted(_CHAIN_STEM_EN, key=len, reverse=True):
        if base.startswith(key):
            if base[len(key):] in ("", "an", "en", "yn", "ane", "ene", "yne"):
                return _CHAIN_STEM_EN[key]
    return None


def _stem_radical(text: str) -> str | None:
    """2013 规范的自由基名：propan-2-yl → 丙-2-基，thiazol-5-yl → 噻唑-5-基。"""
    match = _UNSAT_RADICAL_RE.match(text)
    if match:
        base, first, kind, second = match.groups()
        stem = HETERO_STEM_ZH.get(base) or _chain_stem_en(base)
        if stem:
            return stem + "-" + first + "-" + UNSAT_ZH["double" if kind == "en" else "triple"] \
                + "-" + second + "-基"
        return None
    match = _RADICAL_RE.match(text)
    if not match:
        return None
    base, locant = match.groups()
    stem = HETERO_STEM_ZH.get(base) or _chain_stem_en(base)
    return (stem + "-" + locant + "-基") if stem else None


def _token(key: str) -> str:
    """语义键 → 中文词。认不出来就抛 MissingWord。"""
    if key in PREFIX_ZH:
        return PREFIX_ZH[key]
    if key in RETAINED_ZH:
        return RETAINED_ZH[key]
    radical = _stem_radical(key)
    if radical:
        return radical
    for mult, word in sorted(MULT_ZH.items(), key=lambda kv: -len(kv[1] or "")):
        if word and key.startswith(word) and len(key) > len(word):
            try:
                return word + _token(key[len(word):])
            except MissingWord:
                break
    for prefix in sorted(PREFIX_ZH, key=len, reverse=True):
        if key.startswith(prefix) and len(key) > len(prefix):
            try:
                return PREFIX_ZH[prefix] + _token(key[len(prefix):])
            except MissingWord:
                break
    raise MissingWord("取代基:" + key)


def _render_node(node: Node | None) -> str:
    """取代基短语节点 → 中文。与英文那一份结构对称，只是换词与换位号写法。"""
    if node is None:
        return ""
    if node.inner is not None:
        inner = _render_node(node.inner)
        locants = _locants(node.inner_locants) if node.inner_locants else ""
        block = "(" + (locants + "-" if locants else "") + inner + ")"
        tail = _render_node(node.tail) if node.tail is not None else ""
        word = block + tail
    else:
        word = _token(node.key)
    if not word:
        raise MissingWord("取代基:" + (node.key or node.raw or "?"))
    locants = _locants(node.locants) if node.locants else ""
    return (locants + "-" + word) if locants else word


# ---------------------------------------------------------------- 组装

# 这些后缀的位号天然在末端（1 位），中文名里一律不写：丁酸、丁醛、丁腈、环己烷羧酸
_CHAIN_TERMINAL = {"oic_acid", "dioic_acid", "al", "dial", "nitrile", "dinitrile"}

# 环母体接这些辅音开头的后缀时要保留"烷"：环己烷羧酸、苯磺酸
_RING_KEEP_ANE = {"羧酸", "二羧酸", "磺酸", "亚磺酸", "磺酰胺", "亚磺酰胺", "甲醛"}


def _principal_locants(skeleton) -> list[str]:
    """主官能团位号：唯一且无取代基时省（乙醇），有取代基时写（2-甲氧基乙烷-1-醇），
    苯环上的单个主官能团也省（苯磺酸）。"""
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


def _base_word(skeleton, stem: str, unsat_parts, suffix_word: str,
               suffix_locants: list[str]) -> str:
    parent_length = skeleton.parent_length
    """母体 + 不饱和 + 后缀。中文的"烷"去留规则与英文省 e 不是一回事，单独写。"""
    # -烯 一律写在 -炔 前（P-31.1.1）
    unsat_parts = sorted(unsat_parts, key=lambda pair: 0 if pair[0] == "double" else 1)
    unsat_text = ""
    for kind, locants in unsat_parts:
        locants = sorted(locants, key=lambda x: int(x) if x.isdigit() else 0)
        if len(unsat_parts) == 1 and locants == ["1"] and parent_length <= 3:
            locants = []
        piece = _mult(len(locants)) + UNSAT_ZH[kind]
        unsat_text += ("-" + _locants(locants) + "-" + piece) if locants else piece

    if suffix_word:
        if suffix_locants:
            # 丙烷-2-醇 / 丁-2-烯-1-醇：带位号时保留"烷"（有烯时用烯）
            return stem + (unsat_text or "烷") + "-" + _locants(suffix_locants) + "-" + suffix_word
        # 乙醇 / 乙醛 / 丙酸：后缀唯一，母体不带"烷"；
        # 但环母体接羧酸/磺酸这类后缀时要保留"烷"（环己烷羧酸）
        if skeleton.parent_kind == PARENT_RING and suffix_word in _RING_KEEP_ANE:
            return stem + unsat_text + "烷" + suffix_word
        return stem + unsat_text + suffix_word
    if unsat_text:
        return stem + unsat_text
    return stem + "烷"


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

        # 酯：酸 + 烷基 + 酯（乙酸甲酯）
        if (skeleton.retained_key in RETAINED_ESTER_ZH and skeleton.front
                and not skeleton.groups and not skeleton.unsaturations):
            alkyl = ""
            for key in skeleton.front:
                alkyl += PREFIX_ZH.get(key, "").replace("基", "") or _token(key).replace("基", "")
            return {"name": stereo + RETAINED_ESTER_ZH[skeleton.retained_key] + alkyl + "酯",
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
            locants = list(entry["locants"])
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
            text = _mult(len(entry["locants"]), complex_prefix) + (
                "(" + word + ")" if complex_prefix and not wrapped else word)
            pieces.append((_alpha_key(entry["key"]), locants, text))

        pieces.sort(key=lambda row: (row[0], _locants(row[1])))

        # 苯的单取代俗名：甲苯 / 氯苯 / 硝基苯
        if (skeleton.retained_key == "benzene"
                and len(rows) == 1 and len(rows[0]["locants"]) <= 1
                and not skeleton.unsaturations
                and not skeleton.principal_key):
            common = BENZENE_COMMON_ZH.get(rows[0]["key"])
            if common:
                return {"name": stereo + common, "pending": []}

        # 酯：酸 + 烷基 + 酯（2-羟基丙酸乙酯）。酸的骨架仍按母体拼，
        # 酯基位号不写，烷基来自 front。
        ester_body = None
        if skeleton.principal_key == "oate" and skeleton.front:
            unsat_text = ""
            for item in sorted(skeleton.unsaturations,
                               key=lambda u: 0 if u["kind"] == "double" else 1):
                kind = item["kind"]
                locants = sorted(item["locants"], key=lambda x: int(x) if x.isdigit() else 0)
                piece = _mult(len(locants)) + UNSAT_ZH[kind]
                unsat_text += ("-" + _locants(locants) + "-" + piece) if locants else piece
            acid = _stem(skeleton.parent_length) + unsat_text + (
                "二酸" if len(skeleton.principal_locants) > 1 else "酸")
            counts: dict[str, int] = {}
            for key in skeleton.front:
                counts[key] = counts.get(key, 0) + 1
            alkyl = ""
            for key, times in counts.items():
                alkyl += _mult(times) + _token(key).replace("基", "")
            ester_body = acid + alkyl + "酯"

        if ester_body is not None:
            body = ester_body
        elif skeleton.retained_key:
            body = RETAINED_ZH.get(skeleton.retained_key)
            if body is None:
                raise MissingWord("保留名:" + skeleton.retained_key)
            if not skeleton.retained_absorbs_principal and skeleton.principal_key:
                word = SUFFIX_ZH.get(skeleton.principal_key)
                if word is None:
                    raise MissingWord("后缀:" + skeleton.principal_key)
                locants = _principal_locants(skeleton)
                word = _mult(len(skeleton.principal_locants)) + word
                body += ("-" + _locants(locants) + "-" + word) if locants else word
        else:
            stem = _stem(skeleton.parent_length)
            if skeleton.parent_kind in (PARENT_SPIRO, PARENT_BICYCLO, PARENT_TRICYCLO):
                stem = POLYCYCLE_ZH[skeleton.parent_kind] + "[" + \
                    (skeleton.descriptor or "0.0") + "]" + stem
            elif skeleton.parent_kind == PARENT_RING:
                stem = "环" + stem
            unsat_parts = [(item["kind"], list(item["locants"]))
                           for item in skeleton.unsaturations]
            suffix_word, suffix_locants = "", []
            if skeleton.principal_key:
                word = SUFFIX_ZH.get(skeleton.principal_key)
                if word is None:
                    raise MissingWord("后缀:" + skeleton.principal_key)
                locants = _principal_locants(skeleton)
                suffix_word = _mult(len(skeleton.principal_locants)) + word
                if locants:
                    suffix_locants = locants
            body = _base_word(skeleton, stem, unsat_parts, suffix_word, suffix_locants)

        head = "-".join(((_locants(loc) + "-") if loc else "") + text
                        for _, loc, text in pieces)
        return {"name": stereo + head + body, "pending": []}
    except MissingWord as exc:
        pending.append(exc.word)
        return {"name": None, "pending": pending}

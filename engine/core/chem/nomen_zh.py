"""结构 → 中文系统名（按中国化学会《有机化合物命名原则》的构词规则渲染）。

为什么不是"英文名换个词"：
  英文 IUPAC 把取代基按**英文字母序**排，中文按**次序规则**（CIP 顺序规则的
  扩展）由小到大排。两条序不同，靠字符串替换一定排错。所以这里不吃英文名，
  吃 openclatura 的 AssemblyParts：母体长度、环/链、保留名、主官能团位号、
  不饱和键、取代基及其原子集合，全部是结构化字段。

排序用的比较器 `_cip_key` 是 CIP 逐层展开的近似实现：同一原子的邻居按原子序数
降序排成元组逐项比，相同再进下一层；多重键按重数复制邻居（芳香键复制一次）；
环闭合处用幻原子截断，避免无限递归。它只决定取代基的**先后**，不影响分子；
出现不可比的情形时退回录入顺序并在 notes 里写明，不假装排对。

渲染不出来就返回 None 并列出缺哪个词——给一个错的中文名比不给更糟。
"""
from __future__ import annotations

import re

# ---------------------------------------------------------------- 词表

# 天干词干：碳数 → 字。11 起按"十一/十二…"组合，20 起按"二十…"组合。
STEM_ZH = {
    1: "甲", 2: "乙", 3: "丙", 4: "丁", 5: "戊",
    6: "己", 7: "庚", 8: "辛", 9: "壬", 10: "癸",
}

# 主官能团后缀：openclatura 的 FunctionalGroupRule.suffix → 中文后缀。
SUFFIX_ZH = {
    "ol": "醇", "diol": "二醇", "triol": "三醇", "tetrol": "四醇",
    "one": "酮", "dione": "二酮",
    "al": "醛", "dial": "二醛",
    "oic acid": "酸", "dioic acid": "二酸",
    "carboxylic acid": "羧酸", "dicarboxylic acid": "二羧酸",
    "amide": "酰胺", "diamide": "二酰胺", "carboxamide": "甲酰胺", "imine": "亚胺",
    "nitrile": "腈", "dinitrile": "二腈",
    "amine": "胺", "diamine": "二胺",
    "aminium": "铵",
    "thiol": "硫醇",
    "sulfonic acid": "磺酸", "sulfinic acid": "亚磺酸",
    "sulfonamide": "磺酰胺", "sulfinamide": "亚磺酰胺", "sulfonate": "磺酸酯",
}

# 保留名（openclatura 的 retained_name）→ 中文。母体本身已含官能团时用它，
# 不再另拼后缀。
RETAINED_ZH = {
    "benzene": "苯", "toluene": "甲苯", "xylene": "二甲苯",
    "naphthalene": "萘", "anthracene": "蒽", "phenanthrene": "菲",
    "phenol": "苯酚", "aniline": "苯胺",
    "benzoic acid": "苯甲酸", "oxalic acid": "草酸",
    "formic acid": "甲酸", "acetic acid": "乙酸", "propionic acid": "丙酸",
    "butyric acid": "丁酸",
    "formamide": "甲酰胺", "acetamide": "乙酰胺",
    "formonitrile": "甲腈", "acetonitrile": "乙腈",
    "pyridine": "吡啶", "pyrimidine": "嘧啶", "pyrazine": "吡嗪",
    "pyridazine": "哒嗪", "furan": "呋喃", "thiophene": "噻吩",
    "pyrrole": "吡咯", "imidazole": "咪唑", "pyrazole": "吡唑",
    "oxazole": "噁唑", "isoxazole": "异噁唑",
    "thiazole": "噻唑", "isothiazole": "异噻唑",
    "indole": "吲哚", "quinoline": "喹啉", "isoquinoline": "异喹啉",
    "quinoxaline": "喹喔啉", "quinazoline": "喹唑啉", "cinnoline": "噌啉",
    "phthalazine": "酞嗪", "pteridine": "蝶啶", "carbazole": "咔唑",
    "acridine": "吖啶", "xanthene": "呫吨", "chromene": "色烯",
    "purine": "嘌呤",
    "uracil": "尿嘧啶", "thymine": "胸腺嘧啶", "cytosine": "胞嘧啶",
    "adenine": "腺嘌呤", "guanine": "鸟嘌呤",
    "cyclopropane": "环丙烷", "cyclobutane": "环丁烷",
    "cyclopentane": "环戊烷", "cyclohexane": "环己烷",
    "cycloheptane": "环庚烷", "cyclooctane": "环辛烷",
    "cubane": "立方烷", "adamantane": "金刚烷",
}

# 酯：openclatura 的保留名只到"酸"那一段，烷基由 front_modifiers 单独给。
# 中文是 酸 + 烷基 + 酯（乙酸甲酯），英文是 烷基 + 酸酯（methyl acetate），
# 词序正好相反，所以不能整段替换。
RETAINED_ESTER = {
    "formate": "甲酸", "methanoate": "甲酸",
    "acetate": "乙酸", "ethanoate": "乙酸",
    "propanoate": "丙酸", "butanoate": "丁酸",
    "benzoate": "苯甲酸", "oxalate": "草酸",
}

# 苯环上"俗名优先"的经典单取代物：中文教材一律用甲苯、氯苯、硝基苯这一套，
# 全按系统名写成"甲基苯"反而不像中文文献。
BENZENE_COMMON = {
    "methyl": "甲苯", "ethyl": "乙苯",
    "chloro": "氯苯", "bromo": "溴苯", "fluoro": "氟苯", "iodo": "碘苯",
    "nitro": "硝基苯", "amino": "苯胺", "hydroxy": "苯酚",
    "methoxy": "苯甲醚", "carboxy": "苯甲酸",
}

# 取代基/前缀：英文（不带位号、不带倍乘词）→ 中文。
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
    "oxo": "氧亚基",
    "methoxy": "甲氧基", "ethoxy": "乙氧基", "propoxy": "丙氧基",
    "butoxy": "丁氧基", "phenoxy": "苯氧基", "benzyloxy": "苄氧基",
    "formyl": "甲酰基", "acetyl": "乙酰基", "carboxy": "羧基",
    "carbamoyl": "氨基甲酰基", "cyano": "氰基", "isocyano": "异氰基",
    "oxy": "氧基", "carbonyl": "羰基", "carbonyloxy": "羰氧基", "sulfanyl": "巯基", "mercapto": "巯基", "sulfinyl": "亚磺酰基",
    "sulfonyl": "磺酰基", "sulfo": "磺基",
    "methylsulfanyl": "甲硫基", "acetyloxy": "乙酰氧基",
    "acetoxy": "乙酰氧基", "acetamido": "乙酰氨基",
    "methoxycarbonyl": "甲氧羰基", "ethoxycarbonyl": "乙氧羰基",
    "aza": "氮杂", "oxa": "氧杂", "thia": "硫杂",
}

# 杂环词干：英文词干 → 中文。这些在 "-yl" 自由基形式里高频出现
# （thiazol-5-yl、oxolan-2-yl、piperidin-1-yl），句子本身由 _stem_radical 拼。
HETERO_STEM_ZH = {
    "pyridin": "吡啶", "pyrimidin": "嘧啶", "pyrazin": "吡嗪", "pyridazin": "哒嗪",
    "furan": "呋喃", "thiophen": "噻吩", "pyrrol": "吡咯",
    "imidazol": "咪唑", "pyrazol": "吡唑", "triazol": "三唑", "tetrazol": "四唑",
    "oxazol": "噁唑", "isoxazol": "异噁唑",
    "thiazol": "噻唑", "isothiazol": "异噻唑",
    "oxadiazol": "噁二唑", "thiadiazol": "噻二唑",
    "indol": "吲哚", "quinolin": "喹啉", "isoquinolin": "异喹啉",
    "benzoxazol": "苯并噁唑", "benzothiazol": "苯并噻唑", "benzimidazol": "苯并咪唑",
    "piperidin": "哌啶", "piperazin": "哌嗪", "morpholin": "吗啉", "thiomorpholin": "硫代吗啉",
    "pyrrolidin": "吡咯烷", "azetidin": "氮杂环丁烷", "aziridin": "氮杂环丙烷",
    "azepan": "氮杂环庚烷", "oxan": "氧杂环己烷", "oxolan": "氧杂环戊烷",
    "thiolan": "硫杂环戊烷", "thian": "硫杂环己烷",
    "indan": "茚满", "tetralin": "四氢萘",
}

# 倍乘词：简单取代基 di/tri…；复杂取代基（自带位号、要加括号）bis/tris…
MULT_SIMPLE = {"di": "二", "tri": "三", "tetra": "四", "penta": "五",
               "hexa": "六", "hepta": "七", "octa": "八", "nona": "九", "deca": "十"}
MULT_COMPLEX = {"bis": "双", "tris": "三", "tetrakis": "四", "pentakis": "五"}

# 不饱和键：openclatura 的 bond_key → 中文
UNSAT_ZH = {"double": "烯", "triple": "炔"}

# 双环/三环描述符的英文前缀 → 中文
POLYCYCLE_ZH = {"bicyclo": "双环", "tricyclo": "三环", "tetracyclo": "四环"}

# 位号写法：infix = 丁烷-2-醇（2017 规范 / 本插件默认）
#           prefix = 2-丁醇（1980 规范，教材里仍常见）
DEFAULT_LOCANT_STYLE = "infix"

# 取代基排列：alpha = 英文字母序（中国化学会 2017 起的规范，与 IUPAC 一致）
#             cip   = 次序规则由小到大（1980 规范，多数教材仍在用）
DEFAULT_ORDER = "alpha"

# 同一个概念在两版规范里用字不同的地方，按 dialect 切换。
# c2017 = 现行规范；c1980 = 旧规范（教材口径）。
DIALECT = {
    "c2017": {},                      # 见 PREFIX_ZH 里的默认用字
    "c1980": {"氧亚基": "氧代"},
}

_CN_NUM = ["", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"]


# ---------------------------------------------------------------- 小工具

def _stem(n: int) -> str | None:
    """碳数 → 天干词干。1-10 用天干；11 起按中文数字组合（十一、二十一）。"""
    if n in STEM_ZH:
        return STEM_ZH[n]
    if n < 11 or n > 99:
        return None
    tens, ones = divmod(n, 10)
    head = "十" if tens == 1 else _CN_NUM[tens] + "十"
    return head + (_CN_NUM[ones] if ones else "")


def _locants(items) -> str:
    values = [str(x) for x in items]
    if values and all(v.isdigit() for v in values):
        values = [str(v) for v in sorted(int(v) for v in values)]
    return ",".join(values)


def _mult(n: int, complex_prefix: bool = False) -> str:
    """倍乘词。n=1 不出词；复杂取代基用 双/三，简单取代基用 二/三。"""
    if n <= 1:
        return ""
    if complex_prefix:
        return {2: "双", 3: "三", 4: "四", 5: "五"}.get(n, _CN_NUM[n] if n < len(_CN_NUM) else str(n))
    return _CN_NUM[n] if n < len(_CN_NUM) else str(n)


# ---------------------------------------------------------------- 次序规则
#
# 比较两个取代基谁"大"。CIP 的做法是逐层展开：
#   同一原子上挂的原子按原子序数降序排开，逐项比；全同再进下一层。
# 多重键按重数复制邻居；芳香键复制一次；环闭合处用幻原子（空元组）截断。
# 结果只用来决定前缀的先后，不影响结构。

_MAX_DEPTH = 6


def _atom_branch(mol, atom_idx: int, parent_idx: int | None, depth: int, seen: frozenset):
    if depth > _MAX_DEPTH:
        return ()
    atom = mol.GetAtomWithIdx(atom_idx)
    entries = []
    for bond in atom.GetBonds():
        other_idx = bond.GetOtherAtomIdx(atom_idx)
        if other_idx == parent_idx:
            continue
        other = mol.GetAtomWithIdx(other_idx)
        order = bond.GetBondTypeAsDouble()
        copies = 3 if order >= 2.9 else (2 if order >= 1.4 else 1)
        for _ in range(copies):
            if other_idx in seen:
                entries.append((other.GetAtomicNum(), ()))
            else:
                entries.append((other.GetAtomicNum(),
                                _atom_branch(mol, other_idx, atom_idx, depth + 1,
                                             seen | {other_idx})))
    for _ in range(atom.GetTotalNumHs()):
        entries.append((1, ()))
    entries.sort(reverse=True)
    return tuple(entries)


def _cip_key(mol, root_idx: int, attachment_idx: int | None):
    return _atom_branch(mol, root_idx, attachment_idx, 0, frozenset({root_idx}))


def _attachment_atom(mol, item, parent_atoms):
    """取代基挂到母体上的那个原子：原子集合里与母体原子成键者。"""
    for idx in sorted(item.atom_ids or ()):
        for bond in mol.GetAtomWithIdx(idx).GetBonds():
            if bond.GetOtherAtomIdx(idx) in parent_atoms:
                return idx, bond.GetOtherAtomIdx(idx)
    return None, None


# ---------------------------------------------------------------- 字母序
#
# 中国化学会 2017 起改用英文字母序（与 IUPAC 一致），不再用 CIP 次序规则。
# 计不计入排序的老规矩照旧：di/tri/tetra 这类倍乘词不计，斜体的 sec-/tert-
# 不计；iso-、neo-、cyclo-、以及 complex 取代基的 bis/tris 要计。

_NOT_COUNTED = ("sec-", "tert-", "n-", "o-", "m-", "p-")


def _alpha_key(name: str) -> str:
    text = str(name or "").strip().strip("()").lower()
    for prefix in _NOT_COUNTED:
        if text.startswith(prefix) and len(text) > len(prefix):
            text = text[len(prefix):]
            break
    return text


# ---------------------------------------------------------------- 各段渲染

def _stereo_prefix(parts) -> str:
    """(2R,3S)- ：中文沿用拉丁字母，位置在最前。"""
    features = list(getattr(parts, "stereo_features", None) or [])
    if not features:
        return ""
    try:
        ordered = sorted(features, key=lambda pair: int(str(pair[0]).strip("'")))
    except (TypeError, ValueError):
        ordered = features
    return "(" + ",".join(str(loc) + str(desc) for loc, desc in ordered) + ")-"


def _hetero_guard(parts, mol, pending: list[str]) -> bool:
    """母体环上的杂原子必须被 a 前缀（氮杂/氧杂/硫杂）交代掉，否则拒绝。

    融合杂环（喹唑啉、苯并噁唑）的杂原子信息写在保留名里；一旦保留名没命中、
    退化成"双环[x.y.z]某烷"，杂原子就会被悄悄丢掉——那种名字看起来正常，
    其实指错了分子。宁可不出，也不出一个错的。
    """
    if mol is None:
        return True
    parents = set(getattr(parts, "parent_atom_ids", None) or ())
    if not parents:
        return True
    hetero = sum(1 for idx in parents
                 if mol.GetAtomWithIdx(idx).GetAtomicNum() not in (6, 1))
    covered = sum(len(getattr(item, "locants", None) or [1])
                  for item in (getattr(parts, "a_prefixes", None) or []))
    if hetero > covered:
        pending.append("母体杂原子未交代:%d 个" % (hetero - covered))
        return False
    return True


def _parent_stem(parts, pending: list[str], mol=None) -> str | None:
    """母体词干（不含烷/烯/炔）：苯 / 环己 / 丁 / 双环[2.1.1]己 / 螺[5.5]十一。"""
    descriptor = getattr(parts, "polycycle_descriptor", None)
    spiro = getattr(parts, "is_spiro", False)
    spiro_xy = getattr(parts, "spiro_xy", None) or ()
    bicycle = getattr(parts, "is_bicycle", False)
    bicycle_xyz = getattr(parts, "bicycle_xyz", None) or ()
    tricyclo = getattr(parts, "tricyclo_xyzw", None) or ()
    stem = _stem(int(getattr(parts, "parent_length", 0) or 0))
    if stem is None:
        pending.append("母体碳数:" + str(getattr(parts, "parent_length", "?")))
        return None
    if spiro and spiro_xy:
        return "螺[" + ".".join(str(x) for x in spiro_xy) + "]" + stem
    if descriptor:
        text = str(descriptor)
        for en, zh in POLYCYCLE_ZH.items():
            if text.startswith(en):
                return zh + text[len(en):] + stem
        pending.append("多环描述符:" + text)
        return None
    if bicycle and bicycle_xyz and any(bicycle_xyz):
        return "双环[" + ".".join(str(x) for x in bicycle_xyz) + "]" + stem
    if tricyclo and any(tricyclo):
        return "三环[" + ".".join(str(x) for x in tricyclo) + "]" + stem
    if getattr(parts, "is_ring", False):
        if not _hetero_guard(parts, mol, pending):
            return None
        return "环" + stem
    return stem


def _unsaturation(parts, pending: list[str]) -> tuple[list[tuple[str, list[str]]], str]:
    """不饱和部分：[(烯, ["1","3"]), (炔, ["1"])]。倍乘词在"烯"前面（二烯）。"""
    items = list(getattr(parts, "unsaturations", None) or [])
    if not items:
        return [], ""
    groups: dict[str, list[str]] = {}
    order: list[str] = []
    for item in items:
        kind = UNSAT_ZH.get(str(getattr(item, "bond_key", "")))
        if kind is None:
            pending.append("不饱和键:" + str(getattr(item, "bond_key", "")))
            return [], ""
        if kind not in groups:
            groups[kind] = []
            order.append(kind)
        groups[kind].extend(str(x) for x in (item.locants or []))
    if (len(order) == 1 and len(groups[order[0]]) == 1
            and groups[order[0]] == ["1"]
            and int(getattr(parts, "parent_length", 0) or 0) <= 3):
        # 乙烯 / 丙烯：位号唯一，英文也不写（ethene / propene）
        return [(order[0], [])], ""
    # IUPAC P-31.1.1：-ene 一律写在 -yne 前面，与位号大小无关
    order.sort(key=lambda kind: 0 if kind == "烯" else 1)
    return [(kind, groups[kind]) for kind in order], ""


def _suffix(parts, pending: list[str]) -> tuple[str, str]:
    """(中文后缀, 位号串)。位号已省略时返回空串——由调用方决定要不要 烷。"""
    group = getattr(parts, "principal_group", None)
    if group is None:
        return "", ""
    rule = getattr(group, "resolved_rule", None)
    suffix = getattr(rule, "suffix", None) if rule is not None else None
    if not suffix:
        pending.append("官能团:" + str(getattr(group, "key", "?")))
        return "", ""
    word = SUFFIX_ZH.get(str(suffix))
    if word is None:
        pending.append("后缀:" + str(suffix))
        return "", ""
    locants = [str(x) for x in (getattr(group, "locants", None) or [])]
    # 多个同类官能团：ol → 二醇，one → 二酮，oic acid → 二酸
    word = _mult(len(locants)) + word
    if not locants or locants == ["1"] or getattr(parts, "elide_principal_group_locants", False):
        return word, []
    return word, locants


_CHAIN_STEM_EN = {"meth": "甲", "eth": "乙", "prop": "丙", "but": "丁", "pent": "戊",
                  "hex": "己", "hept": "庚", "oct": "辛", "non": "壬", "dec": "癸"}
_RADICAL_RE = re.compile(r"^(?:[0-9]+[Hh]-)?([a-z]+)-([0-9]+)-yl$")
_UNSAT_RADICAL_RE = re.compile(r"^(?:[0-9]+[Hh]-)?([a-z]+)-([0-9]+)-(en|yn)-([0-9]+)-yl$")
_STEREO_PREFIX_RE = re.compile(r"^\(([^)]*[RSEZ][^)]*)\)-(.+)$")


def _chain_stem_en(base: str) -> str | None:
    for key in sorted(_CHAIN_STEM_EN, key=len, reverse=True):
        if base.startswith(key):
            if base[len(key):] in ("", "an", "en", "yn", "ane", "ene", "yne"):
                return _CHAIN_STEM_EN[key]
    return None


def _stem_radical(text: str) -> str | None:
    """IUPAC 2013 的自由基名：propan-2-yl → 丙-2-基，thiazol-5-yl → 噻唑-5-基。

    这是 2013 规范对"异丙基"一类俗名的系统替代写法，药名里到处都是，
    所以按词干 + 位号 + 基 的规则拼，而不是逐个登记。
    """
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
    if stem:
        return stem + "-" + locant + "-基"
    return None


def _zh_token(name: str, pending: list[str]) -> str | None:
    """单个英文取代基名 → 中文。带位号、带括号的复杂取代基递归处理。"""
    if not name:
        return None
    direct = PREFIX_ZH.get(name)
    if direct:
        return direct
    text = name.lstrip("-")
    # 取代基名里带立体描述符：(2S)-2-methylbutyl：描述符原样留在最前
    stereo = _STEREO_PREFIX_RE.match(text)
    if stereo:
        inner = _zh_token(stereo.group(2), pending)
        if inner:
            return "(" + stereo.group(1) + ")-" + inner
    radical = _stem_radical(text)
    if radical:
        return radical
    for key in sorted(MULT_SIMPLE, key=len, reverse=True):
        if name.startswith(key) and len(name) > len(key):
            rest = _zh_token(name[len(key):], pending)
            if rest:
                return MULT_SIMPLE[key] + rest
            break
    # 带位号的复杂取代基：4-(2-methylpropyl)phenyl / 2-chloroethyl
    head, sep, tail = name.partition("-")
    if sep and head and all(ch.isdigit() or ch == "," for ch in head):
        inner = _zh_token(tail, pending)
        if inner:
            return head + "-" + inner
    # 括号包住的子取代基：(2-methylpropyl)phenyl
    if name.startswith("("):
        depth = 0
        for idx, ch in enumerate(name):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    inner = _zh_token(name[1:idx], pending)
                    outer = _zh_token(name[idx + 1:], pending) if name[idx + 1:] else ""
                    if inner and outer is not None:
                        return "(" + inner + ")" + outer
                    break
    # 拼合的取代基名：methylpropyl → 甲基 + 丙基（长词优先，避免 meth 吃掉 methyl）
    for key in sorted(PREFIX_ZH, key=len, reverse=True):
        if name.startswith(key) and len(name) > len(key):
            rest = _zh_token(name[len(key):], pending)
            if rest:
                return PREFIX_ZH[key] + rest
            break
    pending.append("取代基:" + name)
    return None


def _prefix_rows(mol, parts, pending: list[str], order: str = DEFAULT_ORDER):
    """[(排序键, 位号串, 中文片段)]：取代基按 order 排好。"""
    parent_atoms = set(getattr(parts, "parent_atom_ids", None) or ())
    grouped: dict[str, list[str]] = {}
    order_list: list[str] = []
    keys: dict[str, tuple] = {}
    alpha: dict[str, str] = {}
    complex_flag: dict[str, bool] = {}

    entries = []
    for item in list(getattr(parts, "substituents", None) or []):
        entries.append((item, False))
    for item in list(getattr(parts, "a_prefixes", None) or []):
        entries.append((item, True))

    for item, is_a_prefix in entries:
        name = str(getattr(item, "name", "") or "")
        nested = name.startswith("(") and name.endswith(")")
        bare = name[1:-1] if nested else name
        if bare in grouped:
            pass
        else:
            grouped[bare] = []
            order_list.append(bare)
            complex_flag[bare] = nested
            alpha[bare] = _alpha_key(bare)
            keys[bare] = ()
            if order == "cip" and mol is not None and not is_a_prefix:
                root, attach = _attachment_atom(mol, item, parent_atoms)
                if root is None:
                    pending.append("取代基挂点:" + bare)
                else:
                    keys[bare] = _cip_key(mol, root, attach)
        grouped[bare].extend(str(x) for x in (getattr(item, "locants", None) or []))

    rows = []
    for bare in order_list:
        word = _zh_token(bare, pending)
        if word is None:
            continue
        locants = grouped[bare]
        if all(x == "1" for x in locants) and getattr(parts, "omit_redundant_locants", False):
            single_parent = int(getattr(parts, "parent_length", 0) or 0) == 1
            plain_ring = (getattr(parts, "is_ring", False)
                          and not getattr(parts, "is_bicycle", False)
                          and not getattr(parts, "is_spiro", False)
                          and not getattr(parts, "is_polycycle", False))
            sole_on_ring = (plain_ring and len(order_list) == 1
                            and not (getattr(parts, "unsaturations", None) or []))
            if single_parent or sole_on_ring:
                locants = []
        # 复杂取代基的判据是"名字内部已含阿拉伯数字"（2017 规范）：含则用 双/三
        # 并加括号，不含则用 二/三 不加括号。
        is_complex = any(ch.isdigit() for ch in word)
        piece = _mult(len(grouped[bare]), is_complex) + (
            "(" + word + ")" if is_complex else word)
        rows.append((bare, alpha[bare], keys[bare], locants, piece))

    if len(rows) > 1:
        if order == "cip":
            if all(row[2] for row in rows):
                rows.sort(key=lambda row: row[2])
            else:
                pending.append("次序规则退化为字母序")
                rows.sort(key=lambda row: (row[1], row[3]))
        else:
            # 字母序：同名再按位号小者在前
            rows.sort(key=lambda row: (row[1], row[3]))
    return [(row[2] if order == "cip" else row[1], row[3], row[4]) for row in rows]


def _benzene_common(parts, rows, pending: list[str]) -> str | None:
    """苯的单取代俗名：甲基苯 → 甲苯，氯苯、硝基苯同理。"""
    if not getattr(parts, "is_ring", False) or getattr(parts, "retained_name", None) != "benzene":
        return None
    if len(rows) != 1 or getattr(parts, "unsaturations", None):
        return None
    locants, piece = rows[0][1], rows[0][2]
    if locants and locants != ["1"]:
        return None
    bare = piece[1:] if piece[:1] in ("二", "三") else piece
    english = {v: k for k, v in PREFIX_ZH.items()}
    key = english.get(bare)
    return BENZENE_COMMON.get(key) if key else None


# ---------------------------------------------------------------- 组装

def _flip_locants(locants, length):
    """位号整体反向：n -> L+1-n。非数字位号（N、O 等）返回 None。"""
    out = []
    for item in locants:
        text = str(item)
        if not text.isdigit():
            return None
        out.append(str(length + 1 - int(text)))
    return out


def _locant_key(locants):
    return tuple(sorted(int(x) for x in locants if str(x).isdigit()))


def render(mol, parts, name_en: str = "", style: str = DEFAULT_LOCANT_STYLE,
           order: str = DEFAULT_ORDER, dialect: str = "c2017") -> dict:
    """按 AssemblyParts 渲染中文系统名。

    返回 {"zh": str|None, "pending": [...], "notes": [...]}。
    zh 为 None 表示有词缺表，pending 里是缺的词——不做部分翻译。
    """
    pending: list[str] = []
    notes: list[str] = []
    if parts is None:
        return {"zh": None, "pending": ["openclatura 没有交出结构化字段"], "notes": notes}
    if order not in ("alpha", "cip"):
        order = DEFAULT_ORDER
    if style not in ("infix", "prefix"):
        style = DEFAULT_LOCANT_STYLE
    swap = DIALECT.get(dialect) or {}

    def _say(text: str) -> str:
        for old, new in swap.items():
            text = text.replace(old, new)
        return text

    stereo = _stereo_prefix(parts)
    retained = getattr(parts, "retained_name", None)
    rows = _prefix_rows(mol, parts, pending, order)
    front = [str(x) for x in (getattr(parts, "front_modifiers", None) or [])]

    # 酯：酸 + 烷基 + 酯（乙酸甲酯）
    if retained in RETAINED_ESTER and front:
        alkyl = ""
        for token in front:
            word = _zh_token(token, pending)
            if word is None:
                return {"zh": None, "pending": pending, "notes": notes}
            alkyl += word.replace("基", "")
        if pending:
            return {"zh": None, "pending": pending, "notes": notes}
        body = RETAINED_ESTER[retained] + alkyl + "酯"
        return {"zh": _say(stereo + body), "pending": [], "notes": notes}

    unsat_segments = []
    suffix_word, suffix_locants = "", []
    if retained:
        body = RETAINED_ZH.get(retained)
        if body is None:
            pending.append("保留名:" + str(retained))
            return {"zh": None, "pending": pending, "notes": notes}
        # 保留名不一定吸收了主官能团（喹啉-3-甲酰胺 vs 苯甲酸）
        absorbs = getattr(parts, "retained_absorbs_principal_group", False)
        if not absorbs:
            suffix_word, suffix_locants = _suffix(parts, pending)
            if suffix_word:
                body = body + (("-" + _locants(suffix_locants) + "-" + suffix_word)
                               if suffix_locants else suffix_word)
            suffix_word, suffix_locants = "", []
    else:
        stem = _parent_stem(parts, pending, mol)
        if stem is None:
            return {"zh": None, "pending": pending, "notes": notes}
        unsat_segments, _ = _unsaturation(parts, pending)
        suffix_word, suffix_locants = _suffix(parts, pending)

        # 次序规则模式要把编号也翻过来：编号方向由"先引用的取代基位号最小"决定，
        # 换了引用顺序就得换方向。只对无环母体做（环上编号受固定起点约束）。
        if order == "cip":
            length = int(getattr(parts, "parent_length", 0) or 0)
            plain_chain = (length > 1
                           and not getattr(parts, "is_ring", False)
                           and not getattr(parts, "is_bicycle", False)
                           and not getattr(parts, "is_spiro", False)
                           and not getattr(parts, "is_polycycle", False))
            flat = [x for _, locs, _ in rows for x in locs]
            if suffix_locants:
                flat += list(suffix_locants)
            for _, locs in unsat_segments:
                flat += list(locs)
            if plain_chain and flat and all(str(x).isdigit() for x in flat):
                forward = [_locant_key(locs) for _, locs, _ in rows]
                backward = [tuple(sorted(length + 1 - int(x) for x in locs))
                            for _, locs, _ in rows]
                if backward and forward and backward < forward:
                    rows = [(key, _flip_locants(locs, length) or locs, piece)
                            for key, locs, piece in rows]
                    unsat_segments = [(kind, _flip_locants(locs, length) or locs)
                                      for kind, locs in unsat_segments]
                    suffix_locants = _flip_locants(suffix_locants, length) or suffix_locants
                    notes.append("按次序规则重排后编号方向已改为 " +
                                 "/".join(_locants(locs) for _, locs, _ in rows))

        unsat_text = ""
        for kind, locs in unsat_segments:
            piece = _mult(len(locs)) + kind
            unsat_text += ("-" + _locants(locs) + "-" + piece) if locs else piece

        if suffix_word:
            if suffix_locants:
                # 丙烷-2-醇：母体保留"烷"，后缀带位号
                base = stem + (unsat_text or "烷")
                body = (base + "-" + _locants(suffix_locants) + "-" + suffix_word) \
                    if style == "infix" else \
                    (_locants(suffix_locants) + "-" + base + "-" + suffix_word)
            else:
                # 乙醇 / 乙醛 / 丙酸：后缀唯一，母体不带"烷"
                body = stem + unsat_text + suffix_word
        elif unsat_text:
            body = stem + unsat_text
        else:
            body = stem + "烷"

    common = _benzene_common(parts, rows, pending)
    if pending:
        return {"zh": None, "pending": pending, "notes": notes}
    if common:
        return {"zh": _say(stereo + common), "pending": [], "notes": notes}

    pieces = []
    for _, locs, piece in rows:
        text = _locants(locs) if locs else ""
        pieces.append((text + "-" + piece) if text else piece)
    head = "-".join(pieces)
    return {"zh": _say(stereo + head + body), "pending": [], "notes": notes}
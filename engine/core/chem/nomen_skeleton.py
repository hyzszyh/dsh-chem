"""结构分析层：把分子变成一份**与语言无关**的命名骨架。

这一层只做两件事：认出该认的东西（母体、官能团、不饱和键、取代基、立体中心），
然后把它们整理成 `Skeleton`——里面没有"methyl"也没有"甲基"，只有语义键 `methyl`
和位号。英文装配（nomen_en.py）和中文装配（nomen_zh.py）各自拿这份骨架，用各自的
词表和各自的构词规则拼名字，谁也不认识谁。

为什么要有这一层：
  命名 = 感知 + 选择 + 装配 + 回读。前两段是在比较分子，与语言无关；第三段才是
  语言的事，而中英文的第三段规则并不一样（英文按字母序、位号插在母体里；
  中文 2017 也按字母序，但倍乘词、括号、后缀与母体的连接方式、官能团译名都不同）。
  把第三段做成两份实现，改中文不会碰到英文，反之亦然。

数据来源：openclatura 的 AssemblyParts（它是唯一公开"为什么这么命名"的规则实现）。
它给的是英文词条，这里统一翻成语义键：`oic acid` → `oic_acid`，
`benzoic acid` → `benzoic_acid`，`(acetyloxy)` → 一棵节点树。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

# 英文词条 → 语义键。命名里的词条是有限集合，没登记的就是超出覆盖范围。
_KEY_ALIASES = {
    "oic acid": "oic_acid",
    "dioic acid": "dioic_acid",
    "carboxylic acid": "carboxylic_acid",
    "dicarboxylic acid": "dicarboxylic_acid",
    "sulfonic acid": "sulfonic_acid",
    "sulfinic acid": "sulfinic_acid",
    "benzoic acid": "benzoic_acid",
    "oxalic acid": "oxalic_acid",
    "formic acid": "formic_acid",
    "acetic acid": "acetic_acid",
    "propionic acid": "propionic_acid",
    "butyric acid": "butyric_acid",
}

# 母体形态
PARENT_CHAIN = "chain"
PARENT_RING = "ring"
PARENT_SPIRO = "spiro"
PARENT_BICYCLO = "bicyclo"
PARENT_TRICYCLO = "tricyclo"
PARENT_RETAINED = "retained"


def key_of(text) -> str:
    """英文词条 → 语义键。'oic acid' → 'oic_acid'。"""
    raw = str(text or "").strip()
    if not raw:
        return ""
    if raw in _KEY_ALIASES:
        return _KEY_ALIASES[raw]
    return raw.strip("()").replace(" ", "_").lower()


@dataclass
class Node:
    """取代基短语的一个节点。

    `4-(2-methylpropyl)phenyl` 拆成：
        Node(key="phenyl", locants=["4"], inner=Node(key="methylpropyl", locants=["2"]))
    每个语言各自把 key 换成自己的词，把 locants 摆到自己规则要求的位置。
    """

    key: str = ""
    locants: list[str] = field(default_factory=list)
    inner: "Node | None" = None
    inner_locants: list[str] = field(default_factory=list)
    tail: "Node | None" = None
    raw: str = ""

    def walk(self):
        yield self
        if self.inner is not None:
            yield from self.inner.walk()
        if self.tail is not None:
            yield from self.tail.walk()


@dataclass
class Group:
    """一个取代基（可含倍乘）。"""

    node: Node
    locants: list[str] = field(default_factory=list)
    atoms: list[int] = field(default_factory=list)
    is_ring_hetero: bool = False      # a 前缀（氮杂/氧杂/硫杂）
    nested: bool = False              # 原文带括号 → 复杂取代基


@dataclass
class Skeleton:
    smiles: str = ""
    parent_kind: str = PARENT_CHAIN
    parent_length: int = 0
    retained_key: str = ""            # 保留名语义键，如 benzoic_acid
    descriptor: str = ""              # 双环/三环/螺环括号内的数字串
    principal_key: str = ""           # 主官能团语义键，如 carboxylic_acid
    principal_locants: list[str] = field(default_factory=list)
    unsaturations: list[dict] = field(default_factory=list)   # [{"kind":"double","locants":[...]}]
    groups: list[Group] = field(default_factory=list)
    stereo: list[tuple[str, str]] = field(default_factory=list)
    front: list[str] = field(default_factory=list)            # 酯的烷基等母体外片段
    elide_principal_locant: bool = False
    omit_redundant_locants: bool = True
    retained_absorbs_principal: bool = False
    hetero_in_parent: int = 0
    hetero_covered: int = 0
    atoms: dict = field(default_factory=dict)                 # 位号映射，给 why 用

    @property
    def hetero_uncovered(self) -> int:
        return max(0, self.hetero_in_parent - self.hetero_covered)

    def to_dict(self) -> dict:
        return {
            "parent_kind": self.parent_kind,
            "parent_length": self.parent_length,
            "retained_key": self.retained_key or None,
            "descriptor": self.descriptor or None,
            "principal": ({"key": self.principal_key, "locants": list(self.principal_locants)}
                          if self.principal_key else None),
            "unsaturations": [{"kind": u["kind"], "locants": list(u["locants"])}
                              for u in self.unsaturations],
            "substituents": [{"key": g.node.key, "locants": list(g.locants),
                              "atoms": sorted(g.atoms), "hetero_prefix": g.is_ring_hetero}
                             for g in self.groups],
            "stereo": [list(pair) for pair in self.stereo],
            "front": list(self.front),
        }


# ---------------------------------------------------------------- 短语解析
#
# 取代基短语是英文词条拼起来的，但拼法是有语法的。这里只拆结构，不选词：
#   methyl                    → Node(methyl)
#   2-chloroethyl             → Node(chloroethyl, locants=[2])
#   (2-methylpropyl)phenyl    → Node(phenyl, inner=Node(methylpropyl, locants=[2]))
#   4-(2-methylpropyl)phenyl  → 同上，外层位号 4

_LOCANT_HEAD = re.compile(r"^([0-9N][0-9,N]*)-(.+)$")
_LOCANT_PREFIX = re.compile(r"^\(([^)]*[RSEZ][^)]*)\)-(.+)$")


def parse_phrase(text: str) -> Node:
    raw = str(text or "").strip()
    node = Node(raw=raw)
    if not raw:
        return node

    # 立体描述符：(2S)-2-methylbutyl → 位号 + 剩余
    stereo = _LOCANT_PREFIX.match(raw)
    if stereo:
        node.locants = [stereo.group(1)]
        rest = parse_phrase(stereo.group(2))
        node.key = rest.key
        node.inner = rest.inner
        node.tail = rest.tail
        node.inner_locants = rest.inner_locants
        return node

    # 前置位号：2-chloroethyl / 4-(2-methylpropyl)phenyl
    head = _LOCANT_HEAD.match(raw)
    if head:
        node.locants = [head.group(1)]
        rest = parse_phrase(head.group(2))
        node.key = rest.key
        node.inner = rest.inner
        node.tail = rest.tail
        node.inner_locants = rest.inner_locants
        return node

    # 括号包住的子结构：(2-methylpropyl)phenyl
    if raw.startswith("("):
        depth = 0
        for idx, ch in enumerate(raw):
            if ch == "(":
                depth += 1
            elif ch == ")":
                depth -= 1
                if depth == 0:
                    node.inner = parse_phrase(raw[1:idx])
                    node.tail = parse_phrase(raw[idx + 1:]) if raw[idx + 1:] else None
                    node.key = node.tail.key if node.tail is not None else ""
                    return node

    # 带倍乘词的复合名：dimethylamino
    for mult in ("tetrakis", "tris", "bis", "tetra", "penta", "hexa", "tri", "di"):
        if raw.startswith(mult) and len(raw) > len(mult) + 2:
            node.key = raw
            node.tail = parse_phrase(raw[len(mult):])
            return node

    node.key = raw
    return node


# ---------------------------------------------------------------- 骨架构建

def _is_ring_hetero(name: str) -> bool:
    return name in ("aza", "oxa", "thia", "phospha", "bora", "silica")


def build(smiles: str):
    """SMILES → (Skeleton, 引擎英文名, 失败原因)。"""
    import openclatura  # 延迟导入：不碰命名的调用不付这份启动时间
    import openclatura.namer as namer

    try:
        from rdkit import Chem
    except ModuleNotFoundError:
        return None, "", "缺少 rdkit"

    mol = Chem.MolFromSmiles(smiles)
    if mol is None:
        return None, "", "SMILES 解析失败"

    captured = []
    original = namer.assemble_name_raw

    def spy(parts):
        captured.append(parts)
        return original(parts)

    namer.assemble_name_raw = spy
    try:
        name_en = openclatura.name_smiles(smiles)
    except Exception as exc:  # noqa: BLE001
        return None, "", "openclatura 命名失败：" + type(exc).__name__ + ": " + str(exc)[:160]
    finally:
        namer.assemble_name_raw = original

    parts = captured[-1] if captured else None
    if parts is None:
        return None, "", "openclatura 没有交出结构化字段"

    skeleton = Skeleton(smiles=smiles)
    skeleton.parent_length = int(getattr(parts, "parent_length", 0) or 0)
    skeleton.omit_redundant_locants = bool(getattr(parts, "omit_redundant_locants", True))
    skeleton.retained_absorbs_principal = bool(
        getattr(parts, "retained_absorbs_principal_group", False))

    retained = getattr(parts, "retained_name", None)
    if retained:
        skeleton.parent_kind = PARENT_RETAINED
        skeleton.retained_key = key_of(retained)
    elif getattr(parts, "is_spiro", False):
        skeleton.parent_kind = PARENT_SPIRO
        xy = getattr(parts, "spiro_xy", None) or ()
        skeleton.descriptor = ".".join(str(x) for x in xy)
    elif getattr(parts, "is_bicycle", False):
        skeleton.parent_kind = PARENT_BICYCLO
        xyz = getattr(parts, "bicycle_xyz", None) or ()
        skeleton.descriptor = ".".join(str(x) for x in xyz)
    elif getattr(parts, "tricyclo_xyzw", None) and any(parts.tricyclo_xyzw):
        skeleton.parent_kind = PARENT_TRICYCLO
        skeleton.descriptor = ".".join(str(x) for x in parts.tricyclo_xyzw)
    elif getattr(parts, "is_ring", False):
        skeleton.parent_kind = PARENT_RING
    else:
        skeleton.parent_kind = PARENT_CHAIN

    group = getattr(parts, "principal_group", None)
    if group is not None:
        rule = getattr(group, "resolved_rule", None)
        suffix = getattr(rule, "suffix", None) if rule is not None else None
        skeleton.principal_key = key_of(suffix or getattr(group, "key", ""))
        skeleton.principal_locants = [str(x) for x in (getattr(group, "locants", None) or [])]
    skeleton.elide_principal_locant = bool(
        getattr(parts, "elide_principal_group_locants", False))

    for item in list(getattr(parts, "unsaturations", None) or []):
        skeleton.unsaturations.append({
            "kind": str(getattr(item, "bond_key", "")),
            "locants": [str(x) for x in (getattr(item, "locants", None) or [])],
        })

    for item in list(getattr(parts, "substituents", None) or []):
        skeleton.groups.append(_group_of(item, False))
    for item in list(getattr(parts, "a_prefixes", None) or []):
        skeleton.groups.append(_group_of(item, True))

    skeleton.stereo = [(str(loc), str(desc))
                       for loc, desc in (getattr(parts, "stereo_features", None) or [])]
    skeleton.front = [str(x) for x in (getattr(parts, "front_modifiers", None) or [])]

    parent_atoms = set(getattr(parts, "parent_atom_ids", None) or ())
    skeleton.hetero_in_parent = sum(
        1 for idx in parent_atoms if mol.GetAtomWithIdx(idx).GetAtomicNum() not in (6, 1))
    skeleton.hetero_covered = sum(len(g.locants) or 1 for g in skeleton.groups
                                  if g.is_ring_hetero)

    return skeleton, name_en, ""


def _group_of(item, is_hetero: bool) -> Group:
    raw = str(getattr(item, "name", "") or "")
    nested = raw.startswith("(") and raw.endswith(")")
    node = parse_phrase(raw)
    return Group(node=node,
                 locants=[str(x) for x in (getattr(item, "locants", None) or [])],
                 atoms=sorted(getattr(item, "atom_ids", None) or []),
                 is_ring_hetero=is_hetero or _is_ring_hetero(node.key),
                 nested=nested)

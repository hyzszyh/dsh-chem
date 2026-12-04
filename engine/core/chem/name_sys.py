"""结构 -> 中英文系统名（规则生成）。

一套分析，两种渲染：先认出「母体 + 取代基 + 位次」，再分别拼中文和英文。
分成两份逻辑迟早会漂（中文说 2-甲基丙烷、英文说 2-methylbutane），所以合并。

只在**完全确定**时才返回，认不出来就返回 None —— 给一个错的名字比不给更糟。

覆盖（刻意收窄）：无环烷/烯/炔/醇/醛/酮/酸/腈/胺、酯、醚、苯环取代物。
拒绝：杂环、多环、立体化学、带电（硝基除外）、糖、肽、含硫。
"""
from __future__ import annotations

CN_DIGIT = {1: "甲", 2: "乙", 3: "丙", 4: "丁", 5: "戊",
            6: "己", 7: "庚", 8: "辛", 9: "壬", 10: "癸"}
EN_STEM = {1: "meth", 2: "eth", 3: "prop", 4: "but", 5: "pent",
           6: "hex", 7: "hept", 8: "oct", 9: "non", 10: "dec"}
MULT_ZH = {1: "", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六"}
MULT_EN = {1: "", 2: "di", 3: "tri", 4: "tetra", 5: "penta", 6: "hexa"}
HALO = {"F": "fluoro", "Cl": "chloro", "Br": "bromo", "I": "iodo"}
ALKYL_EN = {1: "methyl", 2: "ethyl", 3: "propyl", 4: "butyl"}

SUB = {
    "methyl": ("甲基", "methyl"),
    "ethyl": ("乙基", "ethyl"),
    "propyl": ("丙基", "propyl"),
    "hydroxy": ("羟基", "hydroxy"),
    "amino": ("氨基", "amino"),
    "fluoro": ("氟", "fluoro"),
    "chloro": ("氯", "chloro"),
    "bromo": ("溴", "bromo"),
    "iodo": ("碘", "iodo"),
    "oxo": ("氧代", "oxo"),
    "nitro": ("硝基", "nitro"),
    "methoxy": ("甲氧基", "methoxy"),
    "carboxy": ("羧基", "carboxy"),
    "formyl": ("醛基", "formyl"),
}


def _locs(numbers):
    return ",".join(str(n) for n in numbers)


# ---------------------------------------------------------------- 通用小工具

def _neighbors(mol, idx, symbols=None):
    out = []
    for bond in mol.GetAtomWithIdx(idx).GetBonds():
        other = mol.GetAtomWithIdx(bond.GetOtherAtomIdx(idx))
        if symbols is None or other.GetSymbol() in symbols:
            out.append((other.GetIdx(), bond))
    return out


def _is_nitro_atom(mol, atom):
    if atom.GetSymbol() != "N" or atom.GetFormalCharge() != 1:
        return False
    oxygens = [n for n in atom.GetNeighbors() if n.GetSymbol() == "O"]
    return len(oxygens) == 2 and any(o.GetFormalCharge() == -1 for o in oxygens)


def _sane(mol):
    for atom in mol.GetAtoms():
        if atom.GetSymbol() not in ("C", "N", "O", "F", "Cl", "Br", "I", "H"):
            return False
        if atom.GetNumRadicalElectrons() or atom.GetIsotope():
            return False
        if atom.GetFormalCharge() and not _is_nitro_atom(mol, atom):
            return False
    return True


def alkyl_chain(mol, start, skip=None, limit=4):
    """从 start 出发的直链烷基原子列表；不是直链就 None。"""
    seen = {skip} if skip is not None else set()
    chain, node = [], start
    while node is not None:
        atom = mol.GetAtomWithIdx(node)
        if atom.GetSymbol() != "C" or atom.GetIsAromatic():
            return None
        seen.add(node)
        chain.append(node)
        if len(chain) > limit:
            return None
        nxt = [j for j, _ in _neighbors(mol, node, {"C"}) if j not in seen]
        hetero = [j for j, _ in _neighbors(mol, node)
                  if j not in seen and mol.GetAtomWithIdx(j).GetSymbol() != "C"]
        if hetero or len(nxt) > 1:
            return None
        node = nxt[0] if nxt else None
    return chain


def _longest_carbon_path(mol):
    carbons = [a.GetIdx() for a in mol.GetAtoms() if a.GetSymbol() == "C"]
    if not carbons:
        return []
    adjacency = {i: [j for j, _ in _neighbors(mol, i, {"C"})] for i in carbons}
    best = []

    def walk(node, path, seen):
        nonlocal best
        if len(path) > len(best):
            best = list(path)
        for nxt in adjacency.get(node, []):
            if nxt in seen:
                continue
            seen.add(nxt)
            path.append(nxt)
            walk(nxt, path, seen)
            path.pop()
            seen.discard(nxt)

    for start in carbons:
        walk(start, [start], {start})
    return best


def _carbonyl_kind(mol, idx):
    from rdkit import Chem

    atom = mol.GetAtomWithIdx(idx)
    double_o = [b for b in atom.GetBonds()
                if b.GetBondType() == Chem.BondType.DOUBLE
                and b.GetOtherAtom(atom).GetSymbol() == "O"]
    single_o = [b for b in atom.GetBonds()
                if b.GetBondType() == Chem.BondType.SINGLE
                and b.GetOtherAtom(atom).GetSymbol() == "O"
                and b.GetOtherAtom(atom).GetDegree() == 1]
    if not double_o:
        return None
    if single_o:
        return "acid"
    if atom.GetTotalNumHs() >= 1:
        return "aldehyde"
    return None


# ---------------------------------------------------------------- 分析：出计划

def plan(mol):
    """返回命名的中间结构；认不出来返回 None。"""
    from rdkit import Chem

    if mol is None:
        return None
    try:
        work = Chem.RemoveHs(mol)
    except Exception:  # noqa: BLE001
        return None
    if work.GetNumAtoms() == 0 or len(Chem.GetMolFrags(work)) != 1:
        return None
    if not _sane(work):
        return None
    try:
        for step in (_plan_benzene, _plan_ester, _plan_amine, _plan_ether, _plan_chain):
            got = step(work)
            if got:
                return got
    except Exception:  # noqa: BLE001 - 规则认不出的结构就当没有名字
        return None
    return None


def _plan_benzene(mol):
    rings = mol.GetRingInfo().AtomRings()
    six = [r for r in rings
           if len(r) == 6
           and all(mol.GetAtomWithIdx(i).GetSymbol() == "C" for i in r)
           and all(mol.GetAtomWithIdx(i).GetIsAromatic() for i in r)]
    if len(rings) != 1 or len(six) != 1:
        return None
    if len([a for a in mol.GetAtoms() if a.GetIsAromatic()]) != 6:
        return None
    ring = set(six[0])
    cycle = _ring_cycle(mol, ring)
    if len(cycle) != 6:
        return None

    subs = []
    for idx in ring:
        for j, _ in _neighbors(mol, idx):
            if j in ring:
                continue
            atom = mol.GetAtomWithIdx(j)
            symbol = atom.GetSymbol()
            key = None
            if symbol in HALO:
                key = HALO[symbol]
            elif symbol == "C":
                chain = alkyl_chain(mol, j, skip=idx)
                if chain:
                    key = ALKYL_EN.get(len(chain))
                else:
                    kind = _carbonyl_kind(mol, j)
                    key = {"acid": "carboxy", "aldehyde": "formyl"}.get(kind)
            elif symbol == "O":
                if atom.GetDegree() == 1:
                    key = "hydroxy"
                else:
                    rest = [n for n in atom.GetNeighbors() if n.GetIdx() != idx]
                    if len(rest) == 1 and rest[0].GetSymbol() == "C" and rest[0].GetDegree() == 1:
                        key = "methoxy"
            elif symbol == "N":
                if atom.GetDegree() == 1:
                    key = "amino"
                elif _is_nitro_atom(mol, atom) and atom.GetDegree() == 3:
                    key = "nitro"
            if key is None:
                return None
            subs.append((idx, key))

    if not subs:
        return {"kind": "benzene", "subs": []}
    if len(subs) == 1:
        return {"kind": "benzene", "subs": [(1, subs[0][1])], "single": True}

    best = None
    for start in range(6):
        mapping = {cycle[(start + k) % 6]: k + 1 for k in range(6)}
        got = sorted(mapping[item[0]] for item in subs)
        if best is None or got < best[1]:
            best = (start, got)
    mapping = {cycle[(best[0] + k) % 6]: k + 1 for k in range(6)}
    return {"kind": "benzene",
            "subs": sorted((mapping[item[0]], item[1]) for item in subs)}


def _ring_cycle(mol, ring):
    ring = list(ring)
    inside = set(ring)
    adjacency = {i: [j for j, _ in _neighbors(mol, i) if j in inside] for i in ring}
    cycle = [ring[0]]
    prev = None
    while len(cycle) < len(ring):
        cur = cycle[-1]
        options = [j for j in adjacency[cur] if j != prev]
        if not options:
            break
        prev, cur = cur, options[0]
        cycle.append(cur)
    return cycle


def _plan_ester(mol):
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
    total = len([a for a in mol.GetAtoms() if a.GetSymbol() == "C"])
    for atom in mol.GetAtoms():
        if atom.GetSymbol() != "C":
            continue
        doubles = [b for b in atom.GetBonds()
                   if b.GetBondType() == Chem.BondType.DOUBLE
                   and b.GetOtherAtom(atom).GetSymbol() == "O"]
        bridges = [b for b in atom.GetBonds()
                   if b.GetBondType() == Chem.BondType.SINGLE
                   and b.GetOtherAtom(atom).GetSymbol() == "O"
                   and b.GetOtherAtom(atom).GetDegree() == 2]
        if not doubles or not bridges:
            continue
        oxygen = bridges[0].GetOtherAtom(atom)
        others = [n for n in oxygen.GetNeighbors() if n.GetIdx() != atom.GetIdx()]
        if len(others) != 1:
            continue
        alpha = [n.GetIdx() for n in atom.GetNeighbors() if n.GetSymbol() == "C"]
        if len(alpha) > 1:
            continue
        if alpha:
            chain = alkyl_chain(mol, alpha[0], skip=atom.GetIdx())
            if chain is None:
                continue
            acid = len(chain) + 1
        else:
            acid = 1
        alcohol = alkyl_chain(mol, others[0].GetIdx(), skip=oxygen.GetIdx())
        if not alcohol:
            continue
        if total != acid + len(alcohol):
            continue
        return {"kind": "ester", "acid": acid, "alcohol": len(alcohol)}
    return None


def _plan_amine(mol):
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
    total = len([a for a in mol.GetAtoms() if a.GetSymbol() == "C"])
    for atom in mol.GetAtoms():
        if atom.GetSymbol() != "N" or atom.GetDegree() < 2 or atom.GetDegree() > 3:
            continue
        if atom.GetTotalNumHs() != 3 - atom.GetDegree():
            continue
        if any(b.GetBondType() != Chem.BondType.SINGLE for b in atom.GetBonds()):
            continue
        sides = [alkyl_chain(mol, n.GetIdx(), skip=atom.GetIdx()) for n in atom.GetNeighbors()]
        if any(s is None for s in sides):
            continue
        if total != sum(len(s) for s in sides):
            continue
        return {"kind": "amine", "groups": [len(s) for s in sides]}
    return None


def _plan_ether(mol):
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
    total = len([a for a in mol.GetAtoms() if a.GetSymbol() == "C"])
    for atom in mol.GetAtoms():
        if atom.GetSymbol() != "O" or atom.GetDegree() != 2:
            continue
        if any(b.GetBondType() != Chem.BondType.SINGLE for b in atom.GetBonds()):
            continue
        sides = [alkyl_chain(mol, n.GetIdx(), skip=atom.GetIdx()) for n in atom.GetNeighbors()]
        if any(s is None for s in sides):
            continue
        if total != sum(len(s) for s in sides):
            continue
        return {"kind": "ether", "groups": [len(s) for s in sides]}
    return None


def _plan_chain(mol):
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
    carbons = [a.GetIdx() for a in mol.GetAtoms() if a.GetSymbol() == "C"]
    if not carbons or len(carbons) > 12:
        return None

    acids, aldehydes, ketones, alcohols, amines, nitriles = [], [], [], [], [], []
    for idx in carbons:
        atom = mol.GetAtomWithIdx(idx)
        if any(b.GetBondType() == Chem.BondType.TRIPLE
               and b.GetOtherAtom(atom).GetSymbol() == "N" for b in atom.GetBonds()):
            nitriles.append(idx)
            continue
        kind = _carbonyl_kind(mol, idx)
        if kind == "acid":
            acids.append(idx)
            continue
        if kind == "aldehyde":
            aldehydes.append(idx)
            continue
        if kind is None and any(b.GetBondType() == Chem.BondType.DOUBLE
                                and b.GetOtherAtom(atom).GetSymbol() == "O"
                                for b in atom.GetBonds()):
            ketones.append(idx)
        for j, bond in _neighbors(mol, idx):
            other = mol.GetAtomWithIdx(j)
            if bond.GetBondType() != Chem.BondType.SINGLE or other.GetDegree() != 1:
                continue
            if other.GetSymbol() == "O":
                alcohols.append(idx)
            elif other.GetSymbol() == "N":
                amines.append(idx)

    if acids:
        suffix = "oic"
    elif aldehydes:
        suffix = "al"
    elif nitriles:
        suffix = "nitrile"
    elif ketones:
        suffix = "one"
    elif alcohols:
        suffix = "ol"
    elif amines:
        suffix = "amine"
    else:
        suffix = "ane"

    path = _longest_carbon_path(mol)
    if not path:
        return None
    in_path = set(path)
    for idx in carbons:
        if idx in in_path:
            continue
        anchors = [j for j, _ in _neighbors(mol, idx, {"C"}) if j in in_path]
        if len(anchors) != 1:
            return None

    if len(acids) > 1:
        if len(acids) != 2 or any(a not in in_path for a in acids) or len(carbons) != len(path):
            return None
        if sorted(acids) != sorted([path[0], path[-1]]):
            return None
        return {"kind": "chain", "stem": len(path), "suffix": "dioic", "subs": []}

    head = None
    pool = {"oic": acids, "al": aldehydes, "nitrile": nitriles}.get(suffix) or []
    if len(pool) == 1:
        head = pool[0]
    if head is not None:
        if head not in in_path:
            return None
        if path[-1] == head:
            path = list(reversed(path))
        elif path[0] != head:
            return None

    def multiple_marks(seq):
        double_at, triple_at = [], []
        for i in range(len(seq) - 1):
            bond = mol.GetBondBetweenAtoms(seq[i], seq[i + 1])
            if bond is None:
                continue
            if bond.GetBondType() == Chem.BondType.DOUBLE:
                double_at.append(i + 1)
            elif bond.GetBondType() == Chem.BondType.TRIPLE:
                triple_at.append(i + 1)
        return double_at, triple_at

    def suffix_locant(seq):
        target = None
        if suffix == "one" and ketones:
            target = ketones[0]
        elif suffix == "ol" and alcohols:
            target = alcohols[0]
        elif suffix == "amine" and amines:
            target = amines[0]
        if target is None:
            return []
        return [seq.index(target) + 1] if target in seq else [99]

    def hetero_locants(seq):
        locs = []
        for pos, idx in enumerate(seq):
            atom = mol.GetAtomWithIdx(idx)
            for j, bond in _neighbors(mol, idx):
                other = mol.GetAtomWithIdx(j)
                if other.GetSymbol() == "C":
                    continue
                if head is not None and idx == head:
                    continue
                if suffix == "one" and idx in ketones and bond.GetBondType() == Chem.BondType.DOUBLE:
                    continue
                if suffix == "ol" and idx in alcohols and other.GetSymbol() == "O":
                    continue
                if suffix == "amine" and idx in amines and other.GetSymbol() == "N":
                    continue
                locs.append(pos + 1)
        return locs

    def score(seq):
        double_at, triple_at = multiple_marks(seq)
        locs = sorted(double_at + triple_at) + suffix_locant(seq) + hetero_locants(seq)
        for idx in carbons:
            if idx in in_path:
                continue
            locs.append(seq.index(idx) + 1 if idx in seq else 99)
        return sorted(locs)

    forward, backward = list(path), list(reversed(path))
    seq = forward if head is not None or score(forward) <= score(backward) else backward

    if suffix == "ane":
        double_at, triple_at = multiple_marks(seq)
        if triple_at:
            suffix = "yne"
        elif double_at:
            suffix = "ene"
    double_at, triple_at = multiple_marks(seq)
    if double_at and triple_at:
        return None

    if suffix == "ene" and not double_at:
        return None
    if suffix == "yne" and not triple_at:
        return None

    result = {"kind": "chain", "stem": len(seq), "suffix": suffix, "subs": []}
    if suffix in ("ene", "yne"):
        result["multi"] = double_at if suffix == "ene" else triple_at
    elif suffix in ("ol", "one", "amine"):
        loc = suffix_locant(seq)[0]
        if loc == 99:
            return None
        result["suffix_loc"] = loc

    pairs = []
    for idx in carbons:
        if idx in in_path:
            continue
        anchor = [j for j, _ in _neighbors(mol, idx, {"C"}) if j in in_path][0]
        loc = seq.index(anchor) + 1
        size = 1 + len([1 for j, _ in _neighbors(mol, idx, {"C"}) if j not in in_path])
        key = ALKYL_EN.get(size)
        if not key:
            return None
        pairs.append((loc, key))

    for pos, idx in enumerate(seq):
        loc = pos + 1
        atom = mol.GetAtomWithIdx(idx)
        for j, bond in _neighbors(mol, idx):
            other = mol.GetAtomWithIdx(j)
            symbol = other.GetSymbol()
            if symbol == "C":
                continue
            if symbol in HALO:
                pairs.append((loc, HALO[symbol]))
            elif symbol == "O":
                if bond.GetBondType() == Chem.BondType.DOUBLE:
                    if suffix not in ("oic", "al", "one"):
                        pairs.append((loc, "oxo"))
                elif other.GetDegree() == 1:
                    if head is not None and idx == head:
                        continue
                    if suffix == "ol" and loc == suffix_locant(seq)[0]:
                        continue
                    pairs.append((loc, "hydroxy"))
            elif symbol == "N":
                if other.GetDegree() == 1 and bond.GetBondType() == Chem.BondType.SINGLE:
                    if suffix == "amine" and loc == suffix_locant(seq)[0]:
                        continue
                    if head is not None and idx == head:
                        continue
                    pairs.append((loc, "amino"))

    result["subs"] = pairs
    return result


# ---------------------------------------------------------------- 渲染：中文

def to_zh(info):
    if not info:
        return None
    kind = info["kind"]
    if kind == "benzene":
        return _benzene_zh(info)
    if kind == "ester":
        return CN_DIGIT.get(info["acid"], "") + "酸" + CN_DIGIT.get(info["alcohol"], "") + "酯"
    if kind == "amine":
        names = [CN_DIGIT.get(n, "") for n in info["groups"]]
        if len(set(names)) == 1:
            return MULT_ZH.get(len(names), str(len(names))) + names[0] + "胺"
        return "".join(names) + "胺"
    if kind == "ether":
        names = [CN_DIGIT.get(n, "") for n in info["groups"]]
        if names[0] == names[1]:
            return "二" + names[0] + "醚"
        return names[0] + names[1] + "醚"

    stem = CN_DIGIT.get(info["stem"])
    if not stem:
        return None
    suffix = {"ane": "烷", "ene": "烯", "yne": "炔", "ol": "醇", "al": "醛",
              "one": "酮", "oic": "酸", "dioic": "二酸", "nitrile": "腈",
              "amine": "胺"}[info["suffix"]]
    if info["suffix"] == "dioic":
        parent = stem + "二酸"
    elif info["suffix"] in ("ene", "yne"):
        locs = info.get("multi") or []
        # 乙/丙 只有一种位置，位次是废话：乙烯、丙烯，不是 1-乙烯
        if len(locs) == 1 and info["stem"] <= 3:
            parent = stem + suffix
        elif len(locs) == 1:
            parent = _locs(locs) + "-" + stem + suffix
        else:
            parent = _locs(locs) + "-" + stem + MULT_ZH.get(len(locs), str(len(locs))) + suffix
    elif info["suffix"] in ("ol", "one", "amine"):
        loc = info.get("suffix_loc") or 1
        parent = stem + suffix if loc == 1 else _locs([loc]) + "-" + stem + suffix
    else:
        parent = stem + suffix

    pairs = [(loc, SUB[key][0]) for loc, key in info["subs"]]
    if info["stem"] == 1 and pairs:
        # 一个碳的母体不需要位次：二氯甲烷，不是 1,1-二氯甲烷
        order, buckets = [], {}
        for _, text in pairs:
            if text not in buckets:
                buckets[text] = 0
                order.append(text)
            buckets[text] += 1
        return "".join(MULT_ZH.get(buckets[t], str(buckets[t])) + t for t in order) + parent
    return "".join(_group_zh(pairs)) + parent


def _group_zh(pairs):
    order, buckets = [], {}
    for loc, text in pairs:
        if text not in buckets:
            buckets[text] = []
            order.append(text)
        buckets[text].append(loc)
    return [_locs(sorted(buckets[t])) + "-" + MULT_ZH.get(len(buckets[t]), str(len(buckets[t]))) + t
            for t in order]


def _benzene_zh(info):
    subs = info["subs"]
    if not subs:
        return "苯"
    if info.get("single"):
        key = subs[0][1]
        special = {"hydroxy": "苯酚", "amino": "苯胺", "carboxy": "苯甲酸", "formyl": "苯甲醛"}
        if key in special:
            return special[key]
        text = SUB[key][0]
        return text + "苯" if text.endswith("基") else text + "苯"
    pairs = [(loc, SUB[key][0]) for loc, key in subs]
    return "".join(_group_zh(pairs)) + "苯"


# ---------------------------------------------------------------- 渲染：英文

def to_en(info):
    if not info:
        return None
    kind = info["kind"]
    if kind == "benzene":
        return _benzene_en(info)
    if kind == "ester":
        acid = EN_STEM.get(info["acid"], "")
        alcohol = EN_STEM.get(info["alcohol"], "")
        if not acid or not alcohol:
            return None
        return alcohol + "yl " + acid + "anoate"
    if kind == "amine":
        names = [EN_STEM.get(n, "") + "yl" for n in info["groups"]]
        if len(set(names)) == 1:
            return MULT_EN.get(len(names), "") + names[0] + "amine"
        return "".join(sorted(names)) + "amine"
    if kind == "ether":
        names = [EN_STEM.get(n, "") + "yl" for n in info["groups"]]
        if names[0] == names[1]:
            return "di" + names[0] + " ether"
        return " ".join(sorted(names)) + " ether"

    stem = EN_STEM.get(info["stem"])
    if not stem:
        return None
    suffix = info["suffix"]
    if suffix == "dioic":
        parent = stem + "anedioic acid"
    elif suffix == "oic":
        parent = stem + "anoic acid"
    elif suffix == "al":
        parent = stem + "anal"
    elif suffix == "nitrile":
        parent = stem + "anenitrile"
    elif suffix == "ol":
        loc = info.get("suffix_loc") or 1
        parent = stem + "anol" if loc == 1 else loc_prefix(loc) + stem + "anol"
    elif suffix == "one":
        loc = info.get("suffix_loc") or 1
        parent = stem + "anone" if loc == 1 else loc_prefix(loc) + stem + "anone"
    elif suffix == "amine":
        loc = info.get("suffix_loc") or 1
        parent = stem + "anamine" if loc == 1 else loc_prefix(loc) + stem + "anamine"
    elif suffix == "ene":
        locs = info.get("multi") or []
        if not locs:
            return None
        parent = _en_parent(stem, locs, "ene", info["stem"])
    elif suffix == "yne":
        locs = info.get("multi") or []
        if not locs:
            return None
        parent = _en_parent(stem, locs, "yne", info["stem"])
    else:
        parent = stem + "ane"

    if not info["subs"]:
        return parent
    if info["stem"] == 1:
        order, buckets = [], {}
        for _, key in info["subs"]:
            if key not in buckets:
                buckets[key] = 0
                order.append(key)
            buckets[key] += 1
        head = "".join(MULT_EN.get(buckets[k], "") + SUB[k][1] for k in order)
        return head + parent
    return "".join(_group_en(info["subs"])) + parent


def loc_prefix(loc):
    return _locs([loc]) + "-"


def _en_parent(stem, locs, tail, size):
    if len(locs) == 1:
        if size <= 3:
            return stem + tail
        return _locs(locs) + "-" + stem + tail
    return _locs(locs) + "-" + stem + "a" + MULT_EN.get(len(locs), "") + tail


def _group_en(pairs):
    # 英文取代基按字母序，二/三/四不参与排序
    buckets = {}
    for loc, key in pairs:
        buckets.setdefault(key, []).append(loc)
    out = []
    for key in sorted(buckets, key=lambda k: SUB[k][1]):
        locs = sorted(buckets[key])
        out.append(_locs(locs) + "-" + MULT_EN.get(len(locs), "") + SUB[key][1])
    return out


def _benzene_en(info):
    subs = info["subs"]
    if not subs:
        return "benzene"
    if info.get("single"):
        key = subs[0][1]
        special = {"hydroxy": "phenol", "amino": "aniline",
                   "carboxy": "benzoic acid", "formyl": "benzaldehyde"}
        if key in special:
            return special[key]
        return SUB[key][1] + "benzene"
    return "".join(_group_en(subs)) + "benzene"


# ---------------------------------------------------------------- 对外

def chinese_name(mol):
    return to_zh(plan(mol))


def english_name(mol):
    return to_en(plan(mol))


def both(mol):
    info = plan(mol)
    return to_zh(info), to_en(info)

"""结构 -> 中文名（规则生成）。

字典只能覆盖写死的那些分子：丙烷、乙烯、乙炔、乙醚、三乙胺、四氯化碳这些
教科书级的东西都查不到，用户画完就只看到一句「没有这个名字」。这里补一条
按规则拼名字的路，只在**完全确定**时才返回，认不出来就返回 None——
给一个错的中文名比不给更糟。

覆盖范围（刻意收窄，宁可漏不可错）：
  * 无环单官能团：烷 / 烯 / 炔 / 醇 / 醛 / 酮 / 酸 / 腈 / 胺
  * 酯：乙酸乙酯、苯甲酸甲酯
  * 醚：二甲醚 / 甲乙醚
  * 苯环取代物：苯酚、苯胺、甲苯、氯苯、1,3-二甲苯 …
超出范围的（杂环、多环、立体化学、带电、糖、肽、含硫）一律返回 None。
"""
from __future__ import annotations

CN_DIGIT = {1: "甲", 2: "乙", 3: "丙", 4: "丁", 5: "戊",
            6: "己", 7: "庚", 8: "辛", 9: "壬", 10: "癸"}
MULT = {1: "", 2: "二", 3: "三", 4: "四", 5: "五", 6: "六"}
HALO = {"F": "氟", "Cl": "氯", "Br": "溴", "I": "碘"}
ALKYL = {1: "甲基", 2: "乙基", 3: "丙基", 4: "丁基"}


def _stem(n):
    return CN_DIGIT.get(n)


def _locs(numbers):
    return ",".join(str(n) for n in numbers)


def _group(pairs):
    """[(locant, text)] -> ['2-甲基', '3,4-二氯']，按首次出现顺序、同名合并。"""
    order, buckets = [], {}
    for locant, text in pairs:
        if text not in buckets:
            buckets[text] = []
            order.append(text)
        buckets[text].append(locant)
    parts = []
    for text in order:
        locants = sorted(buckets[text])
        parts.append(_locs(locants) + "-" + MULT.get(len(locants), str(len(locants))) + text)
    return parts


def _neighbors(mol, idx, symbols=None):
    out = []
    for bond in mol.GetAtomWithIdx(idx).GetBonds():
        other = mol.GetAtomWithIdx(bond.GetOtherAtomIdx(idx))
        if symbols is None or other.GetSymbol() in symbols:
            out.append((other.GetIdx(), bond))
    return out


def _sane(mol):
    """只处理这几种元素；允许硝基那种形式电荷，其余带电/自由基/同位素一律不碰。"""
    for atom in mol.GetAtoms():
        if atom.GetSymbol() not in ("C", "N", "O", "F", "Cl", "Br", "I", "H"):
            return False
        if atom.GetNumRadicalElectrons() or atom.GetIsotope():
            return False
        if atom.GetFormalCharge():
            if not _is_nitro_atom(mol, atom):
                return False
    return True


def _is_nitro_atom(mol, atom):
    """N+ 上挂两个 O、其中一个带负电，就是硝基。"""
    if atom.GetSymbol() != "N" or atom.GetFormalCharge() != 1:
        return False
    oxygens = [n for n in atom.GetNeighbors() if n.GetSymbol() == "O"]
    if len(oxygens) != 2:
        return False
    return any(o.GetFormalCharge() == -1 for o in oxygens)


def _is_nitro(mol, atom):
    return atom.GetSymbol() == "N" and _is_nitro_atom(mol, atom) and atom.GetDegree() == 3


# ---------------------------------------------------------------- 烷基小工具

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


def alkyl_stem(mol, start, skip=None, limit=4):
    """从 start 出发的直链烷基，返回「甲/乙/丙/丁」；不是直链就 None。"""
    chain = alkyl_chain(mol, start, skip, limit)
    return _stem(len(chain)) if chain else None


def _longest_carbon_path(mol):
    """碳骨架上的最长简单路径。返回原子下标列表（小分子直接 DFS）。"""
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


# ---------------------------------------------------------------- 酯 / 醚

def _ester_name(mol):
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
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
        # 酸那一侧从 α 碳开始数（羰基碳本身带 =O，alkyl_chain 认不了它）；
        # 甲酸酯没有 α 碳，直接算 1 个碳。
        alpha = [n.GetIdx() for n in atom.GetNeighbors() if n.GetSymbol() == "C"]
        if len(alpha) > 1:
            continue
        if alpha:
            acid_chain = alkyl_chain(mol, alpha[0], skip=atom.GetIdx())
            if acid_chain is None:
                continue
            acid_len = len(acid_chain) + 1
        else:
            acid_len = 1
        alcohol = alkyl_chain(mol, others[0].GetIdx(), skip=oxygen.GetIdx())
        if not alcohol:
            continue
        # 只认「R-COO-R'」这种干净结构：碳数必须刚好对上
        total = len([a for a in mol.GetAtoms() if a.GetSymbol() == "C"])
        if total != acid_len + len(alcohol):
            continue
        return _stem(acid_len) + "酸" + _stem(len(alcohol)) + "酯"
    return None


def _amine_name(mol):
    """二/三烷基胺：N 上挂两个或三个直链烷基，其余全是氢。"""
    from rdkit import Chem

    if any(a.IsInRing() for a in mol.GetAtoms()):
        return None
    total = len([a for a in mol.GetAtoms() if a.GetSymbol() == "C"])
    for atom in mol.GetAtoms():
        if atom.GetSymbol() != "N" or atom.GetDegree() < 2 or atom.GetDegree() > 3:
            continue
        # 二级胺还剩 1 个 H，三级胺没有 H；多一个都说明 N 上还挂了别的东西
        if atom.GetTotalNumHs() != 3 - atom.GetDegree():
            continue
        if any(b.GetBondType() != Chem.BondType.SINGLE for b in atom.GetBonds()):
            continue
        sides = [alkyl_chain(mol, n.GetIdx(), skip=atom.GetIdx()) for n in atom.GetNeighbors()]
        if any(s is None for s in sides):
            continue
        if total != sum(len(s) for s in sides):
            continue
        names = [_stem(len(s)) for s in sides]
        if len(set(names)) == 1:
            return MULT.get(len(names), str(len(names))) + names[0] + "胺"
        return "".join(names) + "胺"
    return None


def _ether_name(mol):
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
        names = [_stem(len(s)) for s in sides]
        if names[0] == names[1]:
            return "二" + names[0] + "醚"
        return names[0] + names[1] + "醚"
    return None


# ---------------------------------------------------------------- 苯环

def _ring_cycle(mol, ring):
    ring = list(ring)
    inside = set(ring)
    adjacency = {}
    for i in ring:
        adjacency[i] = [j for j, _ in _neighbors(mol, i) if j in inside]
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


def _benzene_name(mol):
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
            text = None
            if symbol in HALO:
                text = HALO[symbol]
            elif symbol == "C":
                stem = alkyl_stem(mol, j, skip=idx)
                if stem:
                    text = stem + "基"
                else:
                    carbon = _carbonyl_kind(mol, j)
                    if carbon == "acid":
                        text = "羧基"
                    elif carbon == "aldehyde":
                        text = "醛基"
            elif symbol == "O":
                if atom.GetDegree() == 1:
                    text = "羟基"
                else:
                    rest = [n for n in atom.GetNeighbors() if n.GetIdx() != idx]
                    if len(rest) == 1 and rest[0].GetSymbol() == "C" and rest[0].GetDegree() == 1:
                        text = "甲氧基"
            elif symbol == "N":
                if atom.GetDegree() == 1:
                    text = "氨基"
                elif _is_nitro(mol, atom):
                    text = "硝基"
            if text is None:
                return None
            subs.append((idx, text, j))

    if not subs:
        return "苯"
    if len(subs) == 1:
        text = subs[0][1]
        special = {"羟基": "苯酚", "氨基": "苯胺", "羧基": "苯甲酸", "醛基": "苯甲醛"}
        if text in special:
            return special[text]
        if text.endswith("基"):
            return text[:-1] + "苯"
        return text + "苯"

    # 编号：六个起点都试，取最小位次组
    best = None
    for start in range(6):
        mapping = {cycle[(start + k) % 6]: k + 1 for k in range(6)}
        got = sorted(mapping[item[0]] for item in subs)
        if best is None or got < best[1]:
            best = (start, got)
    mapping = {cycle[(best[0] + k) % 6]: k + 1 for k in range(6)}
    pairs = sorted((mapping[item[0]], item[1]) for item in subs)
    # 全是甲基时用「1,2-二甲苯」这个课本写法，其余走通用形式。
    if all(text == "甲基" for _, text in pairs):
        return _locs([p[0] for p in pairs]) + "-" + MULT.get(len(pairs), str(len(pairs))) + "甲苯"
    return "".join(_group(pairs)) + "苯"


def _carbonyl_kind(mol, idx):
    """判断一个碳是羧基碳还是醛基碳（都不带别的重原子）。"""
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


# ---------------------------------------------------------------- 无环主链

def _acyclic_name(mol):
    from rdkit import Chem

    atoms = mol.GetAtoms()
    if any(a.IsInRing() for a in atoms):
        return None
    carbons = [a.GetIdx() for a in atoms if a.GetSymbol() == "C"]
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
        suffix = "酸"
    elif aldehydes:
        suffix = "醛"
    elif nitriles:
        suffix = "腈"
    elif ketones:
        suffix = "酮"
    elif alcohols:
        suffix = "醇"
    elif amines:
        suffix = "胺"
    else:
        suffix = "烷"

    path = _longest_carbon_path(mol)
    if not path:
        return None
    in_path = set(path)
    for idx in carbons:
        if idx in in_path:
            continue
        anchors = [j for j, _ in _neighbors(mol, idx, {"C"}) if j in in_path]
        if len(anchors) != 1:
            # 0 个：碳骨架是断的（醚、二胺那种）；>1 个：支链上再分支。都不认。
            return None

    # 多元羧酸：只做「两个羧基直接连在主链两端、没有别的取代基」这一种
    if len(acids) > 1:
        if len(acids) != 2 or any(a not in in_path for a in acids) or len(carbons) != len(path):
            return None
        if sorted(acids) != sorted([path[0], path[-1]]):
            return None
        for idx in carbons:
            for j, bond in _neighbors(mol, idx):
                other = mol.GetAtomWithIdx(j)
                if other.GetSymbol() in ("C", "O") and other.GetDegree() > 1 \
                        and other.GetSymbol() != "O":
                    continue
        stem = _stem(len(path))
        return stem + "二酸" if stem else None

    head = None
    if suffix in ("酸", "醛", "腈") and len({"酸": acids, "醛": aldehydes, "腈": nitriles}[suffix]) == 1:
        head = {"酸": acids, "醛": aldehydes, "腈": nitriles}[suffix][0]
    if head is not None:
        if head not in in_path:
            return None
        if path[-1] == head:
            path = list(reversed(path))
        elif path[0] != head:
            return None

    def hetero_locants(seq):
        """取代基（含卤素/羟基/氨基/氧代）的位次，用于选编号方向。"""
        locs = []
        for pos, idx in enumerate(seq):
            atom = mol.GetAtomWithIdx(idx)
            for j, bond in _neighbors(mol, idx):
                other = mol.GetAtomWithIdx(j)
                if other.GetSymbol() == "C":
                    continue
                if suffix == "酸" and idx == head:
                    continue
                if suffix == "醛" and idx == head:
                    continue
                if suffix == "腈" and idx == head:
                    continue
                if suffix == "酮" and idx in ketones and bond.GetBondType() == Chem.BondType.DOUBLE:
                    continue
                if suffix == "醇" and idx in alcohols and other.GetSymbol() == "O":
                    continue
                if suffix == "胺" and idx in amines and other.GetSymbol() == "N":
                    continue
                locs.append(pos + 1)
        return locs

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
        if suffix == "酮" and ketones:
            target = ketones[0]
        elif suffix == "醇" and alcohols:
            target = alcohols[0]
        elif suffix == "胺" and amines:
            target = amines[0]
        if target is None:
            return []
        return [seq.index(target) + 1] if target in seq else [99]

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

    if suffix == "烷":
        double_at, triple_at = multiple_marks(seq)
        if triple_at:
            suffix = "炔"
        elif double_at:
            suffix = "烯"
    double_at, triple_at = multiple_marks(seq)
    if double_at and triple_at:
        return None          # 烯炔混合先不做

    stem = _stem(len(seq))
    if not stem:
        return None
    single = (len(seq) == 1)

    if suffix in ("烯", "炔"):
        locs = double_at if suffix == "烯" else triple_at
        if not locs:
            return None
        parent = stem + suffix if len(locs) == 1 else \
            _locs(locs) + "-" + stem + MULT.get(len(locs), str(len(locs))) + suffix
    elif suffix in ("醇", "胺", "酮"):
        loc = suffix_locant(seq)[0]
        if loc == 99:
            return None
        parent = stem + suffix if loc == 1 else _locs([loc]) + "-" + stem + suffix
    else:
        parent = stem + suffix

    pairs = []
    for idx in carbons:
        if idx in in_path:
            continue
        # 支链碳本身不在主链上，位次取它挂靠的那个主链原子
        anchor = [j for j, _ in _neighbors(mol, idx, {"C"}) if j in in_path][0]
        loc = seq.index(anchor) + 1
        size = 1 + len([1 for j, _ in _neighbors(mol, idx, {"C"}) if j not in in_path])
        name = ALKYL.get(size)
        if not name:
            return None
        pairs.append((loc, name))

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
                    if suffix not in ("酸", "醛", "酮"):
                        pairs.append((loc, "氧代"))
                elif other.GetDegree() == 1:
                    if suffix == "酸" and idx == head:
                        continue
                    if suffix == "醇" and loc == suffix_locant(seq)[0]:
                        continue
                    pairs.append((loc, "羟基"))
            elif symbol == "N":
                if other.GetDegree() == 1 and bond.GetBondType() == Chem.BondType.SINGLE:
                    if suffix == "胺" and loc == suffix_locant(seq)[0]:
                        continue
                    if suffix == "腈" and idx == head:
                        continue
                    pairs.append((loc, "氨基"))

    if single:
        # 一个碳的母体不需要位次：二氯甲烷，不是 1,1-二氯甲烷
        parts = []
        order, buckets = [], {}
        for _, text in pairs:
            if text not in buckets:
                buckets[text] = 0
                order.append(text)
            buckets[text] += 1
        for text in order:
            parts.append(MULT.get(buckets[text], str(buckets[text])) + text)
        return "".join(parts) + parent

    return "".join(_group(pairs)) + parent


def chinese_name(mol):
    """尽量给一个中文系统名；认不出来返回 None。"""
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
        return _benzene_name(work) or _ester_name(work) or _amine_name(work) \
            or _ether_name(work) or _acyclic_name(work)
    except Exception:  # noqa: BLE001 - 规则认不出的结构就当没有名字
        return None
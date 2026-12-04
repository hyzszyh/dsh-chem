"""chem_spectra: teaching-grade spectrum estimates, labelled with their error bar.

There is no quantum NMR predictor in this runtime, so nothing here pretends to
be one. Proton shifts come from functional-group rules (about +-0.3 ppm),
carbon shifts from hybridisation and neighbourhood (about +-5 ppm, reported as a
range), IR bands from group frequencies with the usual ranges, and MS gives the
exact mass with the common adducts and neutral losses. The useful part is
compare: hand it the peaks a student measured and find out whether the structure
explains them.
"""
from __future__ import annotations

import re

from . import mol as molmod

# name, SMARTS, index of the proton-bearing atom inside the match, shift,
# multiplicity, tolerance. The index matters: marking every atom in a match put
# ethanol's OH and CH3 at the ester O-CH2 shift.
PROTON_RULES = [
    ("羧酸 O-H", "[CX3](=O)[OX2H1]", 1, 12.0, "br s", 0.6),
    ("酚 O-H", "c[OX2H1]", 1, 9.4, "br s", 0.6),
    ("醇 O-H", "[OX2H1;!$(O[CX3]=O);!$(Oc)]", 0, 2.5, "br s", 0.8),
    ("醛 C-H", "[CX3H1](=O)[#6]", 0, 9.8, "s", 0.3),
    ("酰胺 N-H", "[NX3][CX3](=O)", 0, 7.6, "br s", 0.6),
    ("胺 N-H", "[NX3;H1,H2;!$(NC=O)]", 0, 1.8, "br s", 0.8),
    ("芳环 C-H", "[cH]", 0, 7.3, "m", 0.6),
    ("烯 C-H", "[CX3H1]=[#6]", 0, 5.4, "m", 0.4),
    ("炔 C-H", "[CX2H1]#[#6]", 0, 2.0, "s", 0.3),
    ("甲氧基 O-CH3", "[OX2]([CH3])[#6]", 1, 3.8, "s", 0.3),
    ("酯 O-CH2", "[CX3](=O)[OX2][CX4H2]", 2, 4.2, "q", 0.4),
    ("卤代烷 C-F", "[CX4][F]", 0, 4.4, "m", 0.4),
    ("卤代烷 C-Cl", "[CX4][Cl]", 0, 3.6, "m", 0.4),
    ("卤代烷 C-Br", "[CX4][Br]", 0, 3.4, "m", 0.4),
    ("卤代烷 C-I", "[CX4][I]", 0, 3.2, "m", 0.4),
    ("连氧 sp3 C-H", "[CX4][OX2]", 0, 3.6, "m", 0.4),
    ("连氮 sp3 C-H", "[CX4][NX3]", 0, 2.6, "m", 0.4),
    ("羰基 alpha C-H", "[CX4][CX3](=O)", 0, 2.2, "m", 0.4),
    ("芳环苄位 C-H", "[CX4][c]", 0, 2.4, "m", 0.4),
    ("sp3 CH", "[CX4H1]", 0, 1.5, "m", 0.4),
    ("sp3 CH2", "[CX4H2]", 0, 1.3, "m", 0.4),
    ("sp3 CH3", "[CX4H3]", 0, 0.9, "t", 0.4),
]

IR_GROUPS = [
    ("O-H 伸缩", "[OX2H]", "3200-3600", "强、宽", 3200, 3600),
    ("N-H 伸缩", "[NX3;H1,H2]", "3300-3500", "中", 3300, 3500),
    ("C-H (sp) 伸缩", "[CX2H1]", "3250-3330", "强", 3250, 3330),
    ("C-H (sp2) 伸缩", "[CX3H1,CX3H2]=[#6]", "3000-3100", "中", 3000, 3100),
    ("C-H (sp3) 伸缩", "[CX4H1,CX4H2,CX4H3]", "2850-2960", "强", 2850, 2960),
    ("羧酸 C=O", "[CX3](=O)[OX2H1]", "1700-1725", "强", 1700, 1725),
    ("酯 C=O", "[CX3](=O)[OX2][#6]", "1735-1750", "强", 1735, 1750),
    ("酰胺 C=O", "[CX3](=O)[NX3]", "1630-1690", "强", 1630, 1690),
    ("醛 C=O", "[CX3H1](=O)[#6]", "1720-1740", "强", 1720, 1740),
    ("酮 C=O", "[#6][CX3](=O)[#6]", "1705-1725", "强", 1705, 1725),
    ("芳环 C=C", "c1ccccc1", "1450-1600", "中（2-3 条）", 1450, 1600),
    ("C=C 伸缩", "[CX3]=[CX3;!$(C=O)]", "1620-1680", "中", 1620, 1680),
    ("C≡N 伸缩", "[NX1]#[CX2]", "2210-2260", "中", 2210, 2260),
    ("C-O 伸缩", "[OX2][#6]", "1000-1300", "强", 1000, 1300),
    ("N-O (硝基)", "[N+](=O)[O-]", "1500-1560, 1340-1380", "强（两条）", 1340, 1560),
    ("S=O (砜/亚砜)", "[SX3,SX4](=O)", "1030-1070, 1300-1350", "强", 1030, 1350),
    ("C-F", "[CX4][F]", "1000-1400", "强", 1000, 1400),
    ("C-Cl", "[CX4][Cl]", "600-800", "中", 600, 800),
    ("C-Br", "[CX4][Br]", "500-600", "中", 500, 600),
]

LOSSES = [
    ("H2O", "[OX2H1]", 18.0106, "脱水（醇/羧酸）"),
    ("CO2", "[CX3](=O)[OX2H1]", 43.9898, "羧酸脱羧"),
    ("OCH3", "[OX2][CH3]", 31.0184, "甲氧基断裂"),
    ("CO", "[CX3](=O)[#6]", 27.9949, "羰基脱羰"),
    ("NH3", "[NX3;H2,H3;!$(NC=O)]", 17.0265, "胺脱氨"),
    ("C2H4", "[CX4H2][CX4H2]", 28.0313, "烷基断裂（McLafferty 常见）"),
    ("HCl", "[CX4][Cl]", 35.9767, "卤代烷脱 HCl"),
]


def _match_rule(mol, smarts):
    from rdkit import Chem
    pattern = Chem.MolFromSmarts(smarts)
    if pattern is None:
        return []
    return mol.GetSubstructMatches(pattern)


def _proton_environments(mol):
    from rdkit import Chem

    ranks = list(Chem.CanonicalRankAtoms(mol, breakTies=False))
    hits = {}
    for name, smarts, position, shift, multiplicity, tolerance in PROTON_RULES:
        for match in _match_rule(mol, smarts):
            if position >= len(match):
                continue
            # Only the proton-bearing atom in the match takes the shift. Marking
            # every atom in the match put ethanol's OH and CH3 at 4.1 ppm too.
            index = match[position]
            if index in hits:
                continue
            atom = mol.GetAtomWithIdx(index)
            if atom.GetTotalNumHs() == 0:
                continue
            hits[index] = (name, shift, multiplicity, tolerance)

    groups = {}
    for index, (name, shift, multiplicity, tolerance) in hits.items():
        atom = mol.GetAtomWithIdx(index)
        hydrogens = atom.GetTotalNumHs()
        key = (ranks[index], name, round(shift, 1))
        if key in groups:
            groups[key]["integration"] += hydrogens
            continue
        groups[key] = {"environment": name, "shift": shift, "tolerance": tolerance,
                       "integration": hydrogens, "multiplicity": multiplicity,
                       "atoms": 1, "gn": None}
    rows = sorted(groups.values(), key=lambda r: -r["shift"])
    for row in rows:
        total = row["integration"]
        row["signal"] = "%sH %s" % (total, row["multiplicity"])
    return rows


def _carbon_environments(mol):
    from rdkit import Chem

    ranks = list(Chem.CanonicalRankAtoms(mol, breakTies=False))
    seen, rows = {}, []
    for atom in mol.GetAtoms():
        if atom.GetSymbol() != "C":
            continue
        index = atom.GetIdx()
        if ranks[index] in seen:
            seen[ranks[index]]["integration"] += 1
            continue
        aromatic = atom.GetIsAromatic()
        carbonyl = any(bond.GetBondTypeAsDouble() == 2 and
                       bond.GetOtherAtom(atom).GetSymbol() == "O"
                       for bond in atom.GetBonds())
        nitrile = any(bond.GetBondTypeAsDouble() == 3 for bond in atom.GetBonds())
        if carbonyl:
            environment, low, high = "羰基 C", 165.0, 210.0
        elif nitrile:
            environment, low, high = "腈 C", 115.0, 125.0
        elif aromatic:
            environment, low, high = "芳香 C", 110.0, 155.0
        elif atom.GetHybridization() == Chem.HybridizationType.SP2:
            environment, low, high = "烯 C", 100.0, 150.0
        elif atom.GetHybridization() == Chem.HybridizationType.SP:
            environment, low, high = "炔 C", 65.0, 90.0
        else:
            hetero = sum(1 for n in atom.GetNeighbors() if n.GetSymbol() not in ("C", "H"))
            environment = "sp3 C（连杂原子）" if hetero else "sp3 C"
            low, high = (50.0, 80.0) if hetero else (5.0, 50.0)
        row = {"environment": environment, "range": [low, high], "integration": 1,
               "atoms": [index]}
        seen[ranks[index]] = row
        rows.append(row)
    rows.sort(key=lambda r: r["range"][0])
    return rows


def _ir_bands(mol):
    rows = []
    for name, smarts, label, intensity, low, high in IR_GROUPS:
        matches = _match_rule(mol, smarts)
        if matches:
            rows.append({"group": name, "range": label, "intensity": intensity,
                         "count": len(matches), "low": low, "high": high})
    return rows


def _ms(mol, payload):
    from rdkit.Chem import Descriptors, rdMolDescriptors
    from . import calc as calcmod
    exact = rdMolDescriptors.CalcExactMolWt(mol)
    adducts = {}
    for label, delta in (("[M+H]+", calcmod.PROTON), ("[M+Na]+", calcmod.SODIUM),
                         ("[M+K]+", calcmod.POTASSIUM), ("[M+NH4]+", calcmod.PROTON + 17.026549),
                         ("[M-H]-", -calcmod.PROTON)):
        adducts[label] = round(exact + delta, 4)
    losses = []
    for label, smarts, mass, note in LOSSES:
        if _match_rule(mol, smarts):
            losses.append({"loss": label, "mass": round(mass, 4),
                           "fragment": round(exact - mass, 4), "note": note})
    return {"exactMass": round(exact, 6), "molecularWeight": round(Descriptors.MolWt(mol), 3),
            "nominalMass": int(round(exact)), "formula": molmod.formula(mol),
            "adducts": adducts, "expectedLosses": losses}


def _predict(payload):
    smiles = payload.get("smiles") or ""
    if not smiles:
        raw = str(payload.get("input") or "").strip()
        if raw:
            # A path or an instrument file is not something this engine reads.
            return {"ok": False, "failure": {
                "code": "unsupported", "input": raw[:120],
                "message": "本引擎不读谱图原始文件（jdx/fid/RAW），也不做寻峰与积分",
                "hint": "给 smiles 出规则估算表；观测峰的核对用 kind=compare（smiles + peaks）"}}
        return {"ok": False, "failure": {"code": "missing-input", "message": "需要 smiles"}}
    try:
        m = molmod.parse_struct(smiles)
    except molmod.MolError as exc:
        return {"ok": False, "failure": {"code": exc.code, "message": exc.message,
                                        "hint": exc.hint or "给 smiles，或传 <SMILES>"}}
    from rdkit.Chem import rdMolDescriptors
    total_h = sum(atom.GetTotalNumHs() for atom in m.GetAtoms())
    protons = _proton_environments(m)
    assigned = sum(row["integration"] for row in protons)
    carbons = _carbon_environments(m)
    data = {"smiles": molmod.canonical(m), "formula": molmod.formula(m),
            "totalHydrogens": total_h, "protonEnvironments": len(protons),
            "protonAssigned": assigned, "nmr1h": protons,
            "carbonEnvironments": len(carbons), "nmr13c": carbons,
            "ir": _ir_bands(m), "ms": _ms(m, payload)}
    warnings = []
    if assigned != total_h:
        warnings.append("有 %d 个氢没有落到规则里（预测表不全）" % (total_h - assigned))
    warnings.append("1H 位移为官能团规则估算（±0.3 ppm），13C 只给区间；不能当计算结果引用")
    return {"ok": True, "channel": "rule-based", "data": data, "warnings": warnings,
            "evidence": {"nmr1h": "functional-group rules, %d rules" % len(PROTON_RULES),
                         "nmr13c": "hybridisation + neighbourhood ranges",
                         "ir": "group frequencies with ranges",
                         "ms": "exact mass + adducts + neutral losses"}}


def _compare(payload):
    smiles = payload.get("smiles") or ""
    peaks = payload.get("peaks") or payload.get("observed") or []
    if isinstance(peaks, str):
        peaks = [p.strip() for p in re.split(r"[,\s]+", peaks) if p.strip()]
    if not smiles or not peaks:
        return {"ok": False, "failure": {"code": "missing-input",
                                        "message": "需要 smiles 和 peaks（观测峰列表）"}}
    predicted = _predict({"smiles": smiles})
    if not predicted.get("ok"):
        return predicted
    tolerance = float(payload.get("tolerance") or 0.3)
    table = predicted["data"]["nmr1h"]
    observed, unreadable = [], []
    for peak in peaks:
        try:
            observed.append(float(peak))
        except (TypeError, ValueError):
            unreadable.append(str(peak)[:20])
    if not observed:
        return {"ok": False, "failure": {
            "code": "bad-peaks", "unreadable": unreadable[:10],
            "message": "peaks 里没有能读成数字的化学位移",
            "hint": "传逗号/空格分隔的 ppm 值，如 \"1.2, 3.7, 2.4\"（不要带 Hz 或峰面积）"}}
    matched, unmatched, missing = [], [], []
    used = set()
    for peak in observed:
        best, best_delta = None, None
        for index, row in enumerate(table):
            delta = abs(row["shift"] - peak)
            if delta <= tolerance and (best_delta is None or delta < best_delta):
                best, best_delta = index, delta
        if best is None:
            unmatched.append({"peak": peak, "reason": "预测表里 %.1f ppm 附近没有信号" % peak})
        else:
            used.add(best)
            matched.append({"peak": peak, "predicted": table[best]["shift"],
                            "delta": round(best_delta, 3),
                            "environment": table[best]["environment"],
                            "integration": table[best]["integration"]})
    for index, row in enumerate(table):
        if index not in used:
            missing.append({"predicted": row["shift"], "environment": row["environment"],
                            "integration": row["integration"]})
    coverage = round(len(matched) / max(1, len(table)), 3)
    return {"ok": True, "channel": "rule-based", "data": {
        "smiles": predicted["data"]["smiles"], "tolerance": tolerance,
        "observed": len(observed), "predictedSignals": len(table),
        "matched": matched, "unmatchedPeaks": unmatched, "unexplainedSignals": missing,
        "coverage": coverage},
        "warnings": (["有 %d 个观测峰没有对应信号，结构可能不对或溶剂峰" % len(unmatched)]
                     if unmatched else []),
        "evidence": predicted["evidence"]}


# ---------------------------------------------------------------- formula search
# Monoisotopic masses of the atoms this engine is willing to propose. Nothing
# exotic: a teaching exercise is C/H/N/O/S/halogen, and adding P to the list
# already doubles the search space for the sake of a few real hits.
MONO = {"C": 12.0, "H": 1.00782503207, "N": 14.0030740048, "O": 15.9949146196,
        "S": 31.97207100, "P": 30.97376163, "F": 18.99840322, "Cl": 34.96885268,
        "Br": 78.9183371, "I": 126.904473}
HALOGENS = ("F", "Cl", "Br", "I")
PROTON_MASS = 1.007276467


def _hill(counts):
    order = ["C", "H"] + sorted(k for k in counts if k not in ("C", "H"))
    parts = []
    for element in order:
        count = counts.get(element, 0)
        if count:
            parts.append(element + ("" if count == 1 else str(count)))
    return "".join(parts)


def _search_neutral(target, tolerance_ppm=5.0, max_carbon=60):
    """Every CcHhNnOoSsPpXx whose monoisotopic mass matches within tolerance.

    Solved by enumeration, not by a memorised table: the answer is the same on
    every machine and the ppm is reported next to it, so a user can check it.
    """
    import numpy as np

    tolerance = max(1e-6, target * tolerance_ppm * 1e-6)
    carbon = np.arange(0, max_carbon + 1, dtype=float)
    carbons_mass = carbon * MONO["C"]
    found = []
    for n in range(0, 5):
        for o in range(0, 8):
            for s in range(0, 4):
                hetero = n * MONO["N"] + o * MONO["O"] + s * MONO["S"]
                if hetero > target + tolerance:
                    continue
                for halogen_counts in _halogen_combinations():
                    x_count = sum(halogen_counts.values())
                    halogen_mass = sum(count * MONO[element]
                                       for element, count in halogen_counts.items())
                    rest = target - hetero - halogen_mass
                    if rest < -tolerance:
                        continue
                    hydrogens = np.rint((rest - carbons_mass) / MONO["H"])
                    error = np.abs(carbons_mass + hydrogens * MONO["H"] - rest)
                    valid = np.nonzero((error <= tolerance) & (hydrogens >= 0))[0]
                    for index in valid:
                        c_count = int(carbon[index])
                        h_count = int(hydrogens[index])
                        if c_count == 0 and h_count == 0:
                            continue
                        # RDBE for a neutral, closed-shell molecule must be a
                        # whole number and cannot be negative.
                        dbe = c_count - (h_count + x_count) / 2.0 + n / 2.0 + 1.0
                        if dbe < 0 or abs(dbe - round(dbe)) > 1e-9:
                            continue
                        counts = {"C": c_count, "H": h_count, "N": n, "O": o, "S": s}
                        counts.update({element: count
                                       for element, count in halogen_counts.items() if count})
                        formula = _hill(counts)
                        exact = sum(count * MONO[element] for element, count in counts.items())
                        ppm = (target - exact) / exact * 1e6
                        found.append({"formula": formula, "exactMass": round(exact, 6),
                                      "ppm": round(ppm, 2), "dbe": int(round(dbe)),
                                      "atoms": {k: v for k, v in counts.items() if v}})
    found.sort(key=lambda row: (abs(row["ppm"]), -row["dbe"]))
    return found


def _halogen_combinations(max_total=3):
    """Halogen counts whose sum is at most max_total (35 combinations)."""
    def walk(index, remaining, current):
        if index == len(HALOGENS):
            yield dict(current)
            return
        element = HALOGENS[index]
        for count in range(remaining + 1):
            if count:
                current[element] = count
            yield from walk(index + 1, remaining - count, current)
            current.pop(element, None)

    yield from walk(0, max_total, {})


def _do_formula(payload):
    raw = payload.get("mass") or payload.get("input") or payload.get("query") or ""
    text = str(raw)
    found = re.findall(r"-?\d+(?:\.\d+)?", text.replace(",", ""))
    if not found:
        return {"ok": False, "failure": {
            "code": "missing-mass", "message": "需要精确质量（数值），例如 180.0634",
            "hint": "kind=formula + input=\"180.0634\"；单位是 Da，不是 m/z 取整值"}}
    try:
        target = float(found[0])
    except ValueError:
        return {"ok": False, "failure": {"code": "bad-mass", "message": "质量读不成数值：" + text[:40]}}
    tolerance_ppm = float(payload.get("tolerancePpm") or payload.get("ppm") or 5.0)
    if target <= 0:
        return {"ok": False, "failure": {"code": "bad-mass", "message": "质量必须为正数"}}
    if target < 2 or target > 3000:
        return {"ok": False, "failure": {"code": "bad-mass",
                                        "message": "质量 %.4f 超出这个搜索的适用范围（2-3000 Da）" % target}}

    interpretations, candidates = [], []
    # A measured m/z is not always the neutral mass; try the frequent adducts and
    # say which reading produced the hits instead of guessing silently.
    attempts = [("neutral", target),
                ("[M+H]+", target - PROTON_MASS),
                ("[M-H]-", target + PROTON_MASS),
                ("[M+Na]+", target - 22.989218)]
    seen = set()
    for label, neutral in attempts:
        if neutral <= 1:
            continue
        hits = _search_neutral(neutral, tolerance_ppm=tolerance_ppm)
        if not hits:
            continue
        interpretations.append({"ionization": label, "neutralMass": round(neutral, 6),
                                "hits": len(hits)})
        for hit in hits:
            key = hit["formula"]
            if key in seen:
                continue
            seen.add(key)
            candidates.append(dict(hit, ionization=label,
                                   neutralMass=round(neutral, 6),
                                   observedIfIon=round(hit["exactMass"]
                                                       + (PROTON_MASS if label == "[M+H]+" else
                                                          -PROTON_MASS if label == "[M-H]-" else
                                                          22.989218 if label == "[M+Na]+" else 0.0), 6)))
    if not candidates:
        return {"ok": False, "failure": {
            "code": "no-formula", "mass": target, "tolerancePpm": tolerance_ppm,
            "message": "%.4f Da 在 ±%.1f ppm 内找不到 C/H/N/O/S/卤素 的组合" % (target, tolerance_ppm),
            "hint": "核对质量（是单同位素峰，不是平均分子量）；或把 tolerancePpm 放宽到 10-20"}}
    limit = int(payload.get("limit") or 10)
    return {"ok": True, "channel": "enumeration", "data": {
        "input": target, "tolerancePpm": tolerance_ppm,
        "candidates": candidates[:limit], "count": len(candidates),
        "interpretations": interpretations},
        "warnings": ([] if len(candidates) == 1 else
                     ["%d 个组合质量都对得上，分子式只能靠其他证据（NMR/IR/同位素）定"
                      % len(candidates)]) +
                    ["只枚举 C/H/N/O/S/P/卤素；含金属、B、Si 的分子不在范围内"],
        "evidence": {"method": "exhaustive enumeration with RDBE filter",
                     "elements": "C H N O S P F Cl Br I"}}


def handle(payload):
    action = (payload.get("action") or "predict").strip().lower()
    if action in ("predict", "table", "all"):
        return _predict(payload)
    if action in ("compare", "match"):
        return _compare(payload)
    if action in ("formula", "molecularformula", "from-mass", "frommass"):
        return _do_formula(payload)
    if action == "ir":
        m = molmod.parse_struct(payload.get("smiles") or "")
        return {"ok": True, "channel": "rule-based",
                "data": {"smiles": molmod.canonical(m), "bands": _ir_bands(m)}}
    if action == "ms":
        m = molmod.parse_struct(payload.get("smiles") or "")
        return {"ok": True, "channel": "rule-based", "data": _ms(m, payload)}
    return {"ok": False, "failure": {"code": "unknown-action", "message": "不认识的 action：" + action,
                                    "hint": "predict | compare | formula | ir | ms"}}

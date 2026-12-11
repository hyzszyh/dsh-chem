#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""复杂中文命名检验：附录里给的是期望的中文系统名（2017 口径），逐条对照。"""
import sys, os
sys.path.insert(0, os.path.join(os.path.expanduser("~"), ".dsh", "plugins", "dsh-chem", "engine", "core"))
from chem import name as nm, nomen_en, nomen_skeleton, nomen_zh  # noqa: E402
from chem import mol as molmod  # noqa: E402

# (标签, SMILES, 期望中文)
CASES = [
    ("2-羟基丙酸乙酯", "CCOC(=O)C(C)O", "2-羟基丙酸乙酯"),
    ("N-甲基乙酰胺", "CNC(C)=O", "N-甲基乙酰胺"),
    ("N,N-二甲基甲酰胺", "CN(C)C=O", "N,N-二甲基甲酰胺"),
    ("3-甲基吡啶", "Cc1cccnc1", "3-甲基吡啶"),
    ("4-氨基苯甲酸", "Nc1ccc(cc1)C(=O)O", "4-氨基苯甲酸"),
    ("2-甲基环己烷-1-醇", "CC1CCCCC1O", "2-甲基环己烷-1-醇"),
    ("己-2,4-二烯酸", "CC=CC=CC(=O)O", "己-2,4-二烯酸"),
    ("2-甲氧基乙烷-1-醇", "COCCO", "2-甲氧基乙烷-1-醇"),
    ("乙硫醇", "CCS", "乙硫醇"),
    ("苯磺酸", "OS(=O)(=O)c1ccccc1", "苯磺酸"),
    ("4-氯-3-硝基苯甲酸", "O=C(O)c1ccc(Cl)c([N+](=O)[O-])c1", "4-氯-3-硝基苯甲酸"),
    ("环己酮", "O=C1CCCCC1", "环己酮"),
    ("1,3,5-三甲基苯", "Cc1cc(C)cc(C)c1", "1,3,5-三甲基苯"),
    ("3-甲基丁-1-烯", "CC(C)C=C", "3-甲基丁-1-烯"),
    ("丙二酸二乙酯", "CCOC(=O)CC(=O)OCC", "丙二酸二乙酯"),
    ("2-甲基丙-2-烯酸甲酯", "COC(=O)C(C)=C", "2-甲基丙-2-烯酸甲酯"),
    ("苯甲酸苯酯", "O=C(Oc1ccccc1)c1ccccc1", "苯甲酸苯酯"),
    ("乙酰乙酸乙酯", "CCOC(=O)CC(C)=O", "3-氧亚基丁酸乙酯"),
    ("2-氨基乙烷-1-醇", "NCCO", "2-氨基乙烷-1-醇"),
    ("4-甲基苯磺酸", "Cc1ccc(S(=O)(=O)O)cc1", "4-甲基苯磺酸"),
    ("1-苯基丙烷-2-酮", "CC(=O)Cc1ccccc1", "1-苯基丙烷-2-酮"),
    ("戊-2,4-二酮", "CC(=O)CC(C)=O", "戊烷-2,4-二酮"),
    ("2-甲基丙烷-1,3-二醇", "OCC(C)CO", "2-甲基丙烷-1,3-二醇"),
    ("3-氨基丙酸", "NCCC(=O)O", "3-氨基丙酸"),
    ("二苯基甲酮", "O=C(c1ccccc1)c1ccccc1", "二苯基甲酮"),
    ("苯甲醛", "O=Cc1ccccc1", "苯甲醛"),
    ("2-苯基乙醇", "OCCc1ccccc1", "2-苯基乙烷-1-醇"),
    ("(1S,2S)-2-甲基环己烷-1-醇", "C[C@H]1CCCC[C@@H]1O", "(1S,2S)-2-甲基环己烷-1-醇"),
    ("(2S)-2-氨基-3-苯基丙酸", "N[C@@H](Cc1ccccc1)C(=O)O", "(2S)-2-氨基-3-苯基丙酸"),
    ("3-羟基丁酸甲酯", "COC(=O)CC(C)O", "3-羟基丁酸甲酯"),
    ("2-氯丙烷", "CC(C)Cl", "2-氯丙烷"),
    ("1,4-二溴丁烷", "BrCCCCBr", "1,4-二溴丁烷"),
    ("2-硝基丙烷", "CC(C)[N+](=O)[O-]", "2-硝基丙烷"),
    ("3,3-二甲基丁-2-酮", "CC(=O)C(C)(C)C", "3,3-二甲基丁烷-2-酮"),
    ("4-甲基戊-3-烯-2-酮", "CC(=O)C=C(C)C", "4-甲基戊-3-烯-2-酮"),
]


def main():
    rows = []
    for label, smiles, expect in CASES:
        try:
            m = molmod.parse_struct(smiles)
        except Exception as exc:  # noqa: BLE001
            rows.append((label, "PARSE-FAIL", "", ""))
            continue
        canonical = molmod.canonical(m)
        skeleton, engine_name, error = nomen_skeleton.build(canonical)
        if skeleton is None:
            rows.append((label, "SKEL-FAIL", "", str(error)[:30]))
            continue
        own_en = nomen_en.assemble(skeleton)["name"]
        zh = nomen_zh.assemble(skeleton)
        back, rerr = nm._read_names([own_en or engine_name])
        status = nm._judge(back[0] if back else "", molmod.inchikey(m), rerr)["status"]
        got = zh["name"] or ("缺:" + ",".join(zh["pending"][:3]))
        mark = "✓" if got == expect else ("待查" if got.startswith("缺") else "✗")
        rows.append((label, own_en or ("(引擎)" + engine_name), got, status + " " + mark))

    w = max(len(r[0]) for r in rows)
    for label, en, got, tail in rows:
        print("%-*s | %-34s | %-26s | %s" % (w, label, str(en)[:34], got, tail))
    ok = sum(1 for r in rows if r[3].endswith("✓"))
    miss = sum(1 for r in rows if r[2].startswith("缺"))
    print("\n命中 %d/%d ｜ 缺词 %d ｜ 回读通过 %d"
          % (ok, len(rows), miss, sum(1 for r in rows if r[3].startswith("verified"))))


if __name__ == "__main__":
    main()

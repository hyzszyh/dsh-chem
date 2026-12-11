#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""对照检验：结构 → 英文（自装/引擎）+ 中文（自装）+ OPSIN 回读。"""
import sys, os
sys.path.insert(0, os.path.join(os.path.expanduser("~"), ".dsh", "plugins", "dsh-chem", "engine", "core"))
from chem import name as nm, nomen_en, nomen_skeleton, nomen_zh  # noqa: E402
from chem import mol as molmod  # noqa: E402

CASES = [
    ("甲烷", "C"), ("乙烷", "CC"), ("丙烷", "CCC"), ("异丁烷", "CC(C)C"),
    ("乙醇", "CCO"), ("异丙醇", "CC(C)O"), ("叔丁醇", "CC(C)(C)O"),
    ("3-甲基戊烷", "CCC(C)CC"), ("2,2-二甲基丙烷", "C(C)(C)(C)C"),
    ("乙烯", "C=C"), ("丙烯", "CC=C"), ("1,3-丁二烯", "C=CC=C"), ("乙炔", "C#C"),
    ("2-丁烯", "CC=CC"), ("乙烯基乙炔", "C=CC#C"),
    ("乙醛", "CC=O"), ("丙酮", "CC(=O)C"), ("乙酸", "CC(=O)O"),
    ("苯甲酸", "OC(=O)c1ccccc1"), ("乙酸乙酯", "CCOC(C)=O"),
    ("乙酰胺", "CC(N)=O"), ("乙腈", "CC#N"), ("甲胺", "CN"), ("乙胺", "CCN"),
    ("苯", "c1ccccc1"), ("甲苯", "Cc1ccccc1"), ("苯酚", "Oc1ccccc1"),
    ("苯胺", "Nc1ccccc1"), ("氯苯", "Clc1ccccc1"), ("硝基苯", "[O-][N+](=O)c1ccccc1"),
    ("苯甲醚", "COc1ccccc1"), ("1,2-二甲苯", "Cc1ccccc1C"),
    ("环己烷", "C1CCCCC1"), ("环己醇", "OC1CCCCC1"), ("环戊二烯", "C1=CC=CC1"),
    ("吡啶", "c1ccncc1"), ("呋喃", "c1ccoc1"), ("萘", "c1ccc2ccccc2c1"),
    ("丙三醇", "OCC(O)CO"), ("乳酸", "CC(O)C(=O)O"),
    ("阿司匹林", "CC(=O)Oc1ccccc1C(=O)O"),
    ("布洛芬", "CC(C)Cc1ccc(cc1)C(C)C(=O)O"),
    ("(2R,3S)-丁二醇", "C[C@H](O)[C@@H](C)O"),
    ("甘氨酸", "NCC(=O)O"), ("3-甲基丁酸", "CC(C)CC(=O)O"),
    ("螺[5.5]十一烷", "C1CCC2(CC1)CCCCC2"),
    ("1-氮杂双环[2.1.1]己烷", "C1CN2CC1C2"),
    ("1,2-二氯乙烷", "ClCCCl"), ("二氯甲烷", "ClCCl"),
    ("三氯甲烷", "ClC(Cl)Cl"), ("1,1,2-三氯乙烷", "ClCC(Cl)Cl"),
    ("对二甲苯", "Cc1ccc(C)cc1"), ("苯乙烯", "C=Cc1ccccc1"),
    ("乙醚", "CCOCC"), ("四氯化碳", "ClC(Cl)(Cl)Cl"),
    ("2-甲基丙烯", "CC(=C)C"), ("丙炔", "CC#C"),
    ("甲酸乙酯", "CCOC=O"), ("苯乙酮", "CC(=O)c1ccccc1"),
]


def main():
    rows = []
    for label, smiles in CASES:
        try:
            m = molmod.parse_struct(smiles)
        except Exception as exc:  # noqa: BLE001
            rows.append((label, "PARSE-FAIL", "", "", ""))
            continue
        canonical = molmod.canonical(m)
        key = molmod.inchikey(m)
        skeleton, engine_name, error = nomen_skeleton.build(canonical)
        if skeleton is None:
            rows.append((label, "SKEL-FAIL:" + str(error)[:20], "", "", ""))
            continue
        own_en = nomen_en.assemble(skeleton)["name"]
        own_zh = nomen_zh.assemble(skeleton)
        back, rerr = nm._read_names([own_en or engine_name])
        status = nm._judge(back[0] if back else "", key, rerr)["status"]
        agree = "" if own_en is None else ("=" if own_en == engine_name else "≠")
        rows.append((label, own_en or ("(引擎)" + engine_name), status,
                     own_zh["name"] or ("缺:" + ",".join(own_zh["pending"])), agree))

    width = max(len(r[0]) for r in rows)
    w_en = max(len(str(r[1])) for r in rows)
    for label, en, status, zh, agree in rows:
        print("%-*s | %-*s %-2s | %-9s | %s" % (width, label, w_en, en, agree, status, zh))
    ok = sum(1 for r in rows if r[2] == "verified")
    zhs = sum(1 for r in rows if not str(r[3]).startswith("缺"))
    same = sum(1 for r in rows if r[4] == "=")
    print("\n回读通过 %d/%d ｜ 中文出得来 %d/%d ｜ 自装英文与引擎一致 %d/%d"
          % (ok, len(rows), zhs, len(rows), same, len(rows)))


if __name__ == "__main__":
    main()

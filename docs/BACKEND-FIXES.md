# 后端参数契约与静默失败修复（task-1）

日期：2026-11-27（会话 be-fixer）
范围：`engine/bin/chem.py`、`engine/core/chem/*.py`、`lib/index.js`
未触碰：`lib/client.js`、`lib/sidebar-bridge.js`、`web/**`、`docs/ACCEPTANCE-2026-11-27.md`、`docs/INVENTORY-LEGACY-FE.md`

## 0. 一句话

工具 schema 与引擎入口原本各说各话，错配全部落在 handler 的默认值上，于是 `op=sim` 静默跑成子结构、`op=dedupe` 原样返回整库、`kind=formula` 报「需要 smiles」。现在所有工具调用先过一层 `engine/core/chem/contract.py` 做参数归一，认不出的 op/kind 直接报错；引擎侧补齐了 `db:get`、`db:dedupe`、`ml:evaluate`、`ml` 骨架切分、`spectra:formula`、`exam:make`、`office si-table rows`、`office imagePath`、`draw mech arrows`、`table fit x/y`，并把做不到的能力（NMR 原始文件、谱库匹配、离线 CAS、写 .cdx）从描述里删掉或改成明确失败。

验证矩阵：**75/75 用例符合预期**（`node dsh-chem-cases.mjs`，走 `lib/engine.js`，即插件真实调用路径；日志 `%TEMP%\dsh-chem-be\final-run.txt`）。

## 1. 根因

两类，不是一类：

1. **名字错配**（db / ml / spectra）：`lib/index.js` 发送 `op|data|target|kind|input`，handler 只读 `action|path|labelColumn|smiles|peaks`。错配不会报错，因为每个 handler 的 `action` 都有默认值（search / train / predict），于是调用「成功」但答的是另一个问题。这是**静默降级**的根源：默认值把契约错误吸收成了正常返回。
2. **能力缺口**（db:get/dedupe、ml:evaluate、spectra:formula、exam:make、office rows、table fit x/y、draw mech arrows）：schema 宣称、引擎没有，直接 `unknown-action` 或 `missing-input`。

修法因此分两半：**归一放在 `cli.run_tool`**（工具调用唯一必经之路，引擎改动零等待生效，模型可见 schema 不变），**能力缺口在各自 handler 补齐**。

## 2. 逐个问题：根因 → 改法 → 验证

### 2.1 chem_db（P0）

根因：`op`/`input` 从未映射到 `action`/`text|path`；引擎也没有 `get`、`dedupe` 两个 action。

改法：
- `contract._db`：`op` → `action`，并按 op 强制 `mode`（`sim`→`similarity`，`sub`→`substructure`），未知 op 返回 `bad-op`；`input` → `path`（文件存在）或 `text`（内联列表），带 `.csv` 但文件不存在时返回 `no-such-file`，不再当名字解析。
- `db.py` 新增 `action=get`：`query` 可为编号或 InChIKey（含前 4 位以上前缀，多命中返回 `ambiguous` 与候选）。
- `db.py` 新增 `action=dedupe`：带 input 时是**导入前预演**（唯一/库外重复/库里已存在三档），不带 input 时扫描库内 canonical 重复并删除多余行。表上 `inchikey` 是 UNIQUE，所以库模式删 0 条是真实答案，会写明原因。

验证：

```
# before（op=import）
{"ok": true, "channel": "sqlite", "data": {"mode": "filter", "count": 5, "hits": [...]}}   ← 答的是 filter，没导入
# after
{"ok": true, "channel": "sqlite", "data": {"read": 5, "added": 5, "duplicates": 0, "total": 5}}

# before（op=get query=3）
{"ok": false, "failure": {"code": "bad-query", "message": "查询结构解析不了"}}   ← 编号被当 SMARTS
# after
{"ok": true, "channel": "sqlite", "data": {"id": "3", "molecule": {"id": 3, "formula": "C8H9NO2", ...}}}

# before（op=sim query=c1ccccc1O）
{"ok": true, "channel": "rdkit-substruct", "data": {"mode": "substructure", "count": 2, ...}}
# after
{"ok": true, "channel": "morgan-tanimoto", "data": {"mode": "similarity", "cutoff": 0.3, "count": 2,
  "hits": [{"id": 4, "similarity": 1.0, ...}, {"id": 3, "similarity": ...}]}}

# before（op=dedupe）
{"ok": true, "channel": "sqlite", "data": {"mode": "filter", "count": 5, "hits": [...5 条...]}}
# after（带 input）
{"ok": true, "channel": "rdkit+sqlite", "data": {"mode": "list", "read": 3, "unique": 0,
  "duplicates": 1, "alreadyInDb": 2, "warnings": ["1 条在库外重复，2 条库里已存在"]}}
```

### 2.2 chem_ml（P0）

根因：`data`/`target` 未映射到 `path`/`labelColumn`（必报 `no-data`）；`out` 被完全忽略（模型只能落默认目录）；`predict` 用 `model` 当模型名，而工具用 `model` 表示算法（rf/gb/linear），于是 `predict` 实际不可达；`evaluate` 引擎没有；CV 是 `KFold(shuffle=True)` 随机切分，与描述的「骨架切分」不一致。

改法：
- `contract._ml`：`data`→`path|text`，`target`→`labelColumn`，`out`→`dir`；`action=predict` 时 `name` 作为模型名（缺失则 `missing-input` 并提示先 train）。
- `ml.py`：`models_dir(payload)` 支持 `out|dir`；新增 `_scaffold_splits`（Bemis-Murcko 骨架分组，组内不跨折，大组优先填最小折）与 `_cross_validate`；`_do_train`/新增 `_do_evaluate` 共用同一 CV；返回与 meta 增加 `split`、`folds`、`scaffolds`；只覆盖一个骨架时退回随机 K 折并**明说**指标偏乐观；`_predict_items` 支持从 CSV 的 smiles 列取待预测分子（原来只能从 `smiles` 参数取，工具没有该参数）。

验证：

```
# before（data+target）
{"ok": false, "failure": {"code": "no-data", "message": "没有训练数据（给 path 或 text）"}}
# after（20 行 / 12 个骨架）
{"ok": true, "channel": "sklearn", "data": {"model": "selftest-model", "rows": 20, "features": 16,
  "cv": {"r2": -0.1497, "rmse": 2.164, "mae": 1.8121, "split": "scaffold", "folds": 5, "scaffolds": 12},
  "modelPath": "...\\out\\selftest-model.joblib"}}
# after（evaluate：原 unknown-action）
{"ok": true, "data": {"cv": {...}, "saved": false}, "warnings": ["交叉验证按 Murcko 骨架分组（12 个骨架 / 5 折）…"]}
```

### 2.3 chem_spectra（P0）

根因：`kind`/`input` 未映射到 `action`/`smiles`；引擎根本没有 `formula` action；`compare` 需要 `peaks` 而工具没暴露。此外工具描述声称「NMR 原始数据的读取、寻峰与积分、质谱谱库匹配」，引擎里没有任何谱图文件读取或谱库代码。

改法：
- `contract._spectra`：`kind`→`action`（nmr/ms/formula/compare/ir），未知 kind → `bad-kind`；`input` 按 action 分配到 `mass`（formula）/`peaks`（compare）/`smiles`（predict，仅当它真能解析成结构）。
- `spectra.py` 新增 `_do_formula`：精确质量 → 分子式，穷举 C/H/N/O/S/P/F/Cl/Br/I 并用 RDBE 整数性 + 非负过滤，逐候选给 ppm；同时尝试 neutral/[M+H]+/[M-H]-/[M+Na]+ 四种读法并说明命中来自哪种。
- `_compare`：peak 读不成数字时返回 `bad-peaks`（原来静默返回 0 匹配）。
- `_predict`：给的是文件而不是结构时返回 `unsupported` 并说明「不读 jdx/fid/RAW，不做寻峰积分」。
- 描述删掉 NMR 文件读取与谱库匹配，改为「估算 / 比对 / 分子式反推」。

验证：

```
# before（kind=formula, input=180.0634）
{"ok": false, "failure": {"code": "missing-input", "message": "需要 smiles"}}
# after
{"ok": true, "channel": "enumeration", "data": {"input": 180.0634, "tolerancePpm": 5,
  "candidates": [{"formula": "C6H12O6", "exactMass": 180.063388, "ppm": 0.07, "dbe": 1,
                  "ionization": "neutral"}, ...]}}
# before（kind=compare）返回的是完整 predict 表，compare 从未生效
# after
{"ok": true, "channel": "rule-based", "data": {"observed": 3, "predictedSignals": 3,
  "matched": [{"peak": 0.9, "predicted": 0.9, "delta": 0.0, "environment": "sp3 CH3"}, ...],
  "coverage": 1.0}}
# after（kind=nmr + .jdx 路径）
{"ok": false, "failure": {"code": "unsupported", "message": "本引擎不读谱图原始文件（jdx/fid/RAW）…"}}
```

### 2.4 chem_parse（P0）

根因：`_try_opsin` 把名称当**输入文件**放在位置参数上（`java -jar opsin.jar -o smi <名字>`），OPSIN 以文件名打开 → `java.io.FileNotFoundException`，于是只有内置词典能用；CAS 号走到同一条路，报的是 Java 异常。

改法：
- `parse.py:_try_opsin` 改为**无位置参数 + stdin 传名字**（OPSIN 无文件参数时读 stdin），只接受真能解析成结构的输出行，其余留作诊断；`java` 用 `DSH_CHEM_JAVA` 或 PATH 查找，找不到给人话。
- 新增 `CAS_NUMBER` 识别：无 `network` 时返回 `unsupported-cas`（说明本机没有 CAS 库、`network=true` 才走 PubChem）；有 `network` 时按原名流程。
- `_looks_like_image` 对 `Path(...).is_file()` 加保护，超长/含换行的名字不再当图片路径。

验证：

```
# before（2,4,6-trinitrotoluene）
{"ok": false, "failure": {"code": "unresolved-name", "notes": ["OPSIN 解析不了：Exception in thread
 "main" java.io.FileNotFoundException: 2,4,6-trinitrotoluene "]}}
# after
{"ok": true, "channel": "opsin", "data": {"smiles": "Cc1c([N+](=O)[O-])cc([N+](=O)[O-])cc1[N+](=O)[O-]",
  "formula": "C7H5N3O6", "inchikey": "SPSSULHKWOKEEL-UHFFFAOYSA-N"}}
# after（2-ethyl-1-hexanol，词典里没有）
{"ok": true, "channel": "opsin", "data": {"smiles": "CCCCC(CC)CO", "formula": "C8H18O"}}
# before（64-17-5）同一条 Java FileNotFoundException
# after
{"ok": false, "failure": {"code": "unsupported-cas", "cas": "64-17-5",
  "message": "不支持按 CAS 号解析：本机没有 CAS→结构 的离线库"}}
```

### 2.5 chem_office（P1）

根因：`si-table` 需要 `rows`/`db`，工具只暴露 `smiles` → 必报 `no-rows`；`imagePath` 声明了但引擎从不读（要插图必须重画）。

改法：
- schema 增 `rows`（对象数组，与 `chem_workspace.molecules` 同一种宿主已验证形状）、`db`、`columns`、`title`、`caption`；`contract._office` 兼容 `rows` 为 JSON 字符串、`columns` 为逗号串；引擎支持行是数组时按 `col1..coln` 命名。
- `office.py` 抽出 `_figure`：给了 `imagePath` 就用它，否则现画；docx/pptx 两路共用。
- `si-table` 的 `caption` 落成小号题注；`db` 读取失败时把失败原因透传，不再只说「没有数据」。

验证：

```
# before（target=si-table, path=..., smiles=CCO）
{"ok": false, "failure": {"code": "no-rows", "message": "没有数据：给 rows 或 db 路径"}}
# after（rows）
{"ok": true, "data": {"path": "...\\si.docx", "rows": 2, "columns": ["canonical","formula","mw","logp","tpsa","name"]}}
# after（db 指向 chem_db 建的库）
{"ok": true, "data": {"path": "...\\si-db.docx", "rows": 5}}
# after（imagePath，原参数被忽略）
{"ok": true, "data": {"path": "...\\from-image.docx", "figure": "...\\mol.png"}}
```

### 2.6 chem_exam、chem_draw、chem_table、chem_enum、chem_retro（P1/同类）

| 问题 | 根因 | 改法 | 验证 |
|---|---|---|---|
| `exam make` 不可达 | 引擎只有 grade/report/rubric | 新增 `action=make`：把标准答案转成批改用的断言集（canonical/InChIKey/分子式/MW + 判定口径），不做题目变体；`count` 从 schema 删除 | `make`→`{"count":2,"keys":[{...assertions...}]}`；原 `unknown-action: make` |
| `exam report` 参数不可达 | 引擎读 `out`/`title`，schema 没暴露 | schema 补 `out`、`title` | `report`→`{"path":"...\\grading.docx","score":50}` |
| `draw mech` 静默成功 | `arrows` 缺失时默认空列表，返回 ok + `arrows_drawn: 0` | 无 arrows → `missing-arrows`；全部箭头被拒 → `bad-arrows` + 拒绝原因；部分拒绝 → warning；schema 补 `arrows` | 无 arrows → `missing-arrows`；`[[0,1,0.3],[1,2]]` → `arrows_drawn: 2` |
| `draw` 不给 out | 静默 `path: null` | 各视图补 warning「没有给 out：图只在返回值里」 | `warnings: ["没有给 out：…"]` |
| `table fit` 需要 x/y | 工具无 x/y | schema 补 `x`/`y`（数字数组），引擎同时接受逗号串 | `x=[0.01…100]` → `ic50 1.28169, r2 0.999885` |
| `table sort` 未暴露 | 引擎支持、schema 没有 | schema 补 `sort` | `sort=mw` 生效 |
| `enum library` 假结构 | 骨架里没编号的 `[*]` 填不上，仍返回 `formula: C7H7*`、`inchikey: null` | 检出残余 dummy 原子 → `incomplete: true`、`formula/inchikey: null` + warning | `incomplete: 2`，`formula: null` |
| `retro depth=3` | 引擎把 >2 截成 2，描述写 2-3 | 描述改为 `1 | 2（启发式）` | — |

### 2.7 引擎健壮性

`bin/chem.py` 在 `main()` 里把 stdout/stderr 强制 UTF-8。原来在中文 Windows 控制台直接跑引擎，任何中文 failure 都会变成 `UnicodeEncodeError` traceback（Node 侧设了 `PYTHONIOENCODING` 才没暴露）。

`chem_vendor close`：没有实例在运行时不再报 `closed: true`，改为 `{closed: false, note: "ChemDraw 没有在运行…"}`；实例在运行时才真的关。

## 3. 未修 / 明确不支持

| 项 | 结论 | 原因 |
|---|---|---|
| NMR 原始数据读取、寻峰、积分 | **不支持**，返回 `unsupported` | 引擎里没有 JCAMP/Bruker 解析与 peak picking 代码（全仓 grep 只命中本次新增的说明文字与工具描述，没有任何解析实现），实现它属于新功能而不是修错配 |
| 质谱谱库匹配 | **不支持**，已从描述删除 | 没有谱库文件，也没有匹配代码 |
| CAS 号解析（离线） | **不支持**，返回 `unsupported-cas` | 本机没有 CAS→结构 的离线库；`network=true` 可走 PubChem |
| `chem_vendor` 写 .cdx | 失败但诚实（`vendor-save-failed`） | 本机 ChemDraw `SaveAs` 是静默空操作（实测；非引擎可控）；描述已写明改走 cdxml |
| `chem_exam` 出题变体 | **不做**，已从描述删除 | 出题变体用 `chem_enum`（scaffold + substituents）即可，不再宣称 |
| `chem_calc` 元素分析文字 | 已从描述删除 | 引擎只有 stoich / hrms / plate 三种 kind |
| ChemDraw OLE 可编辑对象 | 不支持（原有行为） | 本机缺 compound-file writer；返回 600 dpi PNG + 警告 |
| `ml` 骨架外推 | 指标如实报告 | 单骨架或样本过少时退回随机 K 折，并在 warnings 里写明偏乐观 |

## 4. schema ↔ 引擎 对照表

`contract.py` 是唯一翻译层，表格里「引擎侧」是归一后的 key。

| 工具 | schema 参数 | 引擎 key（归一后） | 状态 |
|---|---|---|---|
| `chem_parse` | source, kind, network | source/text, kind, network | fixed（OPSIN 改 stdin、CAS 明确不支持；network 新增进 schema） |
| `chem_clean` | smiles, action | smiles/structure, action | ok（无需改） |
| `chem_draw` | smiles, view, arrows, widthMm, dpi, format, out | 同名；arrows 允许 `["0,1,0.3"]` 或 `[[0,1,0.3]]` | fixed（arrows 新增、mech 不再静默） |
| `chem_props` | smiles, fields | smiles, fields | ok（无需改） |
| `chem_calc` | kind, reaction, smiles, scaleMmol, yieldPercent | 同名 | ok（描述去掉元素分析） |
| `chem_compare` | mode, query, smilesList | 同名 | ok（无需改） |
| `chem_table` | action, smilesList, filter, sort, x, y, out | action, smilesList, filter, sort, x, y, out | fixed（x/y/sort 新增） |
| `chem_db` | op, db, input, query, limit | action, mode, db, path/text, query, limit | fixed |
| `chem_ml` | action, data, target, model, name, out | action, path/text, labelColumn, model(kind/name), dir | fixed（name 新增） |
| `chem_enum` | mode, scaffold, substituents, smiles | 同名（引擎另有 substituents2/3、max） | fixed（incomplete 标注） |
| `chem_retro` | smiles, depth | smiles, depth（引擎另有 limit） | fixed（描述深度改 2） |
| `chem_spectra` | kind, input, smiles, peaks, tolerance | action, mass/peaks/smiles, smiles, peaks, tolerance | fixed（formula/compare 打通） |
| `chem_exam` | action, answer, submissions, out, title | action, answer, submissions, out, title | fixed（make 实现、count 删除） |
| `chem_office` | target, path, smiles, imagePath, title, caption, rows, db, columns | action/target, out/path/file, smiles, imagePath, title, caption, rows, db, columns | fixed（rows/db/columns/title/caption 新增） |
| `chem_vendor` | do, path, smiles | action（cdx-read→read 等）, path/out, smiles | ok（无需改） |
| `chem_workspace` | （JS 侧，不经引擎） | — | 未触碰 |

## 5. 工具·action 逐项状态

全部实测（`node dsh-chem-cases.mjs`）；「实测」列是结果而不是推断。

| 工具·action | 状态 | 实测结果 |
|---|---|---|
| `parse`·auto（SMILES） | ok | `CCO` → C2H6O |
| `parse`·name（内置词典 / OPSIN） | **fixed** | `2,4,6-trinitrotoluene` → `channel: opsin`；`2-ethyl-1-hexanol` → OPSIN 也解析出 |
| `parse`·CAS | **fixed→不支持** | `64-17-5` → `unsupported-cas`（原来 Java FileNotFoundException） |
| `parse`·seq | ok | `ACDEFG` → 6 残基肽，MW 640.672 |
| `parse`·image | **未实测** | 需要 OCR 模型预热（DECIMER 约 60 s），按限流要求未跑；代码路径未改 |
| `clean`·check / fix / filter | ok | 三种 action 均返回对应结构体检 |
| `draw`·mol | ok | 85 mm/300 dpi PNG，键长 415 px，留白 16.9% |
| `draw`·grid | ok | 3 分子联系表 |
| `draw`·rxn | ok | 反应页 SVG（矢量） |
| `draw`·mech | **fixed** | 无 arrows → `missing-arrows`；`["0,1,0.25"]` → `arrows_drawn: 1` |
| `draw`·3d | ok | ETKDGv3 + MMFF，mol 输出 |
| `props`·全字段 / fields | ok | 16 项描述符 / 指定字段 |
| `calc`·stoich / hrms / plate | ok | 配平 1:1:1:1 / calcd 文字 / 96 孔 wells |
| `compare`·sim / mcs / cluster / sar | ok | 4 种模式均返回 |
| `table`·matrix（含 filter/sort/out） | ok | 3 行、MW<100 过滤、CSV 落盘 |
| `table`·clean | ok | 去盐/中和 + InChIKey 去重 |
| `table`·fit | **fixed** | `ic50 1.28169`，`r2 0.999885`（数组与逗号串两种入参） |
| `db`·import | **fixed** | 5 条入库，重复导入 → `duplicates: 5` |
| `db`·get | **fixed** | 编号 → 分子；未知 → `not-found` |
| `db`·sub | ok | `c1ccccc1` → 3 条（含 matched_atoms） |
| `db`·sim | **fixed** | `channel: morgan-tanimoto`，带 `similarity` 分值 |
| `db`·dedupe | **fixed** | 带 input → 预演去重；不带 → 扫库并说明 UNIQUE 原因为何 removed 0 |
| `db`·list / stats / path / export / remove | ok | 5 条 / 统计 / 路径 / SDF 3722 B / 清空 |
| `ml`·train | **fixed** | 20 行、16 特征、`split: scaffold`、12 骨架 5 折 |
| `ml`·predict | **fixed** | 用 `name` 加载模型，20 条预测 + 训练集最近邻相似度 |
| `ml`·evaluate | **fixed** | 同一 CV、不落模型（原 `unknown-action`） |
| `ml`·list / describe | ok | 目录内模型列表 / meta（含 split、scaffolds） |
| `enum`·variant | ok | 2 个变体 |
| `enum`·library | **fixed** | 2 个结构，`incomplete: 2`、`formula/inchikey: null`（原来给 `C7H7*`） |
| `enum`·stereo / tautomer | ok | 2 个立体异构体 / 5 个互变异构体 |
| `retro`·search depth 1 / 2 | ok | 2 条断键 / 多步节点 |
| `retro`·templates | ok | 13 个模板 |
| `spectra`·nmr（predict） | ok | 乙醇 3 组氢 + 13C + IR + MS |
| `spectra`·ms / ir | ok | 精确质量与加合物 / 基团频段 |
| `spectra`·formula | **fixed** | `180.0634` → `C6H12O6`，0.07 ppm |
| `spectra`·compare | **fixed** | 3 峰全匹配，`coverage: 1.0`；不可读峰 → `bad-peaks` |
| `spectra`·nmr 文件路径 | **fixed→不支持** | `unsupported` + 原因 |
| `exam`·grade | ok | 3 份答案，正确/部分/正确，score 66.7 |
| `exam`·make | **fixed** | 2 个答案 → 断言集（原 `unknown-action`） |
| `exam`·report / rubric | ok | docx 37 KB / 8 种判定口径 |
| `office`·docx / pptx | ok | 57 KB / 45 KB，600 dpi PNG + 题注 |
| `office`·si-table（rows / db） | **fixed** | 2 行 / 5 行；无数据 → `no-rows` |
| `office`·imagePath | **fixed** | 用已有 PNG 插图（原来该参数被忽略） |
| `vendor`·probe / info / close | ok（close 修正） | 探测到 ChemDraw.exe；SDF 读 5 条；无实例时 `closed: false` |
| `vendor`·cdx-read / cdx-write | 诚实失败 | 缺文件 → `no-such-file`；写 → `vendor-save-failed` |
| `workspace`·get/set/add/… | 未触碰 | JS 侧，属 lead 范围 |

## 6. 复现与自测

```powershell
$py = "$env:LOCALAPPDATA\dsh-chem\runtime\Scripts\python.exe"
$eng = "C:\Users\<user>\.dsh\plugins\dsh-chem\engine\bin\chem.py"
# 引擎直调（引擎改动零等待生效）
& $py $eng db --json '{"op":"sim","query":"c1ccccc1O","limit":5}'
& $py $eng spectra --json '{"kind":"formula","input":180.0634}'
& $py $eng parse --json '{"source":"64-17-5"}'
# 走转发层（插件真实路径），75 个用例
node $env:TEMP\dsh-chem-be\dsh-chem-cases.mjs
```

最后一次全量结果：`--- 75/75 as expected`（引擎侧 `py_compile` 全通过；`node --check lib/index.js` → 0）。

## 7. 给 lead 的风险提示

1. **schema 新增参数需要重新挂载插件才生效**（`lib/index.js`）；引擎侧改动不用。新增形状是 `array<string>`（arrows）、`array<number>`（x/y/peaks）、`array<object>`（rows，照抄 `chem_workspace.molecules` 已验证形状）。宿主若拒收某个形状，表现是**整个 apply 回滚、16 个工具全消失**——这是本项目已知的失败模式，重挂后请先确认工具数与面板仍正常。
2. `chem_ml` 的 `predict` 现在要求 `name`（train 返回的 `data.model`）。旧行为是拿 `rf` 当模型名去加载，实际不可用，所以这是修而不是退。
3. `chem_db op=dedupe` 不带 input 时 removed 通常是 0：表上 `inchikey` UNIQUE，这不是漏做去重，返回里写明了原因。
4. `chem_spectra kind=nmr` 仍然只做规则估算；真正的谱图文件请求会返回 `unsupported`，面板若把「读谱」当入口需要前端改文案（不在本次范围）。

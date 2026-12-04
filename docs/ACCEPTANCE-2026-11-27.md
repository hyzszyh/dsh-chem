# dsh-chem 接收情况核查（2026-11-27）

> 判据：不看 README 怎么写，只看「装进来了没有 / 跑不跑得动 / 算得对不对 / 交付链通不通」。
> 所有结论后附命令或实测数值；事实、解释、推测分开写。
> 核查者：agent 会话 session-2881752b；环境：DSH 0.2.0-rc.2 Desktop，Windows。

## 摘要

插件**已被宿主正常接收并在运行**：16 个工具全部注册、桥在 37373 监听、引擎随叫随到、单次调用约 220 ms。
化学数值**可信**：抽查的分子式、精确质量、logP、TPSA 与 RDKit 直算逐位一致，配平与投料算术可复算。

问题不在「能不能装」，在「声明与实现对不上」：16 个工具里 **6 个主路径全通、6 个部分可用、3 个按声明的用法基本不可用**
（`chem_db`、`chem_ml`、`chem_spectra`），另有 1 个（`chem_vendor`）受限但失败诚实。
根因是同一类：**JS 工具层的参数名与 Python 引擎的参数名不是一套**，只有 `chem_vendor`、`chem_office` 写了适配层。

按「能不能放心用」给结论：**做结构图、算性质、配平投料、批量表、枚举、逆合成、判作业——可以放心用；
查本地库、建 QSAR、反推分子式、出 SI 三线表、按工具说明画机理——不要用，现在会给出错的结果或直接失败。**

## 一、分层判定

| 层 | 判定 | 依据 |
|---|---|---|
| 加载与注册 | **通过** | `profiles/desktop/package.json` 有 `dsh-chem: link:` 且 `bundles` 含 `dsh-chem`；本会话 16 个 `chem_*` 工具可见 |
| 运行时与引擎 | **通过** | venv Python 3.13.5 + RDKit 2026.09.1；`selfcheck` 4/4；`probe` 5.2 s 返回全部包版本 |
| 面板与桥 | **通过（未目视）** | `/health` `{ok:true,plugin:"dsh-chem",caps:["qchem-cors"]}`；`/diag` 报 `client_mounted=2026-11-26T14:45:12.437Z`，五步 `inject:queued/settings:ok/type:ok/pane:ok/qchem-tab:1` |
| 工具可用性 | **部分通过** | 16 个工具，声明模式实测矩阵见 §三 |
| 化学正确性 | **通过** | 抽查值与 RDKit 直算一致，见 §四 |
| 交付链路 | **部分通过** | docx/pptx 可用；SI 三线表、.cdx、OLE 对象不可用（后者是机器限制，失败诚实） |
| 文档一致性 | **不通过** | README / 工具描述 / ROADMAP 有 8 处描述超前于实现（另 1 条技能描述已过时），见 §六 |

补充：这不是它第一次被「接收」。PATCH.md 记了两次真事故，都已修复并有 git 提交：
2026-11-21 `chem_workspace` 参数写成原始 JSON Schema，`defineTool` 抛 `JsonSchemaError`，15 个工具连同桥一起回滚（`fiberPhase=failed`，改完还需 disable/enable 才生效）；
2026-11-22 右栏正文空白，三个独立原因（顶层 `const` 撞名、正文槽位用错 `ctx`、`h` 未定义）。当前两处都已稳定。

## 二、加载与注册（证据）

```
profiles/desktop/package.json : "dsh-chem": "link:C:/Users/<user>/.dsh/plugins/dsh-chem"
                                bundles 含 "dsh-chem"（package.json 第 56 行）
GET 127.0.0.1:37373/health   : {"ok":true,"plugin":"dsh-chem","caps":["qchem-cors"]}
GET 127.0.0.1:37373/diag     : engine.ok=true, canvas rev 13 / 12 atoms（核查时）, artifacts.exists=true
GET 127.0.0.1:37373/state    : 725 B   （packages、tools、client_report）
GET 127.0.0.1:37373/canvas   : 6313 B
GET 127.0.0.1:37373/editor   : 6028 B（面板 HTML）
```

- 端口 37374–37376 全部拒绝连接 → 11-22 修掉的「桥实例泄漏」没有复发（只绑一个端口）。
- `plugins/dsh-chem/data` 是指向 `%LOCALAPPDATA%\dsh-chem` 的 junction → 运行时数据没有散落到 `~/.dsh` 顶层。
- 插件目录是独立 git 仓库：15 次提交（最后一次 2026-11-22）、83 个跟踪文件、`git status` 干净。
- 单次工具调用实测 234 / 216 / 210 ms（三次 `props --json '{"smiles":"CCO"}'`）——每次起一个 Python 子进程，这个延迟可以接受。

## 三、16 个工具实测矩阵

「声明」列取自工具参数表；「实测」列是可复现的调用结果。

| 工具 | 声明模式 | 实测 | 判定 |
|---|---|---|---|
| `chem_parse` | 名称 / 图片 / 序列 | 「阿司匹林」→ C9H8O4、`BSYNRYMUTXBXSQ`；自绘 PNG → 三引擎同票 C9H8O4；Ala-Gly-Ser → C8H15N3O5 233.224 | 部分 |
| ↳ 名称（词典外） | 名称 | 「propan-2-one」「imatinib」→ `unresolved-name`，附 OPSIN `FileNotFoundException` | **不可用** |
| ↳ CAS 号 | 名称/CAS 号 | 「50-78-2」→ `unresolved-name`（没有 CAS 解析器） | **不可用** |
| ↳ network | 未声明 | 硬传 `network=true` 时能查到 PubChem（imatinib → C29H31N7O，InChIKey 正确） | 隐通道 |
| `chem_clean` | check / fix / filter | 乙酸钠 → `disconnected` 警告；未标构型 → 2 个手性中心告警；`fix` → 去盐+中和成乙酸；对苯醌 → PAINS/BRENK/NIH/ZINC 5 条命中 | 通过 |
| `chem_draw` | mol / rxn / mech / grid | 85 mm@300 dpi → 1004×723 px、40 756 B、minBondPx 8；PDF 2 500 B 真矢量；反应式 68 446 B；联系表 4 分子 92 559 B | 通过 |
| ↳ mech | 机理箭头 | 反应 SMILES → `MolError`；真实入参是 molblock + `arrows`，两者都没在参数表里 | **不可用** |
| ↳ 3d | 未声明 | `view=3d` 透传可用：21 原子、MMFF 20.8331 kcal/mol | 隐通道 |
| ↳ 不传 out | — | 返回字节数与统计，但 `path:null`，不落盘 | 使用陷阱 |
| `chem_props` | 全套描述符 | 阿司匹林 C9H8O4 / MW 180.159 / exact 180.042259 / logP 1.3101 / TPSA 63.6 | 通过 |
| `chem_calc` | stoich / hrms / plate | 酯化 10 mmol：乙酸 600.52 + 乙醇 460.69 mg → 乙酸乙酯 881.06 mg，85% → 748.901 mg；燃烧式系数 1,2,1,2、O2 639.96 mg；HRMS [M+H]+ 181.0495 | 通过 |
| ↳ plate | 96 孔板加样表 | 实为单列 8 点稀释（100→0.78 µM），不是 96 孔排布；参数可透传（200 / 3 倍 / 4 点实测正确） | 口径夸大 |
| `chem_compare` | sim / mcs / cluster / sar | 阿司匹林 vs 对乙酰氨基酚 Tanimoto 0.2222；MCS 9 原子 9 键；6 分子在 0.4 截断下 6 簇（苯–苯酚 0.2727，判分正确）；SAR 带 Δ 值排序 | 通过 |
| `chem_table` | matrix / clean / fit | 4 分子按 `MW<200 and HBD<=2` 过滤剩 3；clean 去重 + 剔除坏结构 | 通过 |
| ↳ fit | IC50 四参数拟合 | 需要 `x`/`y`，工具只暴露 `smilesList` → `missing-input` | **不可用** |
| `chem_db` | import / get / sub / sim / dedupe | `op=sub`+`query` 可用（苯酚骨架命中 3 条）；`op=sim` **静默按子结构检索**（返回 1 条）；`op=import` 回空 filter（0 条）；`op=get` → `bad-query`（把编号当 SMILES 解析）；`op=dedupe` **原样返回全库 5 条**，没做任何去重 | **失败** |
| `chem_ml` | train / predict / evaluate | 按声明（data+target）→ `no-data`；按引擎口径（path+labelColumn）可训：20 行、16 特征、CV R² 0.5366 | **失败** |
| `chem_enum` | variant / stereo / library / tautomer | 2 个手性中心 → 4 个异构体；苯环 1 位 3 个取代 → 3 个结构；乙酰丙酮 → 5 个互变异构体 | 通过 |
| `chem_retro` | 单步 / 多步 | 阿司匹林 → 乙酸 + 水杨酸（两个前体 InChIKey 正确）；扑热息痛 → 乙酸 + 4-氨基酚；depth 2 附「可能漏解」警告 | 通过 |
| `chem_spectra` | nmr / ms / formula | `nmr`+smiles 可用：乙醇 3 组氢（0.9 t / 3.6 m / 2.5 br s）、13C 区间、IR、[M+H]+ 47.0491 | 部分 |
| ↳ formula | 精确质量 → 分子式 | `input=180.0423` 被忽略 → `missing-input 需要 smiles` | **不可用** |
| ↳ compare | 观测峰比对 | 需要 `action=compare`+`peaks`，均未暴露 | **不可用** |
| `chem_exam` | grade / make | 3 份答案 → 正确 / 骨架部分相同 53% / 正确，score 66.7；`rubric` 给 8 种判定口径 | 部分 |
| ↳ make | 按模板出题 | `unknown-action: make`（引擎只有 grade/report/rubric） | **不可用** |
| `chem_office` | docx / pptx / si-table | docx 103 638 B（600 dpi PNG + 题注，`embeddedOle:false` 有警告）；pptx 78 758 B / 1 页 | 通过 |
| ↳ si-table | SI 三线表 | 需要 `rows`/`db`，工具只给 `smiles` → `no-rows` | **不可用** |
| `chem_vendor` | cdx-read / cdx-write / preview / probe / close | `probe` 找到 ChemDraw.exe、报 `cdx: needs-vendor`；`cdx-write` → `vendor-save-failed`（SaveAs 静默空操作），失败信息诚实 | 边界合格 |
| `chem_workspace` | get / set / add / clear / handoff / status / history / rollback | status rev15/4 分子；get 4 个 SMILES；add → rev16/5 分子；history 12 版；rollback rev15 → rev17、38 原子 | 通过 |

计数：**通过 6**（clean / props / compare / enum / retro / workspace）、**部分 6**（parse / draw / calc / table / exam / office）、
**失败 3**（db / ml / spectra）、**边界合格 1**（vendor）。

## 四、化学正确性（独立核验）

同一批分子用 venv 里的 RDKit 直接算一遍，与工具输出对照：

| 分子 | 工具 | RDKit 直算 | 差 |
|---|---|---|---|
| 阿司匹林 | C9H8O4 / 180.159 / 180.042259 / logP 1.3101 / TPSA 63.6 | 完全相同 | 0 |
| 对乙酰氨基酚 | C8H9NO2 / 151.165 / 151.063329 / 1.3506 / 49.33 | 完全相同 | 0 |
| 咖啡因 | C8H10N4O2 / 194.194 / 194.080376 / −1.0293 / 61.82 | 完全相同 | 0 |
| 乙醇 | C2H6O / 46.069 / 46.041865 | 完全相同 | 0 |

配平与投料可复算：60.052×10 = 600.52 mg、46.069×10 = 460.69 mg、88.106×10 = 881.06 mg、×0.85 = 748.901 mg；
CH4 16.043×10 = 160.43 mg、O2 31.998×20 = 639.96 mg，反应物总量 800.39 mg = 产物 440.09 + 360.30 mg。
HRMS 181.0495 = 180.042259 + 1.007276。全部对得上。

三点需要知道的口径：

1. **HBA 两处不一致**。`chem_props` 走 SMILES：阿司匹林 HBA=3；面板 `analyze` 走带显式氢的 molblock：同一分子 HBA=4。
   实测 RDKit `CalcNumHBA` 在 `removeHs=True/False` 下分别给 3 / 4。咖啡因同理（3，而 PubChem 记 6）。
   这不是算错，是**定义与输入形态都没标注**；做 Lipinski 五规则时会得到两个答案。
2. **logP 是 Crippen 计算值**，不是实验值。咖啡因 Crippen −1.03、实验约 −0.07；用于排序可以，用于申报不行。
3. **NMR 是规则估算**（输出自带 ±0.3 ppm 与 13C 区间警告），乙醇 CH2 的峰给 `m` 而不是 `q` —— 多重性不含偶合分析。

## 五、交付链路

- **Word**：`chem_office target=docx` → 103 638 B，内嵌 600 dpi PNG 一张、题注「图 1 结构式」，无数据表、无可编辑对象。
  用 python-docx 复核：2 个段落、1 个 inline shape、0 个表格 —— 是「图 + 题注」，不是「结构报告」。
- **PPT**：1 页 1 图 78 758 B，可用。
- **SI 三线表**：按工具参数不可用（见 §三）；引擎本身支持 `rows`/`db`，是入口没接上。
- **ChemDraw**：`probe` 只做 `GetActiveObject`，不启动实例；因此「ChemDraw 通道正常」这句只在**已经开着 ChemDraw** 时成立。
  `.cdx` 写入在本机失败（SaveAs 静默空操作），失败码 `vendor-save-failed`，hint 正确；`.cdx` 读取没有样本，未验证。
  `chemdraw_tool/adapters/cd_com.py` 里 `Dispatch` 是兜底路径，会拉起一个不可见实例 —— 本次未触发。
- **面板**：`/edit` 用 molblock 调 `analyze` 成功（21 原子、C9H8O4、180.159、词典命中「阿司匹林/乙酰水杨酸」），
  说明面板→桥→引擎这条链是通的。用错参数（传 `smiles` 不传 `mol`）时返回 `E06 读不出这个 molblock`，错误码清晰。

## 六、文档承诺 vs 实际表现

| 位置 | 写的 | 实际 |
|---|---|---|
| README 工具表 `chem_vendor` | CDXML 读写 / 合并 / 拆分 | 只有 probe/info/read/write/preview/close；没有 CDXML 动作，没有合并/拆分 |
| README 工具表 `chem_db` | 导入 / 子结构 / 相似 / 区间检索 / 导出 | 只有子结构可用；`sim` 静默按子结构跑；其余不可达 |
| 工具描述 `chem_ml` | 骨架切分交叉验证（「骨架切分不给面子」） | 引擎用 `KFold(shuffle=True)` 随机切分，不是骨架切分 |
| README 工具表 `chem_spectra` | 1H/13C/IR/MS 估算 + 观测峰比对 | 只有 `predict` 可达；比对与分子式反推不可达 |
| 工具描述 `chem_exam` | 按模板出题变体 | 引擎无 `make` |
| 工具描述 `chem_office` | SI 三线表 | 需要 `rows`/`db`，未暴露 |
| ROADMAP F3 | 「全库搜 `chem_edit` 无悬空引用」 | `vendor.py` 里还有 7 处（`probe` 的 formats 表、5 条 hint、未知动作提示） |
| `/diag` 的 `tools` | 与「16 个工具」口径 | 只列 15 个（`chem_workspace` 不转发 Python，未进该数组） |

技能文档（`chem-draw-tool`）里「MolVec 对工具自绘的 PNG 会崩」这条已不成立：本次 RDKit 自绘 85 mm PNG 三引擎同票，molvec 2.0 s 就给出正确答案。

## 七、根因（解释，不是新事实）

三个不可用工具和三个部分可用工具，坏法高度一致：**JS 层声明的参数名，Python 引擎不认**。

| 工具 | JS 发 | 引擎读 | 位置 |
|---|---|---|---|
| `chem_db` | `op` / `input` | `action` / `text`、`path` | `db.py:288` |
| `chem_ml` | `data` / `target` | `path` / `labelColumn` | `ml.py:47-57` |
| `chem_spectra` | `kind` / `input` | `action` / `smiles`、`peaks` | `spectra.py:267` |
| `chem_office` si-table | `smiles` | `rows`、`db` | `office.py:88` |
| `chem_draw` mech | `smiles` | molblock + `arrows` | `draw.py:405` |
| `chem_table` fit | `smilesList` | `x`、`y` | `table.py:143` |

`vendor.py:362-376` 有一段现成的适配层，注释写着「工具面说 `do`，下面的处理器比它更老、只会说 `action`」——
说明作者知道这一类错，但只修了 `vendor` 和 `office` 两处。另外未声明的参数会被原样透传（`network`、`view=3d`、
`action=add`、`startConc` 都实测生效），所以这些工具的底层能力是好的，缺的是入口对不上号。

`chem_parse` 的 OPSIN 是另一个独立 bug：`parse.py:147` 用 `subprocess.run([..., "-o", "smi", text])` 把名称当**文件名**传给 jar，
必然 `FileNotFoundException`；同名命令改用 stdin 喂进去就能正常解析（实测 `propan-2-one` → `CC(C)=O`）。
一行改动可修，代价是所有词典外的系统命名现在全废。

## 八、边界与失效前提

**什么时候它一定帮不上忙：**

- 名称不在内置教学词典里（121 个不同名称 / 149 条含重复）；词典外的系统命名走 OPSIN 现在必失败；CAS 号一律不认。
- 图片不是干净的结构式（手绘、扫描、带反应箭头、多组分）：只返回一个 best，`contested` / `needs_confirmation` 为真时必须人工核对。
- 逆合成只给 13 条教学模板的单步断键，不代表可采购路线；深度 2 是启发式，40 个节点上限。
- NMR 是规则估算，不能当计算结果引用；MS 只给精确质量与常见加合物/中性丢失，没有谱库。
- `chem_ml` 少于 6 行直接拒绝；用随机 K 折，骨架外推不可信。
- Word/PPT 里是 600 dpi 位图，不是可双击编辑的 ChemDraw 对象（本机无 MS Word、无 ChemDraw OLE ProgID）。
- 批量：未测 300 分子级吞吐；OCR 首调用 49 s，不要放进循环。

**隐藏依赖（装的时候没写进 README）：**

图片识别与 OPSIN 依赖 `%LOCALAPPDATA%\chem-draw-tool\engines`，共约 4.15 GB：
DECIMER 1 770.9 MB、MolScribe 2 363.7 MB、MolVec 1.2 MB、OPSIN 13.7 MB。
它们**不在**插件的 venv（`%LOCALAPPDATA%\dsh-chem\runtime`）里。删掉 `chem-draw-tool` 目录，图片与命名两条路一起坏。

## 九、上手成本与常见误用

1. **画图必须传 `out`**，否则 `path:null`，拿不到文件。
2. **配平把每个物种写一次**。同一物种写两遍（如 `O=O.O=O`）会被判「多个线性无关的解」——这其实是重复列导致的，不是化学歧义。
3. **`yieldPercent` 只作用于产物行里的第一个**（`yield_basis: first product written`），产物顺序会改答案。
4. **`op=sim` 不要用**：它现在返回的是子结构命中，会把「同骨架」当「同活性」。
5. **盐/溶剂化物先 `chem_clean action=fix`**，否则分子式、MW 全带上钠。
6. **名称优先给中文通用名或词典里的英文名**；不在词典又想离线解析，目前没有路。
7. **画布冲突是后写者赢**：面板与 agent 同时改，需要 `history` + `rollback` 找回。
8. **`chem_office` 只写图不写表**，报告正文要自己用 docx 工具补。

## 十、它替不掉的人工判断

- 路线可行性（试剂能不能买到、保护基、选择性、后处理）——模板断键≠可执行路线。
- 立体化学与构象能量：MMFF 是力场，不是 DFT；面板「能量计算」页能打开，真算一次能量本机未验证（需 WSL/ORCA）。
- 谱图归属：规则估算只适合「这个结构能不能解释我测到的峰」的粗筛。
- 文档成品：docx/pptx 只是把图放进去，排版、编号、期刊格式仍要人工/文档插件。
- 任何「相似度 → 活性」的推论：现在 `chem_db sim` 给的是子结构结果，`chem_ml` 是随机 K 折，两个都不能当证据。

## 十一、未验证项

1. **面板目视**：只有 `/diag` 的挂载证据，没有截图（避免截取用户桌面内容）。
2. **ChemDraw 真读写**：需要已运行的 ChemDraw 实例；启动会弹窗，本次按窗口规矩未做。
3. **`.cdx` 读取**：无样本文件。
4. **qchem 能量页**：WSL/ORCA 环境不满足，历史记录也标为未跑。
5. **大批量**（300 分子）与并发压力：未测。
6. **OCR 对手绘/低质量图**：只测了 RDKit 自绘图（干净输入），不代表真实拍照场景。

## 十二、修复顺序建议

**P0（会给出错误结论，必须先修）**

1. `chem_db`：JS 层把 `op` 映射到 `action`、`input` 映射到 `text`/`path`；`sim` 必须传 `mode=similarity`；`dedupe` 要么实现要么删。
2. `chem_ml`：`data`→`path`、`target`→`labelColumn`；把 `KFold` 换成 `ScaffoldSplitter`，或把描述改成「随机 K 折」。
3. `chem_spectra`：`kind`→`action`；补 `formula`（精确质量反推）与 `compare`（`peaks`）两个入口。

**P1（声明与实现对齐）**

4. `chem_office si-table`、`chem_exam make`、`chem_draw mech`、`chem_table fit`：各补入口或从参数表删掉。
5. `chem_parse`：OPSIN 改 stdin；补 CAS 解析；把 `network` 写进参数表。
6. `chem_draw`：不传 `out` 时落到 `artifacts/draw/` 并回路径。

**P2（口径与文档）**

7. README 的 `chem_vendor`/`chem_db`/`chem_spectra` 三行与工具描述 `chem_ml` 改成实际能力；ROADMAP F3 改回未完成。
8. HBA/HBD 统一并标注定义；`/diag` 的 tools 数组补 `chem_workspace`。

## 复核命令（可重跑）

```powershell
$v='C:\Users\<user>\AppData\Local\dsh-chem\runtime\Scripts\python.exe'
$p='C:\Users\<user>\.dsh\plugins\dsh-chem'
& $v "$p\engine\bin\chem.py" selfcheck          # 4 项断言
Invoke-RestMethod 'http://127.0.0.1:37373/diag' # 引擎/画布/产物/客户端
# 工具层端到端：按参数表逐条调 chem_*（本报告的 §三 就是这张表）
```

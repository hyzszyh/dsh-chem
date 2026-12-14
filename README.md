# dsh-chem：让 AI 准确读懂你画的有机分子

**DSH 化学绘图插件**：在侧栏手绘结构，或导入 RDKit SMILES，再把明确的分子结构直接发送给 AI 对话。配套 17 个本机化学工具，可计算性质、配平反应、绘制投稿图、批改结构答案，并给出**经回读校验的英文 IUPAC 名与中文系统名**。

AI 能描述一张结构图，却未必能准确读准每个原子、键和立体化学。ChemDraw、KingDraw 等绘图软件与现代 AI agent 的联动也不足：导出的图片仍要经过识别，复制文本又可能丢掉结构信息。给 AI 一张截图，结果取决于图片识别模型；自己转写 SMILES，则容易漏掉手性中心、电荷或片段连接。

dsh-chem 把这一步变成确定的结构输入：你在 DSH 内画好分子，或从 ChemDraw、文献和数据库复制 SMILES 并导入，再点「发送到对话」。AI 收到的是 RDKit 可解析的结构字符串，而不是一张需要猜读的图片。发送前可用「分析」检查手绘结果。

- **适合**：化学学生、有机化学与药物化学学习者、实验室研究人员，以及需要让 AI 处理明确分子结构的 DSH 用户。
- **输入方式**：面板手绘、SMILES 导入；名称与图片识别作为辅助途径，结果需核对。
- **计算与输出**：分子式、分子量、精确质量、logP、TPSA、反应配平、投料与产率、HRMS、NMR/IR 估算、投稿图与 Office 文档。
- **命名**：结构出英文 IUPAC 名与中文系统名，名称读回结构，出名字自动回读校验。中文按中国化学会现行规范（取代基字母序、位号插入母体名），可切到 1980 教材口径。
- **运行方式**：DSH 插件 + 右侧化学面板 + 本机 Python（RDKit 2026.09）。默认离线运行，只有显式启用 PubChem 查询时才联网。

![化学面板](docs/images/panel-structure.png)

## 怎样把结构交给 AI

### 方式一：在 DSH 里手绘

1. 打开右栏「化学绘图」，用元素、键和环工具画出结构。
2. 需要时用「分析」检查价键和结构问题。
3. 点「发送到对话」。AI 通过 `chem_workspace` 读取画布中的结构，后续可以直接询问这个分子的性质、反应或命名。

### 方式二：导入 RDKit SMILES

1. 从 ChemDraw、文献或分子数据库复制 RDKit 可解析的 SMILES。
2. 在面板中导入，确认元素、键型、电荷和立体化学显示正确。
3. 点「发送到对话」，或让 agent 用 `chem_workspace(action="set")` 写入画布。

这种方式适合异构体、混合物和复杂骨架：字符串保留的信息比截图更完整，也不依赖 AI 看图。SMILES 本身有歧义时，先导入检查，再交给对话。

### 图片识别：辅助，不替你确认

插件也支持名称和截图识别，会比较本机 molvec、DECIMER 及可选 MolScribe 的候选结果，并返回置信度。图片模糊、空间构型复杂或识别引擎缺失时，结果会标明限制。涉及精确结构时，以手绘或 SMILES 输入为准。

## 安装

### 1. 安装插件

在插件目录中运行：

```bash
dsh plugin --profile desktop add link:<本目录绝对路径>
```

接线在 DSH 启动时读取，完成后重启 DSH。面板资源通过本地服务加载，不使用打包步骤。

### 兼容性

0.5.0 面向 DSH 0.3.0-rc.1 与 0.3.0-rc.2：`package.json` 用 `engines.dsh: "^0.3.0-rc.1"` 声明版本区间（宿主存在 `engines.dsh` 时以它为准，忽略 peer 范围），`dsh.compatibility.dshReleases` 只是给人看的实测记录。低于 0.3.0 的宿主会拒绝加载本版本，因为工具注册改用 0.3.x 的接口；需要留在 0.2.x 请用 0.4.0。

主要变化：移除 `register(definition, { when })`（0.2.3-alpha.2 起已删除，17 个工具改为常驻）；面板页签不再自带 `inject`，会话标识改读槽位 standard props 提供的 `sessionId`。

### 2. 安装 Python 依赖

```bat
python -m venv %LOCALAPPDATA%\dsh-chem\runtime
%LOCALAPPDATA%\dsh-chem\runtime\Scripts\python.exe -m pip install ^
  rdkit numpy pandas scikit-learn scipy pillow pymupdf python-docx openpyxl rdchiral ^
  openclatura nispo py2opsin
```

命名功能另有两项要求：`openclatura`（结构 → 英文名）、`nispo`（第二意见，无 Java 依赖）；名称转结构需要 Java 11+ 与 OPSIN，`py2opsin` 包内自带 jar，只要 `java` 在 `PATH` 上即可。缺任一引擎时，对应方向会明确报不可用，其余功能不受影响。

插件默认使用上述解释器。如需指定其他位置，可将 `DSH_CHEM_PYTHON` 设为 `python.exe` 的路径，或在 `%LOCALAPPDATA%\dsh-chem\runtime.json` 的 `venv` 字段中填写路径。

截图识别会另外使用本机的 molvec、DECIMER 等引擎。未安装时，相关操作会返回明确的不可用原因。

### 3. 检查

重启后，在右栏找到「化学绘图」页签，或在「设置 → 化学绘图」中打开面板。也可以运行文末的自检命令确认引擎状态。

## 面板使用

面板默认宽度约 380 px，支持在窄栏中使用。

| 区域 | 内容 |
|---|---|
| 顶栏 | 当前结构的名称、分子式、原子数、分子量和检查结果；右侧为「发送到对话」与更多菜单 |
| 画布 | 点击、拖动、框选；滚轮缩放，中键或空格拖动平移，双击空白处适应窗口 |
| 工具栏 | 选择、键、环、元素、文字、删除；元素和环带有二级选择条 |
| 动作条 | 导入结构、分析、导出、所有功能 |
| 更多菜单 | 全屏、历史版本、产物、能量计算、帮助与快捷键、清空、刷新连接 |

常用操作：

- 右键点击原子可修改元素或氢原子数；右键点击键可修改键型、设为楔形或虚线，也可删除。
- 已满价原子上添加键会被拒绝，并说明原因。
- `Ctrl+K` 搜索全部功能，`Ctrl+Enter` 发送到对话，`Ctrl+Z` 撤销，`Ctrl+L` 重新排版，`+ / − / 0` 缩放。

面板与对话共用 `canvas.json`。`chem_workspace` 的 `get` 读取画布，`set` 替换内容，`add` 追加结构。绘图工具生成的图会进入「产物」，面板中的结构也可以发送到对话。

![所有功能](docs/images/panel-all.png)

## 命名：给结构一个能被复核的名字

命名分四段：认出母体与官能团、比较谁当母体、比较从哪头编号、把名字拼回去。
教材把第二段拆散在每类化合物里各讲一遍，第四段几乎没有；代码必须写成通用函数，
所以它不漏。dsh-chem 按同一套分工实现，**英文和中文是两套独立的装配代码**：

```text
nomen_skeleton.py   结构分析：分子 → 中性骨架（语义键 + 位号，没有词）
nomen_en.py         英文装配：自带英文词表与英文构词规则
nomen_zh.py         中文装配：自带中文词表与中国化学会 2017 构词规则
```

两边只共用第一层——那是在比较分子，与语言无关。改中文不会碰到英文，反之亦然。

```text
chem_name(action="zh", smiles="CC(C)O")             # 丙烷-2-醇
chem_name(action="en", smiles="CC(C)O")             # propan-2-ol
chem_name(action="read", name="spiro[4.5]decane")   # 名称 → 结构
chem_name(action="why", smiles="CCO")               # 母体/编号/取代基逐段依据 + Blue Book 条款
chem_name(action="check", name="2-methylpentane", smiles="CCC(C)CC")
```

`action="check"` 给出的是判定而不是意见：把名字解析回结构，与给定结构比 InChIKey，
全等才算对。上面那条会返回 `match: false`——2-甲基戊烷不是这个结构。

中文按**现行规范**（中国化学会《有机化合物命名原则 2017》）：取代基按英文字母序、
位号写进母体名、复杂取代基用 双/三 加括号。1980 那一套（次序规则、`2-丁醇`、`氧代`）
没有实现，两套混在一份代码里容易给出既不是 2017 也不是 1980 的名字。

三组已核对的 2017 实例（出自《大学化学》2020, 35(7):130-141）：

| 结构 | 2017 中文名 | 1980 写法 |
|---|---|---|
| 3-ethyl-4-methylhexane | 3-乙基-4-甲基己烷 | 3-甲基-4-乙基己烷 |
| 3-ethyl-2,5-dimethylhexane | 3-乙基-2,5-二甲基己烷 | 2,5-二甲基-3-乙基己烷 |
| 5-ethyl-3,7-dimethylundecane | 5-乙基-3,7-二甲基十一烷 | 3,7-二甲基-5-乙基十一烷 |

写出去的英文名一律带回读状态：`verified` / `mismatch` / `unparsable` /
`opsin-unavailable`。规范来源、引擎对比、覆盖边界与扩展方式见
[docs/NOMENCLATURE.md](docs/NOMENCLATURE.md)。

## 工具

| 工具 | 用途 |
|---|---|
| `chem_parse` | 将名称、图片或序列转换为结构；图片识别会比较本机引擎的候选结果 |
| `chem_name` | 结构出英文 IUPAC 名与中文系统名，名称读回结构，逐段解释命名依据，回读校验 |
| `chem_clean` | 检查价键、芳香性、电荷等结构问题，支持规范化与药化结构警示 |
| `chem_draw` | 绘制分子、反应式、机理箭头、联系表和 3D 构象，导出 PNG、SVG、PDF、TIFF 或 EPS |
| `chem_props` | 计算分子式、精确质量、分子量、logP、TPSA、QED 等性质 |
| `chem_calc` | 配平反应，计算投料质量和产率，生成 HRMS 文本、96 孔板加样表与稀释序列 |
| `chem_compare` | 比较相似性、共同骨架，进行聚类并生成 SAR 表 |
| `chem_table` | 批量生成描述符表，清洗数据，拟合 IC50 四参数曲线 |
| `chem_db` | 管理本地 SQLite 分子库，支持导入、子结构检索、相似检索和去重 |
| `chem_ml` | 用分子描述符训练预测模型，按 Murcko 骨架交叉验证后预测新分子 |
| `chem_enum` | 枚举同系列变体、立体异构体、组合库和互变异构体 |
| `chem_retro` | 根据本地模板给出单步断键前体，也可尝试两步搜索 |
| `chem_spectra` | 估算 NMR 和 IR，计算质谱，核对观测峰，由精确质量推断分子式 |
| `chem_exam` | 批改结构、数值和名称答案，生成断言集、判定口径与 Word 报告 |
| `chem_office` | 将结构图或 SI 三线表写入 Word、PPT 或表格 |
| `chem_vendor` | 读取 CDX、检测 ChemDraw 安装并生成预览，支持本地 CDXML 等格式 |
| `chem_workspace` | 读取、替换或追加面板画布，也可处理用户发送的结构和历史版本 |

前 16 个工具由 `engine/bin/chem.py` 执行。`chem_workspace` 直接读写 `%LOCALAPPDATA%\dsh-chem\editor\canvas.json`，仅在 SMILES 与二维坐标转换时调用引擎。

### 工具常驻（0.5.0 起）

17 个化学工具的完整定义约占 3.4k token，随每个请求注入工具面。

0.2.x 时代曾尝试用 `register(definition, { when })` 做成「先调 `chem_tools` 开闸、其余工具按需出现」，但该 API 在 DSH 0.2.3-alpha.2 被移除（`docs/upgrade-guide/v0.2.3-alpha.2/tool-registry-roots`），替代品 `AgentToolRegistry` 只以 `type` 导出、插件无法自行构造，宿主也没有给第三方插件「按 Agent 隐藏工具」的公开接口。因此 0.5.0 起**全部工具常驻**：

- 直接调用 `chem_*` 即可，不需要先开闸；
- `chem_tools(action="list")` 仍然给出 17 个工具的名字与一句话用途；
- `chem_tools(action="enable")` 保留为幂等确认，旧提示词与技能里「先开闸」的写法不会报错。

要按会话省 token，请在 agent 预设里做工具过滤，而不是指望插件侧开关。

## 目录

```text
lib/         工具注册、引擎桥、面板桥、画布编解码和客户端接线
web/         面板前端（无构建的 ES Module）
engine/      Python 入口与化学计算模块
docs/        界面规范、路线图和历史记录
```

`data` 指向 `%LOCALAPPDATA%\dsh-chem`，保存虚拟环境、分子库、模型、画布和产物。重装插件不会删除这些数据。画布和交接文件位于 `editor/canvas.json` 与 `editor/handoff.json`，生成文件位于 `artifacts/`。

## 功能边界

- CDX 二进制写入和 ChemDraw OLE 依赖本机 ChemDraw 接口。接口不可用时返回 `needs-vendor` 或 `vendor-save-failed`；CDXML 使用本地解析。
- NMR 为规则估算，结果会标注估算值；不读取原始 FID 文件，也不进行寻峰积分。
- 逆合成使用本地模板库，结果仅供断键参考。
- 命名覆盖链、环、桥环、螺环、稠环、常见官能团与保留名；聚合物、配位化合物与部分天然产物会返回 `naming-failed`，不猜。中文词表缺词时整名不给，`pending` 列出缺哪个词。
- 中文规范条文来自同行评议文献而非原书逐字核对（该书无合法免费全文），差异点与待核项列在 `docs/NOMENCLATURE.md`。
- 未安装 CAS 本地库时不解析 CAS 号；显式启用 `network=true` 时可通过 PubChem 查询。
- 缺少 Python 依赖时，工具会返回失败原因和所需安装的包。

## 自检

在插件目录运行：

```bash
node --check lib/index.js
python engine/bin/chem.py probe
python engine/bin/chem.py selfcheck
```

请将 `python` 替换为已安装依赖的虚拟环境解释器。

## 许可

MIT，见 [LICENSE](LICENSE)。`docs/` 中保留的是开发过程记录，目录结构以本 README 为准。

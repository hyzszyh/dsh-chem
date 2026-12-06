# dsh-chem —— 化学绘图与计算插件

把本机的化学计算与绘图接到 agent 手上：说人话，拿回来的是能直接交的图、表和文件。
**全程离线**，只有一个本机 Python 运行时。

- **形态**：DSH 插件（16 个工具）+ 右栏化学面板 + Python 引擎（RDKit 2026.09）
- **面板**：画结构、贴名字/SMILES、识别截图、看性质、出投稿图、把结构一键送进对话
- **运行时**：独立 venv（`%LOCALAPPDATA%\dsh-chem\runtime`），装一次，之后不联网

![化学面板](docs/images/panel-structure.png)

## 装（两件事：接线 + 运行时）

### 1. 接线

```bash
dsh plugin --profile desktop add link:<本目录绝对路径>
```

插件接线只在 DSH 启动时读取，接完**重启一次 DSH**（之后再改插件本身都不需要重启，
面板会自己热更新）。

### 2. 运行时（独立 venv，装一次）

```bat
python -m venv %LOCALAPPDATA%\dsh-chem\runtime
%LOCALAPPDATA%\dsh-chem\runtime\Scripts\python.exe -m pip install ^
  rdkit numpy pandas scikit-learn scipy pillow pymupdf python-docx openpyxl rdchiral
```

插件按 `%LOCALAPPDATA%\dsh-chem\runtime.json` 的 `venv` 字段找解释器；没有这个文件时
直接找上面那个默认路径。想放到别处就设环境变量 `DSH_CHEM_PYTHON` 指到 `python.exe`，
或写一份 `runtime.json`。

可选：截图识别结构（OCSR）需要另装本机引擎（molvec / DECIMER，体积大），
没有时「识别图片」会明确说不可用，不会假装成功。

### 3. 确认

右栏出现「化学绘图」页签（或 设置 → 化学绘图），或者让 agent 跑一次 `chem_props`。

## 面板怎么用

窄栏（右栏默认 380 px 左右）里也按同一套布局，不藏功能：

| 位置 | 内容 |
|---|---|
| 顶栏 | 当前结构：名字 · 分子式 · 原子数 · 分子量 · 体检结论；右侧 **发送到对话** 与 ⋯ 菜单 |
| 画布 | 点/拖/框选；滚轮缩放、中键或空格拖拽平移；双击空白适应窗口 |
| 工具栏 | **选择 / 键 / 环 / 元素 / 文字 / 删除**（元素与环有二级选择条） |
| 动作条 | **导入结构 / 分析 / 导出 / 所有功能** |
| ⋯ 菜单 | 全屏打开、历史版本、产物、能量计算、帮助与快捷键、清空、刷新连接 |

几个常用手势：

- **右键**原子 → 改元素（带中英文名的元素表）、氢原子数；右键键 → 单/双/三/楔形/虚线、删除。
- 在**已满价**的原子（比如羰基氧）上拖键会被拒绝，并说明原因，不会画出错误的五价碳。
- `Ctrl+K` 打开「所有功能」，输入中文名就能搜到任何一个动作。
- `Ctrl+Enter` 发送到对话，`Ctrl+Z` 撤销，`Ctrl+L` 用 RDKit 重新排版，`+ / − / 0` 缩放。

**与对话共用一张画布**：面板保存到 `canvas.json`，agent 用 `chem_workspace` 读 `get`、
写 `set/add`；Agent 画完的图会自动出现在「产物」，面板上的结构也能一键交给对话。

![所有功能](docs/images/panel-all.png)

## 16 个工具（默认不注入，按需开启）

| 工具 | 做什么 |
|---|---|
| `chem_parse` | 名称 / 图片 / 序列 → 结构（本机 OCSR 多引擎按 InChIKey 投票） |
| `chem_clean` | 体检、规范化、互变异构、PAINS / BRENK 警示 |
| `chem_draw` | 分子 / 联系表 / 反应式 / 机理箭头 / 3D 构象；PNG·SVG·向量 PDF·TIFF |
| `chem_props` | 分子式、精确质量、分子量、logP、TPSA、QED 等描述符 |
| `chem_calc` | 配平、投料、产率、HRMS 文字、96 孔板 |
| `chem_compare` | 相似性、MCS、聚类、SAR 表 |
| `chem_table` | 批量描述符表、数据清洗、IC50 四参数拟合 |
| `chem_db` | 本地 SQLite 库：导入 / 取值 / 子结构 / 相似 / 去重 / 导出 |
| `chem_ml` | 描述符 → 训练 → **Murcko 骨架切分**交叉验证 → 预测 |
| `chem_enum` | 变体、组合库、立体异构、互变异构枚举 |
| `chem_retro` | 单步断键（教学模板），可展开两步 |
| `chem_spectra` | 1H/13C/IR 规则估算、精确质量反推分子式、观测峰比对 |
| `chem_exam` | 批改（结构/数值/名称）、答案与断言集、Word 报告 |
| `chem_office` | Word 结构报告、SI 表（docx + xlsx）、PPT 页 |
| `chem_vendor` | CDXML 读写 / 合并 / 拆分；`.cdx`、EPS 走 ChemDraw 通道 |
| `chem_workspace` | **侧栏画布进出口**：get / set / add / clear / handoff / history / rollback |

前 15 个转发给引擎（`engine/bin/chem.py`）；`chem_workspace` 例外，它直接读写
`%LOCALAPPDATA%\dsh-chem\editor\canvas.json`，只有 SMILES ↔ 2D 坐标这一步问引擎。
工具参数到引擎入口的归一（`op`/`kind`/`data` → `action`/`smiles`/`path`）集中在
`engine/core/chem/contract.py`，认不出的取值直接报错，不落到默认值。

**按需注入**：这 16 个工具的 schema 序列化后 9,667 字符（约 3.4k token）。不碰化学的会话
不该每轮都付这笔钱，所以只有 `chem_tools`（342 字符）常驻：

- `chem_tools(action="enable")` —— 打开本会话的 16 个工具，下一个模型 step 出现，
  本会话不再关闭；
- `chem_tools(action="list")` —— 只看目录，不改变可见性。

闸门按会话 id 判定，实现在 `lib/tools-gate.js`；设环境变量 `DSH_CHEM_TOOLS=always`
可退回「全部常驻」的旧行为。为什么只开不关：见 `PATCH.md` 2026-12-06 条。

## 目录

```
lib/         工具注册（index.js）、引擎桥（engine.js）、面板回环桥（sidebar-bridge.js）、
             画布编解码（canvas.js）、面板壳层（client.js，只做接线 + 主题转发 + 另存为）
web/         面板前端：无构建的 ES Module 应用（editor.html / app.css / app/*.js）
engine/      bin/chem.py + core/chem 引擎模块
docs/        ROADMAP.md（任务清单）、UI-SPEC.md（界面契约）、BACKEND-FIXES.md 等
```

- `data` 是指向 `%LOCALAPPDATA%\dsh-chem` 的 junction：venv、库、模型、画布、产物都是机器级运行时，重装插件不重装依赖。
- 画布与产物：`editor/canvas.json`、`editor/handoff.json`、`artifacts/<kind>/…`。

## 边界（写在插件里，不藏在别处）

- `.cdx` 二进制读写、EPS、ChemDraw OLE 需要本机 ChemDraw 的可验证接口；实测不可用时返回
  `needs-vendor`，不假装成功。CDXML 走本地解析，能完整往返。
- NMR 是规则估算（1H ±0.3 ppm、13C 给区间），输出里每次都标注；不读原始 FID，不寻峰积分。
- 逆合成是模板库，不是全合成搜索。
- CAS 号不做离线解析（本机没有 CAS 库），会明确说 `unsupported-cas`。
- 缺 Python 包时工具返回失败信封（不是崩溃），并给出该装什么。

## 自检

```bash
node --check lib/index.js lib/sidebar-bridge.js lib/canvas.js lib/client.js   # 语法
python engine/bin/chem.py probe       # 运行时能不能算、能画
python engine/bin/chem.py selfcheck   # 上面 + 工具清单
```

## 许可

MIT，见 [`LICENSE`](LICENSE)。

`docs/` 里的验收与改动记录来自开发机，其中的用户目录已脱敏为 `<user>`，仅作历史参考。

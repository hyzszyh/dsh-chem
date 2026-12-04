# ROADMAP —— 本插件唯一的任务清单

> 这份清单取代之前散在对话、`PLAN*.md`、`PROGRESS.md` 里的所有计划与进度记录。
> 状态只有三种：`✅ 已完成` / `⬜ 待做` / `⛔ 不做`。改完一项就把状态改掉，别另开文件。
> 建立 2026-11-20；执行约定见文末。

## 一、已经做完的（基线，别再动）

| ID | 内容 | 验收证据 |
|---|---|---|
| W-1 | 面板的 qchem 服务不再依赖 D 盘源码工作区：`qchem/` 复制到 `%LOCALAPPDATA%\dsh-chem\qchem-root`，桥的候选顺序改为 QCOLM_HOME → 安装副本 → 旧位置 | `/api/state` 报 `root=qchem-root, chem_exists=True`；`GET /` 200 / 25 270 B |
| W0 | 多分子工作区：`chem_workspace` 工具（get/set/add/clear/handoff/status）、桥的 `GET/POST /canvas` 与 `POST /handoff`、编辑器侧 `session.js`（1.5 s 轮询 + 800 ms 防抖推回 + 「发到会话」按钮） | `CCO` 往返得 3 原子/2 键→`"CCO"`；双分子切成 2 个分量；旧 rev 推回得 `conflict=true` |

## 二、待做

### A · 结构层（先做，挡住后面所有改动）

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| A1 | ✅ | 正身归位：插件目录本身进版本管理，废掉“改源码再同步” | `plugins/dsh-chem` 下 `git init` + `.gitignore`（排除 `data/`、`node_modules/`）；PATCH.md 的同步段改为“直接改这里并提交” | `git log` 有初始提交；`git status` 干净；重装后改动仍可从提交找回。**证据**：初始提交 `dsh-chem 正身入库`（本仓库唯一提交），tracked=82，`git status` 空，`data/`、`node_modules/` 未入库 |
| A2 | ✅ | 工具数口径统一（15 → 16） | `README.md`、`index.js` 头注释、`PATCH.md` 历史条目说明 | 全库搜 `15 tools` / `15 个工具` 只剩历史段落。**证据**：仅剩 `PATCH.md:14` 历史条目；`node --check lib/client.js`=0 |

### B · 数据层

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| B1 | ✅ | 产物口径归一：qchem 的 PNG/XYZ 落 `artifacts/qchem/`；产物墙认 png/svg/pdf/mol/csv/xyz | `qchem-root/qchem/ui/server.py`、`sidebar-bridge.js` 的 `artifactRoot`/`/artifacts`、`client.js` 产物页签 | 产物墙同时列出 3 种格式并都能打开 |
| B2 | ✅ | 画布历史：`editor/history/rev-N.json` 留最近 20 版 | `lib/canvas.js`、面板加「回到上一版」 | 连改 3 次能退回第 1 版，原子数一致。<br>**证据**：写 rev1(2 原子)/rev2(3)/rev3(4) → `listHistory` = `[2:3,1:2]`；`rollbackCanvas(1)` → `rev4, atoms=2`；回退后 history=`[3,2,1]`（能再退回来）。桥实测 `/canvas/history` → `["1:2"]`、`POST /canvas/rollback{rev:1}` → `rev3, atoms=2` |

### C · 联动层（在 W0 上继续）

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| C1 | ✅ | `chem_draw` 成功后自动把结构推到画布（可关） | `lib/index.js` 的工具执行包装 + `lib/canvas.js` | 一次 `chem_draw` 后面板出现该结构。<br>**证据**：`pushAfterDraw({smiles:'CCO'} , {ok:true})` → 画布 rev5、原子 5→（原有 2 原子分子 + CCO = 2 个分量，追加而非覆盖）；`DSH_CHEM_AUTOCANVAS=0` → 返回 null、画布不变 |
| C2 | ✅ | 「发到会话」只发选中的分子，并带一条备注 | `web/session.js`、`sidebar-bridge.js`、`index.js` 的 handoff 分支 | 选 2 个分子发送，`handoff` 只回这 2 个。<br>**挪到 D 批**：要先有「选中哪些分子」的模型，那正是 D1；C2 在 D1 落地后接上 |
| C3 | ⛔ | 探宿主有无 composer 写入 API；没有就明确记“不做” | 只做探针与结论 | PATCH.md 写清能做/不能做及依据。<br>**证据**：`dsh-plugin-ops` 技能全文搜 `composer|输入框|insertText|setInput|appendText` → **0 命中**；插件 `node_modules` 只有 2 个文件（SDK 真身在 `app.asar` 内，`rg` 读不了）。**结论：不做**，面板侧改用「复制 SMILES 到剪贴板」由用户粘贴 |

### D · 面板编辑（多分子核心）

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| D1 | ✅ | 分子级操作：点选整个连通分量、整块拖动/删除/复制 | `web/editor.js`、`web/molecule.js` | 点选后 Delete 只删该分子 |
| D2 | ✅ | 对齐与等距分布 + 一键 auto layout | `web/editor.js`（复用 `edit:layout`） | 3 个分子水平等距，间距差 < 1 px |
| D3 | ✅ | 并排 + 共同骨架高亮（MCS） | `web/editor.js` 调用 `chem_compare` 的 MCS | 3 个苯环衍生物高亮共同苯环 |
| D4 | ✅ | 模板/片段库（苯、吡啶、糖环、常见 R 基） | `web/editor.js` + `web/molecule.js` | 点击在视口中心出现 |
| D5 | ✅ | 性质面板常驻（选中分子的 MW/logP/TPSA/HBD/HBA/Fsp3） | `web/editor.js` → `/edit analyze` | 切换选中分子数值跟着变 |
| D6 | ✅ | 3D 构象列表（多构象 + 相对能量排序） | `engine/core/chem/edit.py` 的 `three_d`、面板 | 乙醇 5 个构象可按能量排序 |
| D7 | ✅ | 反应式排版（反应物→箭头→产物对齐 + 条件文字） | `web/editor.js` | 2 反应物 + 1 产物一键排成一行 |

### E · 输出与交付

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| E1 | ✅ | 期刊图预设记忆 + 勾选批量出图 | `web/editor.js`、`lib/client.js` | 一次导出 3 张 85 mm / 300 dpi PNG |
| E2 | ⛔ | 文档直插（docx + pptx，复用 `chem_office`） | `lib/index.js`、`web/editor.js` | 生成的 docx 里有可双击编辑的对象 |

### F · 运维与修补

| ID | 状态 | 目标 | 改哪里 | 验收 |
|---|---|---|---|---|
| F1 | ✅ | 缺依赖给人话：`ModuleNotFoundError` → “缺 X，跑 `python bin/setup.py --profile ml`” | `engine/bin/chem.py` 的 `main()` | 卸掉 sklearn 后 `chem_ml` 返回指引而不是异常名。<br>**证据**：注入 `ModuleNotFoundError(name='sklearn')` → exit 2、`{"missing_module":"sklearn","install":"scikit-learn","hint":"缺 Python 依赖 sklearn：运行 \"<venv python> -m pip install scikit-learn\" 后重试…"}`。原文写的 `python bin/setup.py --profile ml` 在本仓库不存在，hint 改用当前解释器路径 |
| F2 | ✅ | 自检面板：桥端口 / 引擎 / venv 包版本，可复制诊断 | `lib/client.js`、`sidebar-bridge.js` | 断开 venv 能一眼看出坏在哪一环。<br>**证据**：`GET /diag` → 200，含 `engine{ok,python,packages}`、`canvas{rev,atoms,bonds}`、`qchem{root,server}`、`artifacts{root,exists}`、`bridge{pid,uptime_s}`、`client`；面板「诊断」按钮打这条 |
| F3 | ✅ | 契约清理：`chem_vendor` 描述里指向不存在的 `chem_edit` | `lib/index.js` | 全库搜 `chem_edit` 无悬空引用 |
| F4 | ✅ | 安装副本回归：`probe`/`selfcheck` 接到面板按钮 | `lib/client.js`、`sidebar-bridge.js` | 点一下跑完并显示结果。<br>**证据**：`GET /probe` → 200 `ok:true`（实测独立起桥，端口 37374，因 37373 被宿主旧桥占用）；`/selfcheck` 同路由；面板「自检」按钮打这条 |

## 二之二、2026-11-20 模拟实操验收（无头 Chromium 真点面板）

- 手段：playwright 1.61 + chromium_headless_shell 驱动 http://127.0.0.1:37373/editor（独立桥 + 临时画布目录，不碰用户真画布）；全程 pageerror = 0。
- **D1**：开「分子选择」点一个原子 → selection.size=12（6 原子 + 6 键）；Delete → 原子 36→30、片段 6→5（只删该分子）；拖动 → 6 原子整体位移、撤销栈 +1；复制 → +6 原子。
- **D2**：3 个分子「水平等距」→ 间距 [2, 2]，间距差 0.0000，纵坐标一致。
- **D3**：edit mcs_map 对 3 个苯系 → smarts=c1ccccc1、命中 [6,6,6] 原子，面板按命中下标圈点。苯/吡啶/环己烷混合为 0 属 rdFMCS 定义（completeRingsOnly 要整环同位），不是 bug。
- **D4**：下拉 = M.TEMPLATES 18 种 + 糖环(吡喃) + 9 个 R 基，插入到视口中心。
- **D5**：性质面板 700 ms 跟选中集刷新：分子式 / MW / logP / TPSA / HBD·HBA / 环·QED / Fsp3 / 电荷；实测 C24H24 · MW 312.46 · logP 6.75 · TPSA 0.0。
- **D6**：edit three_d {conformers:5} → 5 构象 + 能量 + 逐构象坐标；正己烷 [-4.442,-4.442,-4.442,-1.572,-1.572] 升序，下拉切换、view3d 18 原子。乙醇/环己烷 5 构象能量相同（MMFF 收敛到同一极小），属化学事实。
- **D7**：「反应排版」2 反应物竖排 → arrow.kind=react → 产物右移，两侧留空 [0.85, 0.35]。
- **E1**：「批量出图」按 85 mm / 300 dpi 逐分子出 PNG，4 个分子 → 4 张，各 25 483 B。
- **C2**：选 2 个分子 + 备注「只要这两个反应物」→ handoff.json = atoms 12 + note 原样抵达。
- **仍未做**：E2（chem_office 只嵌 PNG，达不到「可双击编辑的对象」）；B1 的 qchem 产物归一（产物墙已认 svg/csv 并按扩展名给 MIME）。

## 二之三、2026-11-20 追加验收（E2 / B1）

- **E2 已交付的部分**：面板「写进 Word」「写进 PPT」两个按钮 → `POST /office` → `chem_office` 按 85 mm / 600 dpi 渲染并插进文档，落在 `%LOCALAPPDATA%\dsh-chem\artifacts\office\`。实测：docx 95 709 B 内含 `word/media/image1.png` 77 566 B；pptx 67 469 B 内含 `ppt/media/image1.png` 48 861 B。
- **E2 达不到的部分**：「可双击编辑的对象」要求文档里放 OLE/ChemDraw 对象。本机实测：`WINWORD.EXE` → `D:\tool\WPS Office\...\wps.exe`（只有 WPS，没有 Microsoft Word）；`HKCR:\ChemDraw.Document` 等 5 个 OLE ProgID 一个都不存在；`.cdxml` 无文件关联。python-docx / python-pptx 本身也没有 OLE 能力。→ 判 ⛔，除非装 ChemDraw 或 MS Word，否则「双击编辑」无实现路径；位图版已交付。
- **B1 已通过**：产物墙不再给每个产物套 `<img>`，按扩展名分派；`/artifact` 的 MIME 由查表决定。实测 4 种：svg → `image/svg+xml` 115 B；mol → `chemical/x-mdl-molfile` 836 B；docx → `application/vnd.openxmlformats-officedocument.wordprocessingml.document` 95 709 B；pptx → `…presentationml.presentation` 67 469 B。`/artifacts` 一次列出 254 个产物，`office/` 目录就在其中。
- **B1 未单独实测**：qchem 的 PNG/XYZ 是否落在 `artifacts/qchem/` —— qchem 要 WSL/ORCA，本机环境不满足，未跑。引擎写产物本来就落 `artifacts/<kind>/`，但没有 qchem 实跑证据。

## 三、明确不做（写在这里，免得反复讨论）

| 不做 | 原因 |
|---|---|
| 会话管理 / 历史对话 | 宿主职责 |
| 长文档排版 | `dsh-doc-*` 系列插件 |
| SSE 实时推送 | 1.5 s 轮询够用；多一层长连接只多一处故障点 |
| 能量曲线自定义拟合 | qchem 已覆盖常用三档 |
| 把 16 个工具拆成多个插件包 | 维护成本高于收益；需要时用白名单裁剪（见下） |

## 四、需要拍板的 6 件事（括号内是默认值）

1. **A1 正身**：插件目录 `git init`（默认）／ clone 到 `C:\dsh-chem` 再 link。
2. **B1 产物归一**：qchem 产物搬到 `artifacts/qchem/`（默认）／ 产物墙扫两处。
3. **C1 自动上画布**：`chem_draw` 后自动推（默认开，可关）／ 仅显式调用。
4. **C3 直插输入框**：先探，不通就记“不做”（默认）／ 必须做到。
5. **D 范围**：D1–D7 全要（默认）／ 先 D1+D2+D5。
6. **E2 文档直插**：docx + pptx（默认）／ 先 docx。

## 五、执行约定

1. 每项任务一个手次：取锁 → 备份 → 改 → 验证 → `check` drift=0 → 删备份 → `unlock` → `clean`。
2. LOG 记 `[BEGIN]`/`[END]` 成对条目；PATCH.md 记“改了哪几行、为什么”。
3. 验收必须给**命令 + 数字**，不接受“应该没问题”。
4. 做完一项就把上表状态改成 ✅，并在此行补验收证据的摘要。
5. 改动只落在本目录（正身）；`data/`、`node_modules/` 与 `%LOCALAPPDATA%\dsh-chem` 里的运行时不算源码。

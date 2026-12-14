# PATCH.md -- 本机改动记录

> **2026-11-27 起：本文件是历史记录。** 它按时间记录的是这台机器上的改动过程，
> 里面的绝对路径（`D:\成果存放—学术\…`、`C:\Users\…`）和文件清单描述的是**当时**的状态，
> 不代表现在的仓库结构。当前结构看 `README.md`；这一轮重构的决策与进度看
> `docs/REFACTOR-2026-11-27.md` 与 `docs/UI-SPEC.md`。
>
> 同一轮里还发生了几件会让人对不上号的事：
> - 面板前端从 `web/{editor.html,editor.css,editor.js,molecule.js,extras.js,session.js}`
>   （约 180 KB）**整套换成** `web/editor.html + app.css + app/*.js`（无构建 ES Module）；
>   旧文件已删除，上面条目里提到它们的行号与函数名只对当年那份成立。
> - 接线方式改成 `dsh plugin add link:<路径>`（本目录即正身），`install.json` 那份
>   复制式安装快照已过期并删除。
> - 工具参数到引擎入口的归一集中到 `engine/core/chem/contract.py`。

- 来源: D:\成果存放—学术\chem-draw-tool @ d1a8f6f (D 盘工作区, 源码正身)
- 安装方式: python tools/install_plugin.py (复制, 不是 link)
- 安装文件: 80 个, 聚合 sha256 51e80baa9efd2ae66730a308e2cc00da6249a31b1d22ff76b118e15a8eafa3c1
- 为什么复制: 插件要遵守「一个插件 = 一个自包含文件夹」; 用 link 接 D 盘的话,
  工作区一清空插件就死。现在引擎 (engine/bin, engine/core) 也搬进来了。

## 与源码的差异

- engine/ 是 bin/chem.py + core/ 的副本; engine.js 两种布局都能解析
  (<plugin>/engine/bin/chem.py 优先, 找不到才回源码仓库布局), 所以这份副本和源码
  是同一个文件, 没有改写。
- 未复制 runtime/py32/ (28 MB 的 32 位桥, 属于 KingDraw 通道; 15 个工具不用它)。
- data 是指向 %LOCALAPPDATA%/dsh-chem 的 junction: venv (574 MB)、库、模型都是
  机器级运行时, 不属于某个工作区, 放这里才能重装插件不重装依赖。

## 正身与同步（2026-11-20 起）

**本目录就是正身。** 改代码直接改这里，不要再走"改源码工作区 → install_plugin.py 覆盖"那条路：

- 版本管理：本目录已是 git 仓库（`git init` 于 2026-11-20，初始提交 82 个文件）。改完直接 `git add -A && git commit`；`data/` 与 `node_modules/` 已在 `.gitignore` 里。重装上游包会覆盖 `lib/`，届时用 `git diff` 找回本机补丁。
D 盘源码工作区正在退役，那条路径随时会消失（qchem 修复、多分子工作区两处都已经只能在这里改）。

- 回滚：A1 落地后靠本目录的 git 历史（见 `docs/ROADMAP.md` 的 A1）；落地前，任何改动前先备份并记 sha256。
- 重装/升级插件会整包覆盖（`install_plugin.py` 或上游包），届时按本文件逐段重放改动。
- `install.json` 是**安装时的快照**（80 个文件 / 聚合 sha256 / commit），现在已过期，只作来源记录，别拿它当校验依据。
## 2026-11-24 · 加「能量」标签页（把 qchem 计算界面内嵌进右栏）

目标：化学绘图与能量计算在 DSH 里是同一个面板的两个页，用户不用记两套地址。

| 文件 | 改动 | 为什么 |
|---|---|---|
| `lib/client.js` | 标签条 2 个 → 3 个（编辑器 / **能量** / 产物）；新增 `qchem` 状态机 `idle→warming→ok/fail` 与预热 effect；iframe 指向 `/qchem/?embed=1`；服务起不来时给「下一步能做什么」 | 计算服务是独立 Python 进程，冷启动约 0.5–1 s；不预热直接渲染 iframe 会先闪一屏 503 |
| `lib/sidebar-bridge.js` | 新增 `/qchem/*` 反代（与桥同源，免 CORS、免端口漂移）；新增 `ensureQchem()` 按需 spawn `qchem/ui/server.py`；新增 `QCOLM_PORTS=[8766..8769]` | iframe 不能跨源直连 Python，也没法自己拉起进程 |
| `lib/index.js` | **未改动** | — |

设计要点：
- 面板只认桥的地址（37373 段），qchem 服务在哪个端口由桥内部决定。
- `ensureQchem()` 先探 8766–8769，已有活服务直接复用（手启动的实例不会被重复拉起）。
- 找不到项目目录时返回 `QCOLM_HOME` 提示，不静默失败。

回滚：把上面两个文件换回上游版本即可，两处改动互不依赖。

验证：
- `qchem/tools/client_smoke.mjs`（离屏渲染 + 假 cordis ctx）14/14：三个标签都在、点「能量」能走到 iframe。
- `qchem/tools/bridge_probe.mjs`（真起桥、真反代）5/5：`/qchem` → 302、`/qchem/` 出页面、`/qchem/api/state` 通、`/qchem/api/prep` 真算一次。
## 2026-11-24 · 「新窗口」按钮（一键拉起独立计算窗口）

| 文件 | 改动 |
|---|---|
| `lib/sidebar-bridge.js` | 新增 `POST /qchem/open`（必须排在 `/qchem/` 反代之前，否则会被当静态路径转给 Python）；新增 `openBrowserWindow()`：优先 Edge/Chrome 的 `--app=` 模式 + 独立 profile（`%LOCALAPPDATA%\qchem\browser`），找不到 Chromium 才退回系统默认浏览器。`?dry=1` 只回地址不动浏览器，供自动化测试用 |
| `lib/client.js` | 「能量」页签旁新增「新窗口」按钮；结果写进标签行下方一行小字（已打开 / 手动打开 + 地址 / 出错原因） |

为什么用 app 模式而不是 `start`：
- 没有地址栏和标签页，看起来是个计算程序，不像「浏览器里开了个网页」；
- 独立 profile 不跟用户自己的浏览会话抢窗口，也不会在人家正在用的 Edge 里插一个标签页。

验证：
- `bridge_probe.mjs` 6/6（新增 `/qchem/open?dry=1` 一条）。
- `client_smoke.mjs` 17/17（新增「有『新窗口』按钮」「点击后给出结果」「确实请求了 /qchem/open」三条）。
- 真实调用：返回 `{ok:true, opened:true, app:true, browser:msedge.exe}`，窗口标题 "qchem · 分子能量工作台" 经 `EnumWindows` 确认存在。
- **未验证**：在 DSH 右栏里点这个按钮（需重启应用）。

## 2026-11-11 · 页签改名 + 「新窗口」换成 iframe 通道

| 文件 | 改动 |
|---|---|
| `lib/client.js` | 页签「能量」→「进行能量计算」；「新窗口」不再用 `fetch POST /qchem/open`，改成在面板里挂一个 1×1 隐藏 iframe 导航到 `/qchem/open?ui=1`，结果由桥 `postMessage` 回来（`source: 'dsh-chem-open'`）；点击后先显示「正在请宿主打开窗口…」 |
| `lib/sidebar-bridge.js` | `/qchem/open` 支持 `ui=1`（回一页极简 HTML，内嵌 `parent.postMessage`）；每次被敲都往 `%LOCALAPPDATA%\dsh-chem\logs\panel.log` 写一行 `[qchem-open]`，用来判断「请求没到」还是「开窗失败」 |

为什么换通道：上一版点按钮没弹窗。查的结果是——
- 桥的 `/qchem/open` 本身没问题：从外部进程直接 POST，38 ms 返回 `{ok:true,opened:true,app:true,browser:msedge.exe}`，`EnumWindows` 能看到窗口 "qchem · 分子能量工作台"；
- 但用户点按钮那次，qchem profile 的 Edge 进程一个都没有（进程创建时间只对应我自己的验证调用），说明**请求根本没到桥**；
- 面板到桥是跨源请求，`fetch` 一旦被渲染进程策略拦掉，请求连发都发不出去，`discover()` 也会静默返回 null，界面上只剩一个没反应的按钮。
- 根因**没有证实**（桥当时不记这条路由的日志，没有证据可查）。
- 所以改成 iframe 导航：面板里 iframe 指向桥是编辑器一直在走的通道，已实测可用。同时加了 `[qchem-open]` 日志，下次再出问题一查就知道。

验证：
- `bridge_probe.mjs` 7/7（新增 `/qchem/open?ui=1&dry=1` 回 HTML 且含 `parent.postMessage`）。
- `client_smoke.mjs` 21/21（改名后断言跟着改；新增「点击立刻有反馈」「挂上 /qchem/open iframe」「带 ui=1」「收到 postMessage 后显示地址」「不认其它来源消息」）。
- **未验证**：在真实 DSH 右栏里点按钮（需重启应用，客户端 bundle 只在启动时加载一次）。

## 2026-11-20 · 面板不再依赖 D 盘源码工作区（qchem 随插件安装）

目标：删掉 `D:\成果存放—学术\chem-draw-tool` 之后，「进行能量计算」页签照常可用。

| 文件 | 改动 |
|---|---|
| `lib/sidebar-bridge.js` | `qchemRoot` 提到模块顶部并导出；候选顺序改为 `QCOLM_HOME` → `%LOCALAPPDATA%\dsh-chem\qchem-root` → `%USERPROFILE%\chem-draw-tool` → `D:\...`（源码兜底）；`ensureQchem` 的报错列出实际探测过的路径；503 页面写明安装副本位置 |
| `lib/client.js` | 服务起不来时的提示改成「随插件安装的副本 + QCOLM_HOME」，不再让人去翻项目目录 |

新增运行时数据（和 venv 同级，不在插件文件夹里）：
- `%LOCALAPPDATA%\dsh-chem\qchem-root\qchem\` —— `qchem/` 的副本（29 文件 / 1.26 MB，去掉 `logs/`、`__pycache__`）。
  为什么复制：`qchem/ui/server.py` 用自身位置反推项目根（`ROOT=dirname(dirname(HERE))`），`qm.sh` 同理，所以整棵 `qchem/` 换个根就能跑；面板原来只认 D 盘那份，工作区一删就报错。

验证（2026-11-20）：
- `node --check lib/sidebar-bridge.js` 与 `lib/client.js` → 均 0；
- `import()` 后 `qchemRoot()` → `C:\Users\<user>\AppData\Local\dsh-chem\qchem-root`；把 `QCOLM_HOME` 指到不存在的目录，仍回落到同一路径；
- 用 venv python 起 `qchem-root\qchem\ui\server.py --no-open`：`/api/state` 返回 `root=qchem-root, chem_exists=True`；`GET /` 200 / 25 270 字节；`POST /api/chem {props CCO}` → `ok=True, C2H6O`。
- **未验证**：重启 DSH 后在右栏真实点开看 iframe；WSL 里真算一次能量（PySCF）。

注意：这条补丁改的是 `lib/`，重装/升级插件会整包覆盖，届时需按本段重放。qchem 副本在 AppData，重装插件不受影响。

## 2026-11-20 · 侧栏变成多分子工作区（对话双向）

目标：面板与对话共用同一张画布。用户在面板画反应物 → agent 用 `chem_workspace get` 读走 →
算出产物 → `add` 推回面板并排显示；用户也可点「发到会话」把当前画布交给对话。

| 文件 | 改动 |
|---|---|
| `lib/canvas.js`（新，307 行） | 画布文档共享层：normalize/hash、连通分量切分子、doc↔molblock（V2000）、网格排版 `arrangeInto`、canvas.json / handoff.json 落盘 |
| `lib/sidebar-bridge.js` | 新增 `GET/POST /canvas`（带 rev 冲突检测）、`POST /handoff` |
| `lib/index.js` | 新增第 16 个工具 `chem_workspace`（get/set/add/clear/handoff/status）：不转发 Python，直接读写 canvas.json；只有 SMILES↔2D 坐标问引擎（edit:import / edit:export） |
| `web/session.js`（新，149 行） | 1.5 s 轮询 `/canvas`、800 ms 防抖推回、顶部「发到会话」按钮与同步状态 chip |
| `web/editor.html` | 引入 `session.js` |
| `web/editor.js` | `window.__editor` 暴露 `loadDoc`（外部应用文档的唯一入口） |

运行时数据：`%LOCALAPPDATA%\dsh-chem\editor\{canvas.json,handoff.json}`（测试可用 `DSH_CHEM_EDITOR_DIR` 覆盖）。

验证（2026-11-20）：
- `node --check` 四个文件 → 0；
- 往返：`edit:import "CCO"` → doc（3 原子 / 2 键）→ `fragToMolblock` → `edit:export` → `"CCO"`；
- 多分子：CCO + 苯酚 → `arrangeInto` → 2 个连通分量，SMILES `CCO` / `Oc1ccccc1`，横向分开放置；
- 桥（真起、随机端口）：GET /canvas rev=0 → POST rev0 → `ok`, rev=1, 10 原子 → 用旧 rev 再 POST → `conflict=true`，rev 仍为 1；
- handoff：POST /handoff → 落盘 → readHandoff rev=1 / atoms=10。
- **未验证**：重启 DSH 后由 agent 在真实右栏调 `chem_workspace` 推结构；面板与 agent 同时改的冲突只做了「后写者赢 + 冲突提示」。

口径更新：工具数由 15 → 16（`chem_workspace` 不进 `/call` 白名单之外的引擎子命令，也不改 Python）。
## 2026-11-20 · 文档收敛：一份清单 + 清掉过时指导

- 新增 `docs/ROADMAP.md`：把"7 个问题 + 侧栏规划 + 多分子联动"合并成唯一清单（A1–F4 共 18 项，含验收与估时），已完成项单独成节。
- 重写 `README.md`：16 个工具（补 `chem_workspace`）、目录与运行时、面板能力、边界、自检命令；删掉"工作区删掉后照常工作，node test/w11_install.mjs 就是断言"这类装不上测试的旧话。
- 改写本文件「重新同步」段 → 「正身与同步（2026-11-20 起）」：本目录即正身，不再走 install_plugin.py 覆盖；`install.json` 标为过期快照。
- 修正 `lib/index.js` 两处过时措辞：头注释 15→16 工具；`chem_vendor` 描述不再指向根本不存在的 `chem_edit`。
- 删除 `.dsh` 顶层两个散落文件（AGENTS.md §6 禁止）：`--md`（1147 B，sha256 665CB93D…）、`probe-file.tmp`（2 B，sha256 2689367B…）；另删 D 仓库内的空目录 `.dsh-highres-vision/`（0 条目）。
- 说明：D 仓库里的旧清单 `PLAN.md / PLAN-v1.md / PLAN-v2.md / PROGRESS.md / ARCHIVE.md` 在工作树中已被删除（git 暂存区记为 D），与 `docs/index.md:118` 的"不留 PLAN/PROGRESS"约定一致，无需再删。

## 2026-11-20 · F1/F2/F4：缺依赖给人话 + 面板诊断/自检

| 文件 | 改动 | 为什么 |
|---|---|---|
| `engine/bin/chem.py` | 新增 `_PIP_NAMES`；`main()` 增加 `except ModuleNotFoundError` 分支，输出 `missing_module` / `install` / `hint` | 原来只回 `ModuleNotFoundError: No module named 'X'`，用户不知道装什么、装到哪 |
| `lib/sidebar-bridge.js` | 新增 `GET /probe`、`GET /selfcheck`、`GET /diag` 三条只读路由 | 面板要能一键自检；`/diag` 把桥/引擎/画布/qchem/产物墙一次摊开 |
| `lib/client.js` | 表头加「诊断」「自检」两个按钮 + `diag` 结果区；去掉过时的 `python bin/setup.py` 提示 | 本仓库没有 `bin/setup.py`，旧提示指向不存在的文件 |

- 实测：注入 `ModuleNotFoundError` → `install=scikit-learn`、hint 指向 venv 的 pip；独立起桥 37374 → `/diag` 200、`/probe` 200 `ok:true`；`/diag` 的 qchem 判定改为同时探 `<root>/ui/server.py` 与 `<root>/qchem/ui/server.py`（实测后者才是安装副本的布局）。

## 2026-11-20 · B2 画布历史 + C1 自动上画布（C3 结论：不做）

| 文件 | 改动 | 为什么 |
|---|---|---|
| `lib/canvas.js` | 新增 `listHistory` / `readHistoryDoc` / `rollbackCanvas`；`writeCanvas` 覆盖前 `archiveCanvas(current)`，写 `editor/history/rev-N.json`，只留最近 20 版 | 面板与 agent 互相覆盖后没法退回；历史按 rev 号存，人能对上「第几版」 |
| `lib/sidebar-bridge.js` | `GET /canvas/history`、`POST /canvas/rollback` | 面板要能看/退版本 |
| `lib/index.js` | `chem_workspace` 增加 `history` / `rollback` 动作（带 `rev` 参数）；新增 `pushAfterDraw`，`chem_draw` 成功且 `DSH_CHEM_AUTOCANVAS != 0` 时把结构推到画布 | 画完不用再手抄 SMILES；画布空或只有一个相同分子时替换，否则追加 |

### C3 结论：宿主没有可用的 composer 写入 API → 不做

- 依据：`~/.dsh/skills/dsh-plugin-ops/SKILL.md` 全文无 `composer|输入框|insertText|setInput|appendText`（0 命中）；插件 `node_modules` 只有 2 个文件，真正的 SDK 打在 `app.asar` 里，`rg`/`fs` 都读不了（2026-11-20 实测）。
- 替代：面板侧「发到会话」已经能用；要往输入框里塞文本，走复制到剪贴板 + 用户粘贴，不假装能直插。

- 回退语义：回退本身也是一次 `writeCanvas`，所以「退回去」会成为新的 rev，能再退回来，不会把人卡死。

## 2026-11-20 · D 组（多分子编辑）+ E1 + C2

| 文件 | 改动 | 为什么 |
|---|---|---|
| web/extras.js（新增） | 多分子工具箱：分子选择/复制/删除、对齐与等距、模板与 R 基、性质面板、批量出图、共同骨架、3D 构象、反应排版 | 只需要「选中集 + 摆放」，挂在 window.__editor 公开面上做，不往 1600 行内核里插事件 |
| web/editor.js | window.__editor 多暴露 M / edit / pushHistory / afterEdit | 扩展模块要用内核能力，但不该复制一份内核 |
| engine/core/chem/edit.py | _three_d 支持 conformers（ETKDG 多构象 + MMFF 能量排序）；新增 mcs_map（rdFMCS + 每分子命中下标） | 面板要列构象、要圈共同骨架 |
| lib/sidebar-bridge.js | EDIT_ACTIONS 加 mcs_map；产物墙与 /artifact 认 svg/csv 并按扩展名给 MIME | 新动作要走白名单；产物墙原来只认 png/jpeg |
| web/session.js | 「发到会话」改发 __chemExtras.selectedDoc() 并带备注 | 选了两个分子就不该把整张画布都发过去 |

- 踩坑：选中集存 'atom:<id>' 字符串、文档 id 是数字，第一版没转换导致「复制」永远返回 0；已按映射修掉。
- 未做：E2（docx/pptx 直插只到「嵌 PNG」）；B1 的 qchem 产物同归一段。

## 2026-11-20 · E2（文档直插）+ B1（产物墙）

| 文件 | 改动 | 为什么 |
|---|---|---|
| lib/sidebar-bridge.js | 新增 `POST /office`：mol→SMILES→chem_office→`artifacts/office/<kind>-<stamp>.<ext>`，回路径与字节数 | 面板要能一键写文档，且产物必须落进产物墙扫的根 |
| lib/sidebar-bridge.js | 新增 `ARTIFACT_TYPES` 表 + `/artifact` 按扩展名给 MIME | 原来写死 `image/png`，svg/mol/docx 全被当图片发出去，墙上是裂图 |
| lib/sidebar-bridge.js | `/artifacts` 白名单加 svg/csv（png jpg docx pptx xlsx pdf cdxml sdf mol xyz 已有） | 新格式产物要能被列出来 |
| lib/client.js | 产物墙 + 大图预览改走 `artInner(base,item,style)`：png/jpg/svg 给图，其它给可点开的一行（名称 · KB） | 一律套 `<img>` 时非图片产物点不开 |
| web/extras.js | 新增「写进 Word」「写进 PPT」按钮 + `insertIntoDoc(kind)` | E2 的入口 |

- **没做到的**：E2 验收写的是「docx 里有可双击编辑的对象」。本机没有 MS Word（`WINWORD.EXE` 指向 WPS）也没有 ChemDraw OLE ProgID，`.cdxml` 无关联，python-docx/pptx 无 OLE 能力 → 判 ⛔，交付位图版（85 mm / 600 dpi）。
- 踩坑：`ARTIFACT_TYPES` 先在路由里引用、后补定义，中间那版 `/artifact` 直接 500 `ARTIFACT_TYPES is not defined`；补上常量后 4 种 MIME 全部正确。
- 踩坑：office.py 返回体没有 `bytes`，面板显示「0 B」；路由里补 `statSync(out).size`。

## 2026-11-21 · 修复：插件整体失活（fiberPhase=failed，重启无效）

症状：`include:dsh-chem` 的 `fiberPhase=failed`，16 个工具一个都不可见，桥不监听 37373–37376，面板报「引擎不可用」；重启宿主后仍然 failed。

根因（一次性探针 profile 实跑抓到的原文，不是推断）：

```
JsonSchemaError: unsupported JSON schema: parameters.type must be a value schema object
  at defineTool (.../@deepseek-ai/dsh-tools/lib/index.js:848)
  at new apply (.../.dsh/plugins/dsh-chem/lib/index.js:387)
```

`lib/index.js` 里 `chem_workspace` 的 `parameters` 写成了**原始 JSON Schema**（`{type:'object', properties:{…}}`）。
宿主 `defineTool` 只接受**参数映射**（`{参数名: 值schema}`），于是把 `type:'object'` 当成一个名叫 type 的参数、值为字符串，编译时抛错；
`apply` 中断，该 fiber 已经注册的 15 个转发工具和桥一起被回滚。11-20 13:16 那次「桥没起来」按端口问题修，方向错了。

修复：把 `chem_workspace` 的参数表改成映射写法——数组用 `items`，对象用 `additionalProperties` + `properties`；行为零改动。

验证：
- `node --check lib/index.js` → exit 0；
- 探针 profile（`dsh plugin --profile _chemprobe add link:…` + `dsh --profile _chemprobe --port 50990 --no-open`）→ stdout **无**「1 entry did not activate」，启动日志 `bound 37373`；
- 桌面宿主里 `plugin_manager` 对 `include:dsh-chem` 先 disable 再 enable → `fiberPhase=active`，`bridge-boot.log` 记 `start pid=19804 / bound 37373`；
- `GET /health` → 200 `{"ok":true,"plugin":"dsh-chem"}`；`/diag` → `engine.ok=true`、9 个包、`artifacts.exists=true`；`/probe` → `ok:true`；
- 工具实测：`chem_props CCO` → `C2H6O` / MW `46.069` / `LFQSCWFLJHTTHZ-UHFFFAOYSA-N`；`chem_workspace action=status` → `rev 0`。

**运维结论**：failed 的 fiber 不会自愈，也不吃文件 HMR（改完 `lib/index.js` 后 `fiberPhase` 仍是 failed）。
修完必须用 `plugin_manager set_plugin`（disable → enable）或重启宿主，否则代码改了也看不见。

未验证：面板是否要浏览器刷新一次才出现（客户端 bundle 在页面加载时注入；本轮宿主没有重启）。

## 2026-11-22 · 修复：右栏「化学绘图」正文空白

症状：右栏标签「化学绘图」在，正文是「这类内容还没有可用的查看方式」；panel.log 一条都没有。

三个独立原因，逐个实测确认：

1. **顶层声明与别的插件撞名**（控制台原文：`Uncaught SyntaxError: Identifier 'PLUGIN_ID' has already been declared (at client.js:1)`）。
   宿主把多个插件的 `client.js` 拼成一段脚本发出去，本文件顶层的 `const PLUGIN_ID / PORTS / WIDTHS / POLL_MS / cachedBase` 与别人的同名，整段脚本语法错误 → 本插件一行都没执行，连 `report(['module'])` 都没发出去。
   修法：整份文件套一层 IIFE（`;(() => { … })()`），顶部注释写明「新加东西放进 IIFE，不要放顶层」。

2. **正文槽位注册用错了 ctx**：原来在 `ctx.inject(['sidebarRightTabs'], (scope) => …)` 里用 `scope.slots`，而注入作用域只有 `sidebarRightTabs`，`scope.slots` 是 undefined，抛错被 catch 吞掉，只留下 `note('pane:err:…')`。类型注册成功（标签名就是这么来的），正文注册失败（所以壳子显示「没有可用的查看方式」）。
   修法：改用插件自己的 `ctx.slots`，与出厂插件 `dsh-client-ui-sidebar-files` 的写法一致；key 同时注册 `dsh-chem/panel`（type id）与 `chem`（旧 kind）两个，成本为零。

3. **`artInner` 在闭包外引用 `h`**（控制台原文：`ReferenceError: h is not defined at artInner`，`slot entry crashed in 'sidebar.right.pane.tab'`）。
   `h = React.createElement` 定义在 factory 闭包里，`artInner` 却写在顶层；产物墙一有内容就崩，整个 panel 渲染失败。
   修法：把 `artInner` 移进 factory，紧跟 `const h` 之后。

验证：
- `node --check lib/client.js` → 0；
- 页面重载（DevTools 控制台 `location.reload()`，01:07:44）后 `panel.log` 出现
  `["inject:queued","settings:ok","type:ok","pane:ok","qchem-tab:1"]`，桥 `/state` 的 `client_mounted` 同步更新；
- 右栏实拍：三个页签（编辑器 / 进行能量计算 / 产物）、画布、性质面板 `C8H16 · MW 112.22 · logP 2.98 · Fsp3 100%`、`RDKit 就绪`、`已同步 rev 1`；
- 控制台里「slot entry crashed」不再出现。

**运维结论**：客户端 bundle 是**直接拼接发布**的，不是打包；任何顶层 `const` 都可能撞名，所有代码必须待在 IIFE / factory 里。改完客户端必须真重载页面（Ctrl+R 在本应用没有绑定，用 DevTools 控制台 `location.reload()` 或重开应用）。

## 2026-11-22 · 交互与布局改版（P0 修复 + P1 重构 + P2 去重）

**为什么**：机主实机试用后指出「多分子」浮窗突兀。复核发现它是 position:fixed 的卡片，盖住画布右侧约 1/4；12 个按钮把选择/排列/插入/分析/交付混在一起；属性卡也是浮的，还被切掉一截。

**改了什么**：
- `web/extras.js`：`mount()` 重写——浮窗 → 右侧固定工具坞（`aside.x-dock`，244px，可折到 34px），分五组：选择 / 排列 / 插入 / 分析 / 交付；属性卡从坞里挪到画布下方读数条，改成一行；坞样式由 `injectDockCss()` 注入一次。顺手修了一个把类名当内联样式传的坑（`el(tag, css)` 的第二参是 cssText），新增 `mk(tag, cls)`。
- `web/extras.js`：`insertPick` 改为插到现有结构右侧（`freeSpot`，gap 10），不再压在已有分子上；**不碰视野**——fitView/平移都会把整张画布的缩放带跑，实测插到右侧时画布看起来像空了，提示里改为「看不到按 ⤢ 适应窗口」。
- `web/editor.js`：单键工具在空白画布按下不再立刻落碳，改成 `bond-pending`，pointerup 拖出 ≥0.35 才落原子（拖动过程画幽灵键）；「清空」加 `window.confirm`。
- `lib/client.js`：页签改名 编辑器 / 能量计算 / 产物；产物页删掉重复的 SMILES 输入与「画出来 / 收藏 / 体检 / 投稿图 / 3D / 性质」一排（这些编辑器里都有），只留产物墙、筛选、批量、诊断/自检；工具数口径统一（桥 15 + 画布互操作 1 = 16）。
- `lib/client.js`：能量页状态机重写——旧实现把 `qchem` 放进 effect 依赖，`setQchem('warming')` 会触发重跑并让上一轮 cleanup 把结果丢弃，于是永远停在「正在启动…」；现在依赖只有 `tab` 与重试计数，并且**轮询 12 次（约 8 秒）**再判失败（服务是桥按需拉起的，第一次探测常常赶在它起来之前）。
- `web/editor.html`：资源版本号 bump（editor.js?v=2、extras.js?v=4），保证重载能拿到新文件。

**验证**：
- `node --check` 四个文件全 0；
- 真机重载（DevTools 控制台 `location.reload()`）后 `panel.log` 五步全绿；
- 截图确认：工具坞在右列、不压画布；五组分区；属性一行显示 `范围 整张画布 · 分子式 C22H36 · MW 300.53 · logP 7.62 · TPSA 0.0 · HBD/HBA 0/0 · 环/qed 3 / 0.51 · Fsp3 45% · 电荷 0`；页签为 编辑器 / 能量计算 / 产物；
- 空白单击不再造原子：点画布空白后统计仍是 16 原子 / 4 片段；
- 插入苯环：原子 16 → 22、片段 4 → 5（+6 原子）；
- 能量页：不再卡在「正在启动…」，失败态给出可执行文案与「再试一次」。

**未验证（下一轮）**：插入后的避让效果没有在干净画布上目视确认（当时画布被前几次 +52 的插入拖散）；能量页轮询后是否真的进 iframe 未目视；清空确认框未实际点；产物页删减后的排版未目视。

## 2026-11-22 · 第 2 轮：插入避让收尾 + 能量页根因（CORS）+ 桥实例泄漏

**1. 插入避让（目视确认）**
- 干净画布上插两个苯环：原子 6 → 12，片段 1 → 2，两环并排、不重叠；`freeSpot` 的 gap 从 52（太大，跑出视口）收到 3.5。
- 插完若新结构在视口外，调用一次 `fitView()`（只在出界时，避免每次插入都改用户缩放）。实测插第三个环后画布自动缩到全部可见。
- 之前那次「插完画布空了」的原因：gap 52 把结构推到视口外，且我当时用 fitView/平移的组合把缩放带跑了；现在只在出界时 fit。

**2. 能量页的真正根因：反代没带 CORS**
- 面板跑在 `dsh-app://app` 源下，`GET /state` 有 `Access-Control-Allow-Origin: *`，但 `/qchem/api/state` **没有** —— 浏览器直接拦掉响应，客户端只能判失败。实测对比：
  - `http://127.0.0.1:37373/state` → `ACAO: *`
  - `http://127.0.0.1:37373/qchem/api/state` → `ACAO:`（空）
- 修复：`/qchem/*` 反代响应补 `access-control-allow-origin: *`，并对 `OPTIONS` 直接回 204（跨源 POST 的预检）。补后 `37376/qchem/api/state` 带 `ACAO: *`。

**3. 桥实例泄漏（顺带修）**
- 实测：插件 disable/enable 后，旧桥**不释放**，同进程里 37373/37374/37375 同时在听，新实例只能绑到 37376；客户端 `discover()` 又优先打 37373（旧代码，没 CORS）。
- 修复两处：
  - `lib/index.js`：`ctx.effect(() => () => bridge.close())`，停用/重挂时释放监听；
  - `lib/sidebar-bridge.js` 的 `/health` 增加 `caps: ['qchem-cors']`，`lib/client.js` 的 `discover()` 先收集所有实例、优先选带该 cap 的，找不到才退回第一个。
- 现状：37376 是新代码（caps + ACAO），37373–37375 是本轮之前泄漏的旧实例，**只有重启宿主才会消失**。

**未验证**：能量页 iframe 的最终目视（页面里还是旧 bundle，本轮多次尝试重载渲染进程未成功——DevTools 控制台粘贴+回车时好时坏）。重启一次 DSH 后：只剩一个桥（带 CORS），页面重新加载新 bundle，能量页应直接进 iframe。

## 2026-11-22 · 第 3 轮：三项剩余验收（整页重载后）

页面在 18:10:13 完成整页重载并挂到 37376（带 caps 的新桥），据此完成最后三项真机验收：

1. **能量页**（目视）：切到「能量计算」后 iframe 正常渲染「分子能量工作台」——输入分子 `CCSC(=S)Oc1cccccc1`、预置分子按钮、文件名、计算引擎 `MACE-OFF23-M (GPU, 秒级)`、方法/基组 `快速 B3LYP/def2-SVP (推荐)` 全部在位，不再停在「服务没能启动」。
   - 根因回顾：不是状态机、也不是服务没起，是 `/qchem/*` 反代缺 `Access-Control-Allow-Origin`，跨源响应被浏览器丢弃（上一轮已修）。
2. **产物页**（目视）：标题「产物」、徽章 `16 个工具`、`引擎就绪`、`诊断`/`自检`；一行说明「画结构、出图、改结构都在「编辑器」页；这一页只列产物，避免两套入口。」；下面是过滤框 + 批量 + 最近产物墙 + 刷新 + 看完整结果。重复的 SMILES 输入与「画出来/收藏/体检/投稿图/3D/性质」一排已不存在。
3. **清空确认**（目视 + 实际弹窗）：点「清空」弹出 `清空画布？共 12 个原子，清空后可用「撤销」找回。`，按 Esc 取消后画布保持 12 原子 / 12 键 / 2 片段。

附带确认：画布头部与读数条信息一致（`C12H12 / MW 156.228 / XDLDASNSMGOEMX-UHFFFAOYSA-N` 与 `范围 整张画布 · 分子式 C12H12 · MW 156.23 · logP 3.37 · TPSA 0.0 · HBD/HBA 0/0 · 环/qed 2 / 0.55 · Fsp3 0% · 电荷 0`）。

**至此本轮改版的 P0/P1/P2 全部项均已真机验证。**

## 2026-12-04 · 注入消息补 role
- 位置：`lib/sidebar-bridge.js` `deliver()` 里的 `picked.agent.inject({...})`（原 396 行）。
- 改动：注入体加 `role: 'user'`，并加注释说明成因。
- 原因：DSH 运行时不校验 agent.inject 的消息形状，原样写进 `user/message` 事件；读历史时加载器按
  `MESSAGE_ROLE_BY_TYPE` 要求 `data.role === 'user'`，缺字段即判该会话 corrupt、整条历史打不开。
  2026-12-04 实测：本机 session-2881752b 因 4 条缺 role 的画布快照事件（seq 6732/6807/6903/6939）
  历史加载失败，已按同规则修复。新增注入消息前先确认 role 字段。

## 2026-12-06 · 16 个工具改成按需可见（省 ~3.2k token/请求）

**先量成本**：工具面 124 个工具 / 98,402 字符（≈28.7k token；估法 ASCII 3.7 字符/token、
中文 1.6）。`chem_*` 16 个占 9,667 字符（≈3.4k token，9.8%），拆开是参数 6,481、描述
2,354、名字外壳 832 —— 所以“把描述写短”最多省 700 token，不值得做；要么不出现，要么合并参数。

**改法**：`ctx.tools.register(defineTool(...), { when })` 每个模型 step 求值一次，false 时
整段 schema 不进请求（不是调用被拒）。16 个工具按会话 id 挂闸门，常驻一个 `chem_tools`
（342 字符）：`action="enable"` 记下会话 id，下一个 step 起 16 个工具出现；`action="list"`
只看目录、不改变可见性。闸门在 `lib/tools-gate.js`（纯模块，不 import 宿主包，可脱离 DSH 测）。

**三条约束**（改之前先读 tools-gate.js 顶部注释）：只开不关 —— 工具面是请求前缀，关回去会让
KV cache 从第一个变动的 schema 起失效，重算整段比省下的贵；拿不到会话 id 就放行 —— 宁可多花
token，不能让工具凭空消失；enable 记不住会话时用 latched 兜底 —— 否则闸门永远打不开。

**实测**：`plugin_manager set_plugin include:dsh-chem false→true` 重挂（HMR 不重载宿主插件，
桥启动日志停在改之前，必须重挂）后：本会话 `chem_tools(action="list")` 返回 `enabled:false`；
`enable` 之后下一个 step `chem_props CCO` 正常返回 C2H6O / 46.069。工具面 98,402 → 89,077
字符（−9,325 / −11%），按同一估法约省 3.2k token/请求。单元测试 8 项全过（闸门 7 项 + 模块可导入）。

**没做**：没动 16 个工具的 schema 本身（参数占 67%，合并成路由工具是另一件事，收益约 1.5k）；
没关 `mcp__wincu__*`（26 个工具 24,904 字符，是化学的 2.5 倍，零代码可关）。

**回退**：环境变量 `DSH_CHEM_TOOLS=always` 退回“全部常驻”；或 git revert 这一笔。

**重载须知（2026-12-06 实测，下一个人别踩）**：宿主插件没有 HMR。
`plugin_manager set_plugin enabled=false→true` 只重跑 `apply()`，**不重新 import 模块**
（ESM 按 URL 缓存），而且上一代 `ctx.tools.register` 的注册没有随停用释放。实测重挂后工具面
是 125 个（124 + `chem_tools`）：新注册的 16 个确实被 `when` 隐藏了，但上一代那份无闸门的
注册还在，于是它们仍然可见、也仍然可调 —— 表面上像“闸门没生效”，实际是旧注册泄漏。
**改 `lib/*.js` 必须重启 DSH 才真正生效**；停用/启用只能证明“加载不报错、健康检查通过”。
重启后应看到工具面 124 → 109（16 个隐藏、加回 1 个 `chem_tools`）。

**2026-12-06 追加（真机未通过）**：重挂后 `chem_tools` 报 `enabled:false`，但工具面仍是 125 个
（124 + `chem_tools`），16 个化学工具照旧可见、也照旧可调 —— 同一套 `gate.enabled()`，在
`chem_tools` 的 execute 里是 false，在 `when` 里是 true。差别只在入参：execute 走
`agent.session.id` / `agents.currentInitiator()`，`when` 的上下文里拿不到会话，于是走了
「拿不到会话就放行」的兜底。

已做的补救：两条路径统一成一个 `agentOf()`（会话对象 → `sessionId` → `agents.currentInitiator()`），
并让 `chem_tools(action="list")` 多吐一个 `lastWhen`（`when` 最近一次看到的会话与判定），
重启后一眼能分清是「没会话标识」还是「会话对但没开闸」。

另外排除了一个错误假设：停用插件后 registry 掉到 108 个、零个 chem 名字，说明注册释放是干净的，
不是旧实例泄漏。**这一版在重启前不算验证通过。**

## 2026-12-11 · 删 C–C 键不再留裸碳

**现象**：用删除工具点一根 C–C 键，键断了，两个碳留在画布上，还得再点两次把它们删掉。

**规则**：`model.removeBondAndOrphanCarbons()` —— 只有被删的是 C–C 键时，才清掉因此变成
孤立（degree 0）的碳；杂原子一个都不动（孤立的 O / Cl 可能是故意留下的片段），带电荷或
显式氢数的碳也不动（那是用户设过的信息）。

**接线**：`tools.js` 的 `deleteAt`（删除工具）、`deleteSelection`（Delete 键）与 `main.js`
的 `deleteBond`（键卡片上的「删除这根键」）三处都换成它。

**验证**：8 项单测全过（乙烷 / 丙烷 / C–O / C=C / 带电碳 / 显式氢 / 环内键 / 多键一次删）；
`node --check` 三个文件通过。静态资源带 `cache-control: no-store`，刷新面板即生效。

## 2026-12-11 · 选元素的提示气泡不再压住元素条

**现象**：点元素条上的 S，弹出的「元素工具：点原子改成 S」正好盖在元素条上，后面的 N / F /
Cl / Br / I 全被挡住（用户附图）。

**根因**：toast 是 `position: fixed; bottom: 128px` 的固定底距，而元素条（`#tool-options`）
浮在工具条上方、占 116–156px 那一段 —— 两者本来就重叠，只是平时没东西提醒你去看。

**改法**：`setToolOptions()` 把条的高度写进 `--options-h`（条收起时归零），`#toast-root` 的
`bottom` 改成 `calc(128px + var(--options-h, 0px))`。条在就抬上去，条不在就回原位。

**验证**：381px 复现页里点元素 → 点 S，量到 toast 353–387、元素条 411–450，`overlap:false`，
`--options-h: 45px`。改前 toast 底边在 457，与条重叠。

## 2026-12-11 · 去掉「元素工具：点原子改成 X」提示

用户反馈这行不需要显示。元素条上的高亮 + 工具按钮角标已经说明当前元素，气泡只添乱。
`main.js` 的 `setElement()` 删掉那条 `UI.toast(...)`，其余逻辑不动。

上一笔的 `--options-h`（toast 抬高）保留：别的提示（发送结果、价键警告）仍可能在元素条
打开时出现，那条规则对它们同样有效。

**验证**：重载面板后点元素 → 点 S，可访问性树里不再出现该文本节点，只有元素条重绘与
工具按钮 `元素 S` 的角标变化。

## 2026-12-11 · 首个正式版：文字整理

统一 README、包描述和 16 个工具描述的语气。内容以功能、参数和使用条件为主，删去口语化措辞、
重复说明与宣传性表达；工具名称、参数、默认值、文件路径和功能范围不变。

本次只改文字，没有调整插件结构或计算逻辑。README 同时注明：按需可见在当前宿主中尚未完成
真机验证，实现与诊断记录保留在 2026-12-06 条目中。

## 2026-12-11 · 集成有机命名：结构 ⇄ 名称（第 16 个前向工具 chem_name）

用户提供 `有机命名引擎-20261207.zip`（OPSIN / openclatura / Orthonym 三个开源实现 + 自己写的
`命名.py`、`中文命名.py`、准确率实测），要求把系统命名的代码与规范全部集成进插件。

**新增**
- `engine/core/chem/name.py`：六种动作 en / zh / read / why / check / rule。
  - en：openclatura 0.4.5 出英文 IUPAC 名，同时抓 `AssemblyParts`（内部接口，见下）
  - zh：`nomen_zh.py` 按中国化学会构词规则出中文系统名
  - read：OPSIN 2.10.0 把名字读回结构
  - why：把命名拆成母体/编号/取代基/立体四段，带原子号与 Blue Book 条款号
  - check：名字 ↔ 结构判定（InChIKey 全等）
  - rule：在本地 48 个 OPSIN 规则 XML 上检索后缀、词干、杂环词干
- `engine/core/chem/nomen_zh.py`：中文渲染器。吃结构化字段不吃英文名字符串，
  因为中文按字母序（2017）/次序规则（1980）排、英文按字母序排，两条序不同，
  字符串替换一定排错。带 `_hetero_guard`：融合杂环保留名没命中时拒绝出名字，
  避免把环上杂原子丢掉。
- `engine/core/chem/nomen_data/opsin-xml/`：OPSIN 2.10.0 的 48 个规则 XML 原样收录（524 KB，MIT）。
- `docs/NOMENCLATURE.md`：规范来源、开源实现全景、中文规范差异、覆盖与限制、扩展方式。
- 第二意见：NISPO 0.2.2（纯 RDKit，无 Java）。两个引擎各出一个名字，都送 OPSIN 回读，
  InChIKey 与输入全等的那个才算通过。

**依赖**（已装进 `%LOCALAPPDATA%\dsh-chem\runtime`）：`openclatura==0.4.5`、`nispo==0.2.2`、
`py2opsin==1.3.0`（只借它定位 jar）。名称转结构需要 Java，本机 `java 25.0.1` 实测可用。

**两个坑（写进 docs §7）**
- py2opsin 在 stdout 被重定向时崩：它拿 `sys.stdout.encoding`（None）去 decode 子进程输出，
  抛 TypeError 后再把异常拼进警告字符串，真正的错误反而丢了。所以只借它找 jar，实际 `java -jar`。
- OPSIN 文件模式**每个输入恰好占一行，解析失败是空行**。过滤空行会让后面所有结果错位一位，
  实测把 A 的 SMILES 认成 B 的（200 条里 172 条假 mismatch）。已修。

**验证**（`%LOCALAPPDATA%\dsh-chem\runtime\Scripts\python.exe`）
- 教科书分子 46 条：英文名 46/46，OPSIN 回读 46/46，中文名 46/46。
- ZINC22 抽样 200 条：英文名 200/200，回读一致 195、**错结构 0**、读不回 5（2.5%，小写 s/r 所致）；
  中文名 11/200（缺词走 pending，不做半截翻译）。
- 逐条核对样例：`3-乙基-4-甲基己烷`（order=alpha）↔ `3-甲基-4-乙基己烷`（order=cip，编号同步反向）、
  `2-(4-(2-甲基丙基)苯基)丙酸`、`5,6-二氯-N-(丙-2-炔-1-基)喹啉-3-甲酰胺`。
- `node --check lib/index.js` 通过；`py_compile` 全部模块通过。

**未验证**：宿主是否真能让 `chem_name` 出现在工具面里——本机 DSH 0.2.2-rc.5 的插件无热重载，
需要重启后确认。工具描述与 16→17 的计数已同步到 `lib/index.js` 与 README。

## 2026-12-11 · 命名拆成两套独立代码（英文 / 中文），删掉 1980

用户要求：只要 2017 一套中文，且英文与中文各写一份，不要"英文写完再汉化"。

**结构**
- `engine/core/chem/nomen_skeleton.py`（新）：感知 + 选择。分子 → `Skeleton`，
  里面只有语义键（`methyl`、`oic_acid`）和位号，没有任何语言的词。取代基短语解析成
  `Node` 树（`4-(2-methylpropyl)phenyl` → phenyl 挂一个带位号 2 的 methylpropyl）。
- `engine/core/chem/nomen_en.py`（新）：英文装配。自带 STEM_EN / SUFFIX_EN /
  PREFIX_EN / MULT_EN，自己处理省 e、倍乘词 a、ene 在 yne 前、位号省略。
  超出词表返回 None，由门面退回 openclatura 成品名并标注 `assembler`。
- `engine/core/chem/nomen_zh.py`（重写）：中文装配。自带中文词表与 2017 构词规则
  （字母序、位号进母体、双/三 加括号、烷的去留）。缺词即 `pending`，不兜底。
- `engine/core/chem/name.py`（重写）：只做门面——动作分发、OPSIN 回读校验、
  规则词表、Blue Book 索引。

**删掉的**：`order`（alpha/cip）、`style`（infix/prefix）、`dialect`（c2017/c1980）
三个开关，以及 CIP 次序规则比较器、位号反向重编号、1980 用字表。工具参数同步精简。

**修掉的三个错（都会产出错名字，属安全类）**
- 复杂取代基按 `node.key` 合并 → 两个不同的复杂取代基被当成同一个，输出 `bis(...)`。
  改用原始短语 `node.raw` 作合并键。
- 酯的捷径不看其它取代基 → 一个复杂苯甲酸酯被写成 `methyl benzoate`。
  加条件：无其它取代基、无重键。
- `_render_node` 遇到空词条返回空串 → 名字里凭空少一段。改为抛 `MissingWord`。

**新增检验脚本**：`docs/nomen-check.py`，59 个教科书分子逐条输出
「英文自装 / 与引擎是否一致 / OPSIN 回读 / 中文」。

**验证**
- 教科书 59 条：回读 59/59、中文 59/59、自装英文与引擎逐字一致 58/59
  （唯一差异 `1-phenylethanone` vs `1-phenylethan-1-one`，两者都合法）。
- 《大学化学》2020, 35(7):130-141 原文三组 2017 实例逐字命中：
  `3-乙基-4-甲基己烷`、`3-乙基-2,5-二甲基己烷`、`5-乙基-3,7-二甲基十一烷`。
- ZINC22 抽样 200 条：回读一致 195、**错结构 0**；自装覆盖 1 条（其余退回引擎）。
- `node --check lib/index.js` 与全部模块 `py_compile` 通过。

**未验证**：宿主重启后 `chem_name` 的参数是否与声明一致（插件无热重载）。

## 2026-12-11 · 复杂中文命名检验：补酯、环上羧酸、位号判据

用户要求检验更复杂的中文命名。新增 `docs/nomen-check-advanced.py`（35 条），
逐条给期望中文名与回读状态。

**修掉的四个错**
- **酯没实现**：`oate` 后缀不在词表，五条酯全部缺词。补一条独立路径——酸的骨架照常拼，
  酯基位号不写，烷基来自 `front`，中文排成 酸+烷基+酯（`2-羟基丙酸乙酯`），
  英文排成 烷基+酸酯（`ethyl 2-hydroxypropanoate`）。酯还要带上酸部分的不饱和键
  （`2-甲基丙-2-烯酸甲酯`）。
- **主官能团位号该写没写**：`2-甲氧基乙烷-1-醇` 被写成 `2-甲氧基乙醇`、`2-氨基乙烷-1-醇`
  被写成 `2-氨基乙醇`。规则改成"有取代基就写主官能团位号"。
- **环上羧酸位号被链端规则误杀**：`吡啶-3-羧酸` 变成 `吡啶羧酸`、`对苯二甲酸` 变成
  `苯二羧酸`。链端后缀（-酸/-醛/-腈）才一律省位号，环上的羧酸/磺酸/甲醛要看有没有取代基。
  顺带修好保留名分支漏乘倍乘词的问题（`苯-1,4-二羧酸`）。
- **环母体丢了"烷"**：`环己烷羧酸` 被写成 `环己羧酸`。环母体接羧酸/磺酸类后缀要保留烷。

**新增**：`action=read` / `check` 收到中文字符直接报 `chinese-name-unsupported`，
不假装解析（OPSIN 只认英文 IUPAC 名）。`action=en` 在引擎给了名字但没有结构化字段时
（联苯这类走另一条装配路径）仍返回英文名，并注明中文装配不可用。

**验证**
- 基础 59 条：回读 59/59、中文 59/59、自装英文与引擎逐字一致 **59/59**（上一版 58/59）。
- 复杂 35 条：命中 35/35、缺词 0、回读 35/35、自装英文 34/35。
- 另测 16 条稠环/杂环/桥环（萘-2-醇、双环[2.2.1]庚烷-2-醇、哌啶、吗啉、咪唑、
  1,4-二氧杂环己烷等）全部通过；联苯因 openclatura 不给结构化字段，中文不可用（已注明）。
- `py_compile` 全部模块通过。

## 2026-12-14 · 升到 DSH 0.3.0-rc.1/rc.2（0.4.0 → 0.5.0）

宿主从 0.2.x 升到 0.3.0-rc.2 后，`dsh-chem@0.4.0` 被按 `incompatible-version` 整包跳过
（`requirements {"@deepseek-ai/dsh":"^0.2.0-rc.2"}`），17 个工具与右栏面板全部消失。本轮把它拉回 0.3.x。

**改了哪几处**

| 文件 | 改动 | 为什么 |
|---|---|---|
| `package.json` | 版本 0.4.0 → 0.5.0；新增 `engines.dsh: "^0.3.0-rc.1"`；peer 两条同步到 `^0.3.0-rc.1`；`dsh.compatibility.dshReleases` 换成 0.3.0-rc.1 / rc.2 | 0.3.0 的兼容门禁**只读** `engines.dsh`（存在时 peer 被忽略）。`^0.3.0-rc.1` 同时接受 rc.1、rc.2 与后续 0.3.x。`dshReleases` 在 0.3.0-rc.2 的 asar 里 0 命中，已不是门禁，只作人读记录 |
| `lib/index.js` | 去掉 `import { createGate }`、`{ when: whenVisible }`、`agentOf/agentOfExec/whenVisible`、`gate` 返回值；`chem_tools` 改为目录（`list`）+ 幂等确认（`enable`，回 `resident:true`） | `register(tool, { when })` 在 0.2.3-alpha.2 被移除；替代品 `AgentToolRegistry` 在 0.3.0-rc.2 只以 `export type` 出现，插件无法构造，宿主也没有给第三方的按 Agent 隐藏工具接口 |
| `lib/tools-gate.js` | 删除 | 唯一使用方是上面的 `when` 通路，删掉避免死代码 |
| `lib/client.js` | 页签正文槽位不再传自定义 `inject: (sessionId) => ({sessionId})` | 0.3 的 `sidebar.right.pane.tab` 是 `scope:'session'`，`sessionId` 由 standard props 直接给；槽位声明的 `inject` 形如 `SidebarRightTabInjected`（hooks），自己写的函数式 inject 已不对口。`Panel` 本就优先读 standard props |
| `README.md` | 「按需开启」段改成「工具常驻」+ 新增「兼容性」小节 | 原段落的开关在 0.3 里不存在了，不能再教人先开闸 |
| `~/.dsh/skills/chem-draw-tool/SKILL.md` | 去掉「先开闸」、工具数 16 → 17 | 同上，技能里的口径要和插件一致 |

**没动的**：17 个工具的参数与描述、Python 引擎、面板前端（web/）、桥（sidebar-bridge.js）、
本轮只做兼容性最小改动。

**验证**
- 探针 profile（`profiles/_chemprobe` = 出厂 web 模板 + `link:` 本目录，DSH 0.3.0-rc.2）：
  `dsh --profile _chemprobe --dump-config` 组出 `# == dsh-chem` 行，无 `skipping profile bundle`；
  启动宿主后 stdout 只有一行 URL、stderr 为空；
  `GET 127.0.0.1:37373/health` → `{"ok":true,"plugin":"dsh-chem","caps":["qchem-cors"]}`，
  说明 `apply()` 跑到桥监听这一段，import 与工具注册都没抛。
- 反向对照（同一探针，把 `engines.dsh` 临时写回 `^0.2.0-rc.2`）：
  `dsh: skipping profile bundle "dsh-chem": ... requirements {"engines.dsh":"^0.2.0-rc.2"}`；
  改回 `^0.3.0-rc.1` 后恢复。**这条证明门禁读的就是 `engines.dsh`**。
- 离线契约测试（假 ctx + 插件自带的 dsh-tools stub，`node scratch/contract.mjs`）：
  注册 18 个工具（17 + `chem_tools`），每个 `parameters` 都是「参数名 → 值 schema」且带 `type`
  （写成原始 JSON Schema 会在 defineTool 里抛 JsonSchemaError，2026-11-21 踩过）；
  源码里 `{ when:` 与 `tools-gate` 均 0 命中；`chem_tools(list)` 列出 17 条，`enable` 回 `resident:true`；
  `runtime.ready=true`，桥绑 37373。
- `node --check lib/index.js` / `lib/client.js` 均为 0。

**未验证（需要重启桌面宿主）**
- 桌面 profile 里的 `dsh-chem` 是否已恢复 active：宿主只在启动时读接线，同一进程里的
  `plugin_manager` 重挂对本次改动无效，必须重启 DeepSeek Harness。
- 右栏「化学绘图」页签正文是否渲染：客户端 bundle 在页面加载时拼接，要在重启后的宿主里
  重载页面，看 `%LOCALAPPDATA%\dsh-chem\logs\panel.log` 的五步（inject/type/pane/qchem/settings）。
- 去掉自定义 `inject` 之后，「发送到对话」在多会话同时打开时是否还能拿到正确 sessionId
  （面板读 `props.sessionId`，但 standard props 真给了什么，要真机点一次才知道）。

**回滚**：`git revert` 这一笔即可回到 0.4.0；0.4.0 只适用于 DSH 0.2.x。

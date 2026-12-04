# dsh-chem 旧前端技术盘点（INVENTORY-LEGACY-FE）

> 只读盘点对象：`plugins/dsh-chem/web/` 六个文件，合计 180 KB / 4 808 行。宿主壳层 `lib/client.js` 与桥
> `lib/sidebar-bridge.js`、`lib/canvas.js`、引擎 `engine/core/chem/edit.py` 只在需要确认接口契约时引用，
> 不在复用范围。所有行号以 2026-11-27 工作区里的文件为准。

## 0. 结论（先看这五条）

1. **`web/molecule.js` 整体原样复用**。它 1 233 行里没有一行 DOM、没有依赖、是纯 ESM 函数库，
   数据模型 + 几何 + molfile 往返 + SVG 出图全在里面（`molecule.js:1-10` 的自我声明与实测一致：
   全文件 0 处 `document`/`window`/`fetch`/`localStorage`）。这是这次重构唯一不用重写的文件。
2. **`web/editor.js` 的交互层必须重写，但它不是废物**：与桥通信（发现/重试/错误语义）、保存三级退让、
   3D 正交投影、出图流水线这四段可以直接抽走，合计约 300 行是净收益；剩下的状态机、工具栏拼装、
   快捷键、渲染循环（约 1 100 行）建议丢弃后按新架构重写。
3. **`web/extras.js` 一半可抽一半必须重写**：几何/排版/批量/构象这六段（约 300 行）与 DOM 无关，
   可移植；`mount()` 里的 DOM 拼装、捕获阶段抢事件、双 700 ms 轮询、244 px 固定坞宽必须重写。
4. **`web/session.js` 的同步协议思路可留（rev 比较 + 乐观写 + 800 ms debounce 回推），实现必须重写**，
   因为它在两个地方会丢数据：不发 `labels`（每次同步把 agent 打的标签清空）、冲突后不再重试。
5. **`web/editor.css` 与 `web/editor.html` 建议整套重写**，只保留色板变量（`editor.css:7-30`）
   与「点阵纸 + 深色画布」的观感（`editor.css:283-303`）。现布局在 380–460 px 侧栏里必然挤压：
   左轨固定 52 px（`editor.css:184`）+ 工具坞固定 244 px（`extras.js:873`）后，画布只剩 84–164 px。

风险总评：**旧前端的核心资产是几何与渲染这套纯函数，最大的负债是交互层与 DOM/CSS 的深度耦合，
以及三处会静默丢数据/静默失效的桥接逻辑**（见 §10 P0-1~P0-4）。

---

## 1. 文件速览（每个文件三行）

### 1.1 `web/molecule.js` — 纯内核，1 233 行 / 50.7 KB（代码 1 078 行）

- 职责：文档模型、价键与隐式氢、连通分量、几何（键角吸附/环/稠环凯库勒）、molfile 双向、SVG 生成。
- 依赖：无。不碰 DOM，可在 Node 里直接 `import` 做单测（`molecule.js:1-10`）。
- 结论：**原样复用**；唯一要接受的设计约束是「只出 Kekulé 结构、SVG 是字符串、渲染是整棵树重建」。

### 1.2 `web/editor.js` — 交互层，1 700 行 / 64.7 KB（代码 1 480 行）

- 职责：指针/键盘状态机、工具栏与参数条拼装、渲染循环（调 `M.toSVG` → `innerHTML`）、引擎回路、
  导入导出、命名卡、3D 投影、`window.__editor` 调试面。
- 依赖：`molecule.js`；桥 `http://127.0.0.1:37373-37376` 的 `/health`、`/state`、`/edit`；`postMessage` 保存契约。
- 结论：**交互层重写**，抽取 4 段（发现/请求、保存退让、3D 投影、出图）与 3 个思路（预览文档、
  内联输入、ResizeObserver 二次居中）。

### 1.3 `web/extras.js` — 多分子扩展坞，940 行 / 37.5 KB（代码 823 行）

- 职责：连通分量级选择/拖动/复制/删除、对齐与等距、片段插入（模板+官能团）、性质条、共同骨架高亮、
  多构象浏览、反应排版、批量出图、写 Word/PPT。
- 依赖：只能通过 `window.__editor`（`state`/`view`/`render`/`M`/`edit`/`pushHistory`/`afterEdit`/`saveBytes`）+ `/office`。
- 结论：**算法段可抽，DOM 段重写**；同时它自带两个功能级 bug（见 §10 P1-9、P1-10）。

### 1.4 `web/session.js` — 会话联动，155 行 / 4.6 KB（代码 135 行）

- 职责：1.5 s 轮询 `/canvas`、800 ms debounce 回推、`/handoff` 提交、「发到会话」按钮与同步胶囊。
- 依赖：`window.__editor.doc`、`window.__chemExtras.selectedDoc()/note()`、`/canvas`、`/handoff`。
- 结论：**协议留、实现重写**（labels 丢失、冲突不重试、apply 会污染撤销栈并重置视口）。

### 1.5 `web/editor.css` — 样式，646 行 / 15.9 KB（代码 576 行）

- 职责：DSH 深色主题变量、顶栏/左轨/画布/读数条/命名卡/操作条/折叠面板/工具坞兜底样式。
- 依赖：无（`:root` 变量自带 fallback，`extras.js` 注入的坞样式也用 `var(--line, #2a2a2a)` 形式）。
- 结论：**重写**；保留 tokens 与画布点阵，删掉 52 px 固定轨与 6 列模板网格这类窄栏杀手。

### 1.6 `web/editor.html` — DOM 骨架，134 行 / 6.0 KB

- 职责：顶栏（命名/3D/.xyz/.mol/两个状态胶囊）、左轨容器、参数条、画布+HUD+缩放条、读数条、命名卡、
  操作条、两个 `<details>`（导入导出 / 校验结果）、底栏；末尾挂三个模块脚本。
- 依赖：`/web/editor.css?v=19`、`/web/editor.js?v=2`、`/web/session.js?v=1`、`/web/extras.js?v=6`。
- 结论：**重写**；但 `#formula/#mw/#ik/#issues`、`#hist`、`#ioOut`、`#findings` 这套信息层级值得照搬。

---

## 2. 数据模型

### 2.1 文档结构

`doc = { version: 1, atoms[], bonds[], arrows[], texts[], shapes[] }`（`molecule.js:39-41`，版本常量 `:11`）。
全部坐标是**文档单位**，1.0 = 一根标准键长；只在 molfile 边界乘除 1.5 Å（`molecule.js:8-9, 702, 717-718, 763-764`）。

| 实体 | 字段 | 出处 | 说明 |
|---|---|---|---|
| atom | `id:number, el, x, y, charge:number, radical:number, isotope:number, label:string, h:number\|null` | `molecule.js:84-92`；反序列化白名单 `:53-58` | `h` 是显式氢覆盖值，UI 从不写；`label` 是画在原子上的任意文字（R 基用） |
| bond | `id:number, a:number, b:number, order:1\|2\|3, stereo:0\|1\|6` | `molecule.js:120`，`STEREO` `:36` | `stereo` 1=实心楔形、6=虚线楔形；**只有键上有立体，原子没有 parity** |
| arrow | `id, kind:'react'\|'equil'\|'retro'\|'curve', x1,y1,x2,y2, color?, bow?, top?, bottom?` | 渲染 `:1051-1102`；创建 `editor.js:691-692` | `top/bottom` 是箭头上/下文字，UI 从不写 |
| text | `id, x, y, text, size:number, anchor?('start'\|'middle'\|'end'), color?, font?` | 渲染 `:1169-1186`；创建 `editor.js:443` | UI 只写 `{size:1}` |
| shape | `id, kind:'rect'\|'ellipse'\|'line', pts:[[x,y],...], dash:0\|5, color?` | 渲染 `:1025-1049`；创建 `editor.js:701-702` | 形状工具在 UI 里**不可达**（见 §4.2） |

### 2.2 表达方式的具体事实

- **电荷**：原子上的整数 `charge`，用文字画在右上（`+`、`−`、`2+`/`2−`，`molecule.js:280-285, 1148-1152`）。
  价态上限做特例：`N+`→4、`O-`→1、`O+`→3、带电 `C`→3（`:244-252`）。
- **同位素**：数字 `isotope`，画在左上（`:1157-1161`）。**自由基**：数字 `radical`，画成右上小圆点（`:1153-1156`）。
- **芳香性：完全没有标记位**。文档里只有 `order`，芳香环一律以「交替双键（凯库勒式）」表达，
  渲染端没有「环内圆圈」这一分支（全文无 aromatic 相关代码）。`fromMolfile` 把 `order>=4` 降级成 1（`:777`）。
- **立体**：只有键级 `stereo`；`atom.stereoFlag` 在渲染端被读取（`:1162-1166`，画 `(R)`/`(S)`），
  但 web/ 三个文件里**没有任何一处写入它** —— 只有外部 payload 塞进来才会显示。
- **隐式氢**：`implicitH = 价态上限 − 键级和`，下限 0（`:255-262`）；`atomLabel` 把它们拼进标签（`:265-278`）。
  碳只在「孤立无键」时显示 `C`，成键碳是骨架顶点（`:268-274`）——这条是踩过坑的（注释 `:269-271`）。
- **id 生成**：每类实体各自 `max(id)+1`（`nextId` `:72-76`）。**删除最大 id 后再新建会复用该 id**，
  任何按 id 做外部映射的地方（引擎 findings 的原子下标、agent 侧 diff）都要自己防重。

### 2.3 undo/redo：全量 JSON 快照，不是命令

- 栈项为 `{label, snap: JSON.stringify(doc)}`，`MAX_UNDO = 60`（`molecule.js:37, 810-814`）；超出从头部 `shift()`。
- 语义是「**压入改动前**的快照」：`pushHistory()` 在变更前调用（`editor.js:137-141`），撤销时把当前文档塞进
  redo 栈再返回旧文档（`molecule.js:818-830`）。
- redo 栈**没有上限**，但会被 `pushHistory` 清空（`editor.js:139`），实际增长受 60 步约束。
- `label` 只存不显示：底栏只显示条数（`editor.js:143-147`）。
- 粒度问题：一次拖擦会把每条命中的实体各压一格（`editor.js:645-648 → 598-605`），
  拖动/框选则是一格（`ensureHistory` `:385-389`）。

### 2.4 canvas 文档（多分子 / labels / rev）

- **面板侧没有「片段对象」**。多分子就是同一份扁平 `atoms/bonds` 里的若干连通分量，
  由 `fragments()` 用 DFS 现算（`molecule.js:329-354`）。片段顺序 = 原子数组里首次遇到的顺序，
  **不稳定**：删一个原子可能改变后续所有片段的下标。
  依赖片段序的地方有两个，都会因此指错分子：`batchExport` 按 `mol-1..N` 命名（`extras.js:496`）、
  `reactionLayout` 把「最后一个片段」当产物（`extras.js:632`）。
- **桥侧**才是真源：`canvas.json = {rev, doc, updatedAt, source, labels[]}`（`canvas.js:239-267`），
  写入走 `rev` 比较（乐观锁，冲突返回 `{ok:false, conflict:true, rev}`，`canvas.js:251-256`），
  每次覆盖前把上一版归档成 `history/rev-N.json`，只留 20 版（`canvas.js:299-302`）。
- `labels` 是与片段下标对齐的字符串数组，由 agent 侧工具写入（`index.js:324, 355-356`）。
  **面板既不读也不写它**：`session.js:95-99` 的 POST body 没有 `labels` 字段，
  而 `canvas.js:263` 是 `Array.isArray(options.labels) ? options.labels : []` —— 于是每次面板同步都把标签清空。

---

## 3. 渲染

### 3.1 技术选择

**SVG 字符串，不是 canvas、不是 WebGL、不是框架。** 每次重画用 `innerHTML` 整串替换（`editor.js:190`），
导出走同一段代码（`molecule.js:989-990` 的注释与实测一致：屏幕与导出只差视口参数）。

- 主入口：`toSVG(doc, {unit, ox, oy, width, height, dark, bg, labelBg, selection, hover, flagged, grid, thickness, fontSize})`（`molecule.js:991-1195`）。
- 屏幕参数：`unit` 默认 34 px/键、`ox/oy` 平移（`editor.js:128, 180-186`）。
- 导出参数：`toExportSVG`（`molecule.js:1199-1233`）按物理宽 `widthMm` + `dpi` 反算像素与 `unit`，返回 `{svg, px, pxHeight, widthMm, heightMm, dpi, scale}`。

### 3.2 一根键怎么画（`bondPath`，`molecule.js:918-987`）

| 项 | 规则 | 出处 |
|---|---|---|
| 基础线宽 | `thickness = max(1.1, unit*0.052)`（unit 34 时 ≈1.77 px） | `:1008` |
| 端点缩进 | 只有该端**画了标签**才缩 `thickness*0.9`；C 顶点不缩，保证顶点闭合 | `:933-940` |
| 单键 | 一条 `M…L…` | `:986` |
| 双键 | 轴线 + 一条平行线，偏移 `max(thickness*3.2, unit*0.13)`（≈5.7 px） | `:963-980` |
| 双键内侧判定 | BFS 找含该键的最短环，取环质心，按符号定 ±1（`bondRingCenter`） | `:880-910, 966-973` |
| 三键 | 轴线 ± `thickness*2.1`（≈3.7 px） | `:981-985` |
| 楔形（stereo=1） | 实心三角，宽端在 b，宽 `thickness*3.0`、a 端收窄到 10% | `:942-949` |
| 虚线楔形（stereo=6） | 7 段垂直于键轴的短线，半宽随 t 线性放大到 `thickness*1.5` | `:950-962` |

### 3.3 原子与标签

- 字号：`fontSize = clamp(unit*0.46, 9, 19)`（unit 34 时 ≈15.6 px）（`:1009`）。
- 标签底块：`width = len*fontSize*0.62 + fontSize*0.34`、`height = fontSize*1.32`，
  用不透明 `labelBg`（深色画布单独传 `#0c0c0c`）盖住穿过的键（`:1139-1143`，`editor.js:185`）。
- 居中：文字 `text-anchor="middle"`、`x = 原子像素 x`、`y = py + fontSize*0.36`（`:1144-1146`）。
- 电荷：`+0.2*unit, -0.15*unit`，字号 `0.74*fontSize`（`:1148-1152`）。
- 自由基点：`r = 0.055*unit`，位置 `+0.24*unit, -0.20*unit`（`:1153-1156`）。
- 同位素：`-0.21*unit, -0.16*unit`，字号 `0.66*fontSize`，弱化色（`:1157-1161`）。
- 选中/悬停：原子画 `r = 0.24*unit` 圆环（蓝 `#3b82f6` / 悬停橙 `#f59e0b`）；被 findings 命中的原子画
  `r = 0.34*unit` 的红色虚线环（`:1128-1138`）。键的选中/悬停是把整条键换成强调色重画（`:1106-1116`）。
- 深/浅两套色：`COLORS`（白底导出）与 `DARK_COLORS`（深色画布），`atomColor(atom, dark)` 选表（`:22-34, 287-290`）。

### 3.4 坐标从哪来

- **本地面**：模板/环是本地几何算的（`polygon` `:510-517`、`ringRadius = bond/(2sin(π/n))` `:519-521`）；
  稠环用「共享边中点沿外法向量边心距」定位环心（`buildFused` `:586-636`，注释说明用外接半径会撑开）；
  稠环双键用回溯搜索满足「每个芳碳恰好一根双键、五元环杂原子为吡咯型」的方案（`kekulizeFused` `:641-688`）。
- **外部面**：所有外来坐标都经过 molblock 回来（RDKit `rdDepictor.Compute2DCoords(canonOrient=True)`，
  `edit.py:144-145`），再由 `fromMolfile` 除 1.5 归一（`molecule.js:747-796`）。触发点三处：
  清洁布局 `editor.js:916-939`、导入 `:950-972, 988-1019`、识别图片 `:996`。
- **吸附**：拉键时 15° 一档（`snapAngle` `:481-489`），长度四舍五入到整数单位（`editor.js:675-682`）。
- 有一条被弃用的「折线链」算法 `chainPoints`（`molecule.js:492-508`，修正过「链跑过鼠标」的老 bug），
  现在**没有任何调用点**（`M.chainPoints` 出现 0 次）——拖拽已改为只生成一根键。

### 3.5 坐标变换公式

```
屏幕 px      = ox + x * unit            （y 同式，见 toSVG 内所有 px/py）
世界坐标      = (clientX - rect.left - ox) / unit
                （editor.js:377-383；同一公式在 :167-173 重复了一份且未被调用）
滚轮缩放      : unit' = clamp(unit*factor, 8, 160)，ox' = px - worldX*unit'（:732-743）
按钮缩放      : 同上，锚点取画布中心（:1528-1537）
适应窗口      : unit = clamp(min((W-68)/w, (H-68)/h), 14, 90)，ox = W/2 - cx*unit（:155-165）
导出          : unit 固定 34，ox = -bounds.x1*unit + pad（pad = unit*0.35*2）（molecule.js:1205-1213）
```

注意 `unit` 是「每根键多少像素」，不是缩放倍率；缩放上下限在代码里存在两套（8–160 与 14–90）。

---

## 4. 命中测试与交互状态机

### 4.1 命中测试（`molecule.js:421-473`）

优先级严格为 **原子 → 键 → 箭头 → 文字 → 形状**（`hitAny` `:454-473`），命中半径都是文档单位：

| 对象 | 半径 | 出处 |
|---|---|---|
| 原子 | 0.3（≈10 px @unit34） | `:421-429` |
| 键 | 0.22（点到线段垂距） | `:441-452`，距离函数 `:431-439` |
| 箭头 | 0.3 | `:459-462` |
| 文字 | 矩形 ±1.4 / ±0.5 | `:463-465` |
| 形状 | 0.22 | `:466-471` |

特例：拉键落点时找目标原子用 **0.45**（`editor.js:676`，比默认宽，为了好接）；
键模式下点击「离端点 > 0.18」才算点键、≤0.18 算从端点起拉新键（`:516-533`）。

### 4.2 模式与状态

`state`（`editor.js:105-126`）+ `view`（`:128`）+ 四个模块级变量：`panning`（`:374`）、`spaceHeld`（`:375`）、
`rotating3d`（`:457`）、`analyzeTimer`（`:795`）。`state.drag.kind ∈ {move, band, bond, bond-pending, arrow, shape, erasing}`。

七个模式（`MODES` `:81-89`）：`select / bond / atom / ring / eraser / text / arrow`。
**第八个 `shape` 在 `buildContext`（`:325-327`）、`onPointerDown`（`:592-595`）、`onPointerUp`（`:697-705`）、
`previewDoc`（`:410-412`）里都实现了，但不在 `MODES` 里，URL `?mode=` 也被 `MODES.some` 过滤（`:1657-1660`）——
即「框/椭圆/线/虚线」四种形状在当前 UI 里完全不可达。**

### 4.3 各模式的操作序列

**bond（默认模式，`editor.js:511-547`）**
1. `pointerdown`：先 `hitBond`；命中且距最近端点 > 0.18 → `pushHistory('bond-order')` + `cycleBond(shift 走立体)` + 立即返回（`:516-533`）。
2. 命中原子 → 进入 `drag.kind='bond'`，记 `from`（`:535-546`）。
3. 空白处 → 进入 `drag.kind='bond-pending'`，不立刻落碳（`:538-543`）。
4. `pointermove`：只更新 `drag.x/y` 并 `render()`（`:629-649`）。
5. `pointerup`（`:660-686`）：
   - `bond-pending` 且位移 < **0.35** → 取消（不留原子）；
   - 否则在起点落一个 C（`atom('C')`），转成 `bond` 流程；
   - `bond` 且距起点 < **0.35** → 取消；
   - 15° 吸附 → `hitAtom(…,0.45)` 找目标 → 没找到就按「吸附方向 + 整数单位长度」新建 C；
   - `addBond(order = stereo ? 1 : state.order, stereo)`，`afterEdit('bond')`。

**atom（`:549-561`）**
1. `pushHistory('atom')` 无条件先压（即便点空失败也会多一格，属瑕疵）。
2. 命中原子 → `setAtom({el, label: el==='R'?'R':''})`（改元素，不新建）。
3. 未命中 → `addAtom(x,y,element)`；并在 HUD 提示「孤立原子是小点」。

**ring（`:563-571`）**：`pushHistory` → `placeTemplate(doc, template, x, y)` → 清空选择 → `afterEdit`。
模板共 18 个（`molecule.js:525-544`），含 3 个稠环（萘/喹啉/吲哚）。

**eraser（`:573-577, 598-605, 645-648`）**：`pointerdown` 擦一次并进入 `erasing`；
`pointermove` 每命中一个实体就 `pushHistory` + 删除一次（**一次拖擦 = N 条历史，见 §10 P0-4**）。

**text（`:579-585, 420-455`）**：在点击位置插入一个绝对定位 `<input>`（`#canvas` 的子节点），
60 ms 后 `focus()`（`:434`，注释说明同步 focus 会被 canvas 的 tabindex 抢走）；
Enter 提交、Esc 取消、**没有 blur 提交**（`:452-454` 解释了原因）；提交后往 `doc.texts` push 一条 `{size:1}`。

**arrow（`:587-590, 688-695`）**：拖出长度 ≥ 0.3 才落一条箭头，`kind` 取参数条四种之一。

**select（`:483-509, 707-727）**
1. 点原子：Shift 切换、非 Shift 且未选中则单选；随后进入 `drag.kind='move'`（`:484-492`）。
2. 点键：Shift 切换 / 单选，**不可拖动**（`:493-500`）。
3. 点箭头/文字/形状：整体替换选择，不可拖动（`:501-502`）。
4. 点空白：清空选择 + 进入 `drag.kind='band'`（`:503-506`）。
5. `move`：位移 > 0.02 才记历史，然后 `moveEntities` 用「增量位移」移动（`:633-643`）。
6. `band`：`pointerup` 时按**原子中心在内**、**键中点在内**收集（`:707-727`），不含箭头/文字/形状。

**平移与缩放**：右键拖（`:466-473`）、中键/Alt/按住 Space（`:475-479`）、滚轮缩放（`:732-743`）。
右键菜单被全局 `preventDefault`（`:1545`），所以面板里没有右键菜单。

**分子模式（`extras.js:124-195`）**：在 `#canvas` 上用**捕获阶段**监听并 `stopPropagation`，
先于内核接管 `pointerdown`；点原子/键 → 选中整个连通分量 → 记录 `pre` 快照 → 位移 > 0.12 才压历史，
按「起点快照 + 总位移」写回坐标（不是增量累加），并 `setPointerCapture`。

### 4.4 完整快捷键表

| 按键 | 生效条件 | 行为 | 出处 |
|---|---|---|---|
| `v` | 非输入框 | 选择工具 | `:785-786`（表 `:81-89`） |
| `b` | 〃 | 键工具 | 同上 |
| `a` | 〃 | 原子工具 | 同上 |
| `r` | 〃 | 环工具 | 同上 |
| `e` | 〃 | 擦除工具 | 同上 |
| `t` | 〃 | 文字工具 | 同上 |
| `w` | 〃 | 箭头工具 | 同上 |
| `1` / `2` / `3` | bond 模式 | 单/双/三键（清掉 stereo） | `:777-783` |
| `Ctrl+Z` / `Ctrl+Shift+Z` | 非输入框 | 撤销 / 重做 | `:750-755` |
| `Ctrl+Y` | 〃 | 重做 | `:756-761` |
| `Delete` / `Backspace` | 有选中 | 删除选中实体（删原子连带删键） | `:762-770` |
| `Esc` | 〃 | 清空选择 + 打断拖拽 | `:771-776` |
| `Space`（按住） | 〃 | 进入平移态（与拖拽组合） | `:748, 789-791` |
| 滚轮 | 悬停画布 | 以指针为锚缩放 | `:732-743` |
| 右键拖 / 中键拖 / `Alt`+拖 | 悬停画布 | 平移 | `:466-479` |
| `Shift`+点击 | select 模式 | 加/减选 | `:486-500` |
| `Shift`+点击键 | bond 模式 | 循环 楔形→虚线→无 | `:529-531` |
| `Enter` / `Esc` | 内联文字框 | 提交 / 取消 | `:447-451` |
| `Enter` | `#source` 输入框 | 载入 | `:1483-1485` |

**没有**：`Ctrl+A`（全选）、`Ctrl+C/V`（复制粘贴）、`Ctrl+S`、任何工具坞快捷键、任何右键菜单。

---

## 5. 与本地桥的往返

### 5.1 总表（web/ 六个文件里的全部网络调用）

| # | 调用点 | 方法 + URL | payload | 消费的返回字段 | 失败表现 |
|---|---|---|---|---|---|
| 1 | `editor.js:15-36` | GET `/health`（候选：`location.origin` → `127.0.0.1:37373/4/5/6`） | 无 | `body.plugin === 'dsh-chem'` | 静默跳过该候选；全失败返回 `null` |
| 2 | `editor.js:828-842` | GET `/state` | 无 | `runtime.ok`、`runtime.packages.rdkit` | 胶囊显示「桥未响应/断开」 |
| 3 | `editor.js:38-56` | POST `/edit` | `{action, ...}` | 见 §5.2 | 抛 `Error(failure.message)` |
| 4 | `session.js:134` | GET `/canvas` | 无 | `ok, rev, doc`（`updatedAt/source/labels` 未用） | `tick` 内静默（`:142-144`） |
| 5 | `session.js:95-99` | POST `/canvas` | `{rev, doc, source:'panel'}`（**缺 labels**） | `ok, rev, conflict` | 胶囊「同步被拒/失败」 |
| 6 | `session.js:63-72` | POST `/handoff` | `{rev, doc, note, source:'panel'}` | `ok` | 胶囊「提交失败」 |
| 7 | `extras.js:673-677` | POST `/office`（相对 origin） | `{kind:'docx'\|'pptx', smiles, title:'结构式', widthMm:85, dpi:600}` | `ok, path, bytes`；失败读 `failure.message` / `error` | 写进 `#x-log` |
| 8 | `editor.html:130-132` | GET `/editor`、`/web/*`（文档与资源） | — | — | — |
| 9 | `editor.js:1516` | `window.open(origin + '/editor')` | — | — | 新窗口（用于让保存走系统另存为） |

`/qchem*`、`/files`、`/read`、`/artifacts`、`/call`、`/diag`、`/canvas/history`、`/canvas/rollback`、`/client-mounted`
**都不是 iframe 前端调的**：它们属于宿主壳层 `client.js`（`/diag` `/state` `/artifacts` `/call` `/qchem/*`）
或 agent 侧工具。重构时不要把这几条算进前端契约。

### 5.2 `/edit` 的 action 明细（前端实际发出的 11 种）

桥侧白名单 `EDIT_ACTIONS` 共 13 个动作（`sidebar-bridge.js:144`），与 `edit.py:870-882` 的处理器一一对应；
其中 `merge`、`split` 前端从不调用。
信封统一为 `{ok, channel, data, evidence, action, elapsed_ms}`，失败为 `{ok:false, failure:{code,message,hint}}`。

| action | 前端调用点 | 额外 payload | 消费的 `data` 字段 | 用途 |
|---|---|---|---|---|
| `analyze` | `editor.js:856`、`extras.js:441` | `mol` | `mw, inchikey, formula, smiles, findings[{severity,code,message,atoms[],hint}], sanitized, names{system,system_en,trivial,chinese,english}`, `logp, tpsa, hbd, hba, rings, qed, charge`（性质条） | 体检 + 读数条 + 性质 |
| `layout` | `editor.js:920` | `mol` | `mol` | 清洁布局（RDKit 重排后回灌） |
| `import` | `editor.js:964, 1010` | `source` | `mol, smiles` | SMILES/名称/CAS/InChI/molblock/SDF/CDXML 载入 |
| `recognize` | `editor.js:996` | `image`(dataURL), `suffix`, `name` | `mol`、`recognition{smiles,votes,sources,needs_confirmation}` | 图片识结构 |
| `export` | `editor.js:1132`、`extras.js:670` | `mol, format, name` | `text, media, ext` | 另存 SMILES/InChI/SDF/InChIKey/分子式 |
| `render` | `editor.js:1377-1380`、`extras.js:500-502` | `svg, format, width_mm, dpi, name, inline:true` | `base64, ext, bytes, width_mm, height_mm, dpi` | PNG/PDF/TIF/SVG 出图 |
| `store` | `editor.js:1403` | `text, name, ext, inline:true` | `text, ext, bytes, path` | 存 .mol（`bond_orders_preserved` 只由 `cdxml` 返回，前端在 `:1412` 对它做了通用判空，`store` 路径永远不显示这一段） |
| `cdxml` | `editor.js:1402` | `mol, name, inline:true` | `text, ext, bytes, bond_orders_preserved, atoms, bonds, mean_bond_length` | 存 .cdxml |
| `name` | `editor.js:1252, 1257` | `mol`（第二次加 `network:true`） | `chinese[], english[], system, system_en, trivial[], source, iupac, formula, mw, smiles, inchikey, names` | 命名卡（第二次走 PubChem 取 IUPAC） |
| `three_d` | `editor.js:1352`、`extras.js:612` | `mol`（构象时加 `conformers:5`） | `count, atoms[{el,x,y,z}], bonds[{a,b,order}], xyz, mol, conformers[{rank,energy,relative,atoms[]}]` | 3D 预览 / 多构象 |
| `mcs_map` | `extras.js:564` | `mols[]` | `atoms[][]`（每个分子的命中原子下标）、`smarts, num_atoms` | 共同骨架高亮 |

未使用但白名单里还有 `merge`、`split`（前端无调用点，见上）。

### 5.3 与父窗口的 postMessage 契约（只有一条）

- 子 → 父：`{type:'dsh-chem:save', id, name, mime, base64}`（`editor.js:1078`）。
- 父 → 子：`{type:'dsh-chem:save-result', id, ok, name?, cancelled?, reason?}`（`client.js:646-668` 实现，`editor.js:1034-1041` 收）。
- 超时 120 s（`editor.js:1072-1075`）；无 `targetOrigin` 限制（用的是 `'*'`）。
- 除此之外 iframe 与宿主**没有任何其他通信**：`client.js` 里没有任何 `window.__editor` / `__chemExtras` 引用，
  两边只能靠 `canvas.json` 间接协同。

---

## 6. 用户可见功能清单

「可用性」一列是**从代码推断**的，推断依据写在 §10；未标注的表示逻辑上成立。

| 位置 | 控件/手势 | 实际行为 | 依赖接口 | 可用性 |
|---|---|---|---|---|
| 顶栏 | 命名 | `edit('name',{mol})` → 命名卡；无 IUPAC 时再发一次 `network:true` | `/edit` name | 本地名可用；IUPAC 依赖外网（失败被静默吞，`:1259`） |
| 顶栏 | 3D | `edit('three_d',{mol})` 切到 SVG 正交投影 | `/edit` three_d | 可用；进入后**编辑工具全部失效**且无提示 |
| 顶栏 | .xyz / .mol | 存当前 3D 构象的 `data.xyz` / `data.mol` | 保存链 | 可用（默认隐藏，生成 3D 后出现） |
| 顶栏 | 引擎胶囊 | `/state` 探测一次 | `/state` | 可用 |
| 顶栏 | 已保存/未保存 | 纯前端 `markDirty` | 无 | 可用（但远端同步后也会显示「未保存」，见 P2-25） |
| 顶栏 | 发到会话 | `POST /handoff`，body 里 doc 取「选中的分子」或整张画布 | `/handoff` | 可用；不发 `labels` |
| 左轨 | 7 个工具 | 切模式 + 重建参数条 | 无 | 可用；形状工具缺失 |
| 参数条 | 单/双/三/楔形/虚线 | 写 `state.order/stereo` | 无 | 可用 |
| 参数条 | 元素调色板（14 元素 + R） | 写 `state.element` | 无 | 可用 |
| 参数条 | 18 个环模板 | 写 `state.template` | 无 | 可用 |
| 参数条 | 箭头四型 | 写 `state.arrowKind` | 无 | 可用 |
| 参数条 | 旋转 15/90/−15、全选 | 绕选中原子质心旋转 / 全选原子+键 | 无 | 可用（旋转不移动箭头文字） |
| 画布 | 拖拽画键 | 见 §4.3 | 无 | 可用 |
| 画布 | 点已有键 | 键级 1→2→3→1；Shift 循环立体 | 无 | 可用（**不能降级**，只能转一圈） |
| 画布 | 框选 / Shift 多选 | 原子、键 | 无 | 可用 |
| 画布 | 拖动选中原子 | 整组平移 | 无 | 可用（只移动原子，箭头/文字不动） |
| 画布 | 拖文件进画布 | 图片走 `recognize`，文本走 `import` | `/edit` | 可用 |
| 缩放条 | −/＋/⤢/⇱ | 缩放、适应、新窗口打开 | 无 | 可用（⇱ 在 Electron 里行为未验证） |
| 读数条 | 分子式/MW/InChIKey/问题数 | 本地算分子式；MW/IK 来自 analyze | `/edit` analyze | 可用（空画布时隐藏） |
| 读数条 | 名字行 | 系统名/俗名/字典名 | analyze 的 `names` | 可用 |
| 命名卡 | 复制全部 | 拼 `键：值` 进剪贴板 | 剪贴板 API | 可用（剪贴板被拒时退回下载，`:1421-1435`） |
| 操作条 | 撤销/重做 | 快照栈 | 无 | 可用（擦除拖拽会刷屏） |
| 操作条 | 清洁布局 | `edit('layout')` 回灌 molblock，保留箭头/文字/形状 | `/edit` layout | 可用；原子 id 全部重排，选择被清空 |
| 操作条 | 引擎体检 | `edit('analyze')` + 本地 warnings | `/edit` analyze | 可用（并发无保护，见 P0-5） |
| 操作条 | 清空 | `window.confirm` 后清空 | 无 | **很可能点了没反应**：同文件 `:579-584` 明说 Electron webview 会吞 `prompt/alert/confirm`（见 P0-3） |
| 导入导出 | 打开文件… | `<input type=file>` + 拖放同一入口 | `/edit` import/recognize | 可用 |
| 导入导出 | SMILES/名称输入框 + 载入 | 先本地判 molblock，再 `import` | `/edit` import | 可用 |
| 导入导出 | 宽度/DPI 下拉 | 写 SVG 物理尺寸 | 无 | 可用 |
| 导入导出 | PNG/PDF/TIFF/SVG | `toExportSVG` → `edit('render', inline)` → 保存链 | `/edit` render | 可用 |
| 导入导出 | 存 .mol / 存 .cdxml | `store` / `cdxml` | `/edit` | 可用（key 保存依赖父窗口，失败退下载） |
| 导入导出 | 复制 SMILES | 需要 `state.engine.smiles` | analyze | **必须先跑过体检**，否则只提示（`:1486-1490`） |
| 导入导出 | 复制 molblock | 本地 `toMolfile` | 无 | 可用 |
| 导入导出 | 另存 SMILES/InChI/SDF/InChIKey/分子式 | `export` | `/edit` export | 可用 |
| 校验结果 | 折叠面板 | 引擎 findings + 本地 warnings 合并去重 | analyze | 可用 |
| 底栏 | 统计 + 历史计数 | 本地 | 无 | 可用 |
| 工具坞 | 分子选择开关 | 捕获阶段接管 pointerdown | 无 | 基本可用；与内核是两套拖拽语义（见 P1-11） |
| 工具坞 | 复制 / 删除 | 复制首个选中原子所在连通分量 / 删选中 | 无 | 可用 |
| 工具坞 | 水平/垂直等距、左/顶对齐 | `arrange()` 按片段包围盒重排 | 无 | 可用（片段序不稳） |
| 工具坞 | 模板/官能团下拉 + 插入 | 插到「最右缘 + 3.5 格」，出界才 `fitView` | 无 | 模板可用；**9 个官能团里 6 个（甲基/乙基/叔丁基/羟基/氨基/甲氧基）只插入互不相连的散点**（P1-9） |
| 工具坞 | 性质 | 每 700 ms 或点按钮时 `analyze`，写读数条一行 | `/edit` analyze | 可用（每次选中变化就 spawn 一次 Python） |
| 工具坞 | 共同骨架 | `edit('mcs_map',{mols})` + 固定定位圆点高亮 | `/edit` mcs_map | 高亮**不随平移缩放移动**（P1-10） |
| 工具坞 | 3D 构象 | `three_d` + `conformers:5`，下拉切构象 | `/edit` three_d | 可用 |
| 工具坞 | 反应排版 | 片段竖排 → 箭头 → 产物 | 无 | 可用（「最后一个片段=产物」依赖不稳定序） |
| 工具坞 | 批量出图 | 逐片段 `render` + 逐个保存 | `/edit` render | 可用；**N 个分子可能弹 N 次保存框**（P1-12） |
| 工具坞 | 写进 Word / 写进 PPT | 先导 SMILES，再 `POST /office` | `/edit` export + `/office` | 可用；依赖引擎侧 python-docx/pptx 与宿主路径 |
| 工具坞 | 备注输入 | 供「发到会话」带 `note` | `/handoff` | 可用 |
| 工具坞 | 收起 | 244 px ↔ 34 px | 无 | 可用（收起后画布才勉强能用） |

---

## 7. 复用判定

### 7.1 结论表

| 文件 | 判定 | 可带走的行数 | 核心理由 |
|---|---|---|---|
| `molecule.js` | **原样复用** | 1 233（全部） | 零 DOM、零依赖、纯函数；被 RDKit 验收过的模板与几何逻辑 |
| `editor.js` | **抽段复用 + 重写** | ≈300 / 1 700 | 桥通信、保存退让、3D 投影、出图流水线可抽；状态机与 DOM 拼装不可抽 |
| `extras.js` | **抽段复用 + 重写** | ≈300 / 940 | 几何排版与构象浏览可抽；坞的 DOM、轮询、事件抢占不可抽 |
| `session.js` | **协议留、实现重写** | 0–30 | 轮询/推回思路对，实现丢 labels、不重试、污染撤销栈 |
| `editor.css` | **重写** | tokens ≈24 行 | 固定 52 px 轨 + 6 列网格 + 多层 nowrap 在窄栏必挤 |
| `editor.html` | **重写** | 0 | 骨架要跟着新组件树走，但信息层级可照搬 |

### 7.2 建议抽走的函数（精确到行号）

**`editor.js`**

| 段 | 行号 | 为什么值得抽 | 抽时的注意 |
|---|---|---|---|
| `discover()` + `PORTS` + `BASE` | `:9-36` | 多端口探测 + 同源优先，是被线上坑固化过的逻辑（注释 `:17-19`） | `BASE` 缓存永不失效；重写时应加「失败后清缓存重探」 |
| `ask()` / `edit()` | `:38-56` | 统一错误信封（`failure.code/message/hint`） | `ask` 没有超时，重写要加 `AbortSignal` |
| `previewDoc()` | `:393-415` | 「拖动中的幽灵实体」用同一条渲染路径，避免两套视觉 | 每次渲染都 `cloneDoc`（JSON 往返），重写应改成增量 |
| `openTextInput()` | `:420-455` | Electron 里 `prompt()` 不可用的绕法 + 延迟 focus | 依赖 `#canvas` 的绝对定位坐标系 |
| `saveBytes()` / `askHostToSave()` / `saveLine()` | `:1031-1119` | 三级退让（系统 picker → 宿主 postMessage → 浏览器下载），把「存到哪」如实告诉用户 | 需要一个稳定的 `postMessage` 契约 |
| `render3d()` / `rotate3d()` / `atomColor3d()` | `:1266-1325` | 无 WebGL 的正交投影，够用且小 | 只吃 `{atoms[{el,x,y,z}], bonds[{a,b,order}]}`，与文档模型解耦 |
| `exportAs()` / `saveAs()` / `exportText()` | `:1127-1139, 1368-1419` | 出图/存盘的编排顺序（含 `inline` 与旧引擎降级） | 与 `M.toExportSVG` 强绑 |
| `MIME` 表、`pickerTypes` | `:1062-1065, 1121-1125` | 直接抄 | — |

**`extras.js`**

| 段 | 行号 | 说明 |
|---|---|---|
| `componentOf` / `selectComponent` / `subDocOf` / `bboxOf` | `:33-100` | 片段级选择的四件套，纯数据操作 |
| `selectedAtomIds` | `:64-74` | 把 `'atom:<id>'` 字符串还原成数字 id（注释记录了类型差踩坑） |
| `arrange()` | `:244-298` | 水平/垂直等距、左/顶对齐，附带「间距差」自检输出 |
| `reactionLayout()` | `:623-658` | 反应物竖排 → 箭头 → 产物，纯坐标搬运 |
| `carbonsSp3()` | `:404-421` | Fsp3 的本地近似（不用引擎） |
| `batchExport()` | `:485-512` | 逐片段出图编排 |
| `conformers3d` / `paintConformers` / `showConformer` | `:576-621` | 多构象清单与切构象 |
| `insertIntoDoc()` | `:664-685` | 先导 SMILES 再 `/office` 的编排 |
| `freeSpot()` / `addGroup()` | `:314-352, 389-400` | 插入落点与官能团几何（**但 addGroup 有丢键 bug，见 P1-9，抽的时候必须修**） |

### 7.3 必须重写的部分

- `editor.js`：`state`/`view`/`drag` 三套全局可变状态（`:105-128`）、`buildModes`/`buildContext` 的 innerHTML 拼装（`:244-350`）、
  `onPointerDown/Move/Up` 的 270 行 switch 式状态机（`:459-730`）、快捷键（`:745-791`）、`render()` 的整树替换（`:175-216`）、
  `wire()`（`:1439-1526`）、`ResizeObserver` 二次居中（`:1569-1577`）、`?demo`/`?debug` 脚手架（`:1607-1700`）。
- `extras.js`：`mount()`（`:709-865`）、`injectDockCss()`（`:868-901`）、`onPointerDown/Move/Up`（`:124-195`）、
  两个 `setInterval(700)`（`:858-864`）、`highlightLayer/drawHighlights` 的 fixed 定位方案（`:521-556`）。
- `session.js`：整个 `tick/apply/push`（`:79-145`），保留「rev + debounce 推回 + 冲突回读」的语义但重写实现；
  `makeButton()` 直接 `document.createElement` 往宿主顶栏插按钮（`:42-54`）也应改成新 UI 自己渲染。
- `editor.css` / `editor.html`：整套。

### 7.4 几何算法是否可移植

**是，而且很干净。** 依据：

- `molecule.js` 里全部几何只做「数进数出」：`snapAngle`（`:481-489`）、`chainPoints`（`:492-508`）、
  `polygon`（`:510-517`）、`ringRadius`（`:519-521`）、`buildFused`（`:586-636`）、`kekulizeFused`（`:641-688`）、
  `rotate`（`:211-224`）、`docBounds`（`:398-417`）。没有一处读 DOM 或事件对象。
- 唯一与「屏幕」有关的是 `toSVG` 的 `unit/ox/oy`（`:991-995`），也是显式参数，不是全局。
- 反例（不可移植的耦合）在 `editor.js`/`extras.js`：`worldFromClient` 每帧读 `getBoundingClientRect`（`:377-383`）、
  `screenOf` 把屏幕坐标算出来给 fixed 定位的 div（`extras.js:521-530`）、`insertPick` 用屏幕像素判断是否出界（`:369-381`）。
  这三处是「几何被 DOM 污染」的具体位置，重写时改成「世界坐标 + 单一变换矩阵」即可。

---

## 8. 现有 CSS 布局骨架与窄侧栏风险

### 8.1 结构

```
.app            flex column, height 100%          (editor.css:50-56)
├── .head       flex row, wrap, 7/8 padding       (:70-76)
└── .body       flex row, flex 1                  (:172-176)
    ├── .tools  flex column, 固定 52px            (:177-189)
    ├── .main   flex column, flex 1, min-width 0  (:255-261)
    │   ├── .context  参数条, min-height 34       (:265-271)
    │   ├── .stage    画布区, flex 1, min-height 220 (:275-282)
    │   │   └── .canvas + .hud + .zoom-bar + #empty-hint
    │   ├── .readout  读数条, flex 0 0 auto       (:376-386)
    │   ├── .namecard 命名卡, max-height 44%      (:436-444)
    │   ├── .actions  操作条, wrap                (:524-529)
    │   ├── details.panel ×2                      (:545-576)
    │   └── .foot     底栏, margin-top auto       (:628-634)
    └── aside.x-dock  工具坞, 固定 244px          (extras.js 注入 :873-875)
```

### 8.2 写死的尺寸（窄栏风险源）

| 位置 | 值 | 出处 | 380–460 px 侧栏下的后果 |
|---|---|---|---|
| 左工具轨 | `width:52px; flex:0 0 52px` | `editor.css:184` | 吃掉 12% 宽度 |
| 工具坞 | `width:244px; flex:0 0 244px` | `extras.js:873` | 与左轨合计 296 px；420 px 面板只剩 **124 px** 给画布 |
| 工具坞收起 | 34 px | `extras.js:875` | 收起后才回到 ~368 px |
| 画布最小尺寸 | 120×140（JS 兜底） | `editor.js:152` | 低于此值算出负宽度前就被夹住，但布局已被压扁 |
| 舞台最小高 | 220 px | `editor.css:278` | 窄屏竖排时挤压读数条 |
| iframe | `minHeight:420px` | `client.js:128-131` | 面板高度不足时 iframe 自己滚动 |
| 命名卡 | `max-height:44%` | `editor.css:438` | 有名字时画布再少 44% |
| 校验面板 | `max-height:152px` | `editor.css:604` | 固定，且内部再滚 |
| 模板网格 | `repeat(6, 1fr)` | `editor.css:645` | 6 列在 354 px 可用宽里每格 ≈55 px，「环己烷」三字 10 px 字号刚好卡边 |
| InChIKey | `max-width:42%` + 省略号 | `editor.css:423-430` | 与 MW/问题数同一行，420 px 下几乎只剩 8 个字符 |
| 内联输入框 | `min-width:150px` | `editor.css:306-309` | 贴右边点击时会溢出画布 |
| 命名卡键列 | `flex:0 0 54px` | `editor.css:492-497` | 稳定 |

### 8.3 排版尺度与硬编码颜色

- 字号：正文 12 px（`editor.css:39`）；界面 chrome 10–11.5 px；读数条 10.5 px、分子式 13.5 px、InChIKey 9.5 px。
- 圆角：`--r:10px`、`--r-sm:8px`，胶囊 999，坞内按钮 5–7 px。
- 间距：条 5–7 px、坞/面板 8–9 px、gap 3–10 px。
- 主题变量 13 个（`editor.css:7-30`）：`#0a0a0a/#141414/#1a1a1a/#1f1f1f/#2a2a2a/#363636/#fff/#c8c8c8/#9a9a9a/#6e6e6e/#3b82f6/#2563eb`，
  另外 `--ok/#22c55e --warn/#f59e0b --err/#ef4444`。
- 未走变量、直接写死的颜色（重写时的清单）：画布底 `#0c0c0c`（`:280`）、点阵 `rgba(255,255,255,.055)`（`:293`）、
  输入框底 `#101010`（`:585`）、tip `#262626`（`:233`）、滚动条 `#333/#454545`（`:46-47`）、
  空态提示 `#5c5c5c`（`:366`）、`chip-ok #4ade80`、`chip-bad #f87171`、`chip-dirty #fbbf24`（`:123-127`）、
  命名卡 `rule #a5b4fc`（`:470`）、以及 `extras.js` 注入的 `#161616/#123b28/#8ee6b0/#2a2a2a/#141414/#1b1b1b/#0c0c0c/#9fd/#5a6/#6f7f8f`
  （`extras.js:689-691, 873-898`）与 `drawHighlights` 的 `#4ec9b0`（`:550`）。
- 画布内颜色第三套在 `molecule.js`（`COLORS`/`DARK_COLORS` `:22-34` + 选中蓝 `#3b82f6`、悬停橙 `#f59e0b`、
  错误红 `#dc2626/#f87171` `:1002-1007`）。**重构时颜色有 4 个来源**（CSS 变量、extras 内联、molecule 常量、client.js），
  应收敛成一份 token。

---

## 9. 死代码与测试脚手架（重写时直接丢）

| 项 | 行号 | 说明 |
|---|---|---|
| `docPoint()` | `editor.js:167-173` | 与 `worldFromClient` 完全重复，`docPoint` 调用次数 0 |
| `STORE_KEY` | `editor.js:11` | 定义后无引用（`dsh-chem-editor-prefs`） |
| `state.busy` | `editor.js:122` | 从不读写 |
| `state.elapsed` | `editor.js:123` | 只写不读 |
| `shape` 模式全套 | `editor.js:98-103, 325-327, 410-412, 592-595, 697-705` | 不可达（不在 `MODES`，`?mode=` 也被过滤） |
| `M.chainPoints` | `molecule.js:492-508` | 无调用点 |
| `M.stats` | `molecule.js:832-846` | 无调用点（`$('stats')` 是 DOM id，不是它） |
| `M.nextAtomId/nextBondId` 的导出 | `molecule.js:78-79` | 外部不用（`addAtom` 内部用） |
| `atom.stereoFlag` 渲染 | `molecule.js:1162-1166` | 无任何写入点 |
| `arrow.top/bottom`、`text.anchor/font/color` | `molecule.js:1092-1101, 1174-1177` | 渲染支持，UI 不产生 |
| `?demo=3d/name/blank/text/atom`、`auto=3d/name`、`?debug` | `editor.js:1607-1700` | 约 95 行测试脚手架混在生产代码里（CDP 截图/验收用） |
| `?embed=1` | `client.js:454` 传入 | web/ 内 **0 处读取** |

---

## 10. 已知坑（按严重度）

### P0 — 会丢数据 / 会静默失效

1. **面板同步会清空 agent 写的 labels。** `session.js:95-99` 的 POST body 只有 `{rev, doc, source}`；
   桥侧 `canvas.js:263` 对缺失字段回落成 `[]`。后果：agent 用 `chem_workspace` 摆好带标签的多分子画布，
   面板只要发生一次自动回推（任何一次编辑后 800 ms），标签全没，且 rev 前进，agent 侧也看不到变化原因。
   验证：`chem_workspace set`（带 label）→ 面板里点一下环模板 → `chem_workspace get` 看 labels 是否为空。
2. **画布冲突后不再重试，本地会覆盖远端。** `session.js:100-110` 收到 `conflict` 只更新 `knownRev` 并保留 `dirty=true`；
   而 `tick` 里回读条件是 `state.rev !== knownRev && !dirty`（`:141`），`dirty` 一直为真 → 永不 `apply`；
   同时 `push()` 只在 `snapshot()` 变化时才被 `schedulePush` 触发（`:126-131`），所以冲突后**既不回读也不重推**，
   直到用户下一次编辑 —— 那次编辑会带着新 `knownRev` 把远端改动直接覆盖。
3. **「清空」按钮大概率点了没反应。** `editor.js:1454` 用 `window.confirm`，而同文件 `:579-584` 明确记录
   「Electron webview 会吞掉 `prompt/alert/confirm`」（当初就是因为这个把文字输入改成了内联 input）。
   `confirm` 被吞会返回 falsy → 函数提前 return。这一条是代码内自相矛盾，需要真机点一次确认。
4. **拖擦会给每个被擦实体各记一条历史。** `editor.js:645-648` 每次 `pointermove` 调 `eraseAt(p, true)`，
   而 `eraseAt` 内部 `pushHistory`（`:601`）。拖过 30 个原子 = 30 条快照 = 30 次整文档 JSON 序列化 + 30 次撤销才能回退。
5. **`analyze` 没有并发/顺序保护。** `runAnalyze`（`:844-881`）直接 `await edit('analyze')` 后写 `state.engine/flagged`；
   每次编辑 `afterEdit` 都会 420 ms debounce 触发（`:805-808`），但连续两次编辑 → 两个请求在飞 → 后回来的旧结果会覆盖新结果。
   桥侧对 `/edit` 也不做串行化：`engine.js:83` 的 `call` 每次都是新起一个 Python 子进程，
   叠加 `extras.js` 每 700 ms 的性质轮询（`:858`），瞬时会有多个子进程并行，慢的那份结果最后落地。
6. **`render()` 会打断正在输入的文字框。** `render()` 用 `canvas.innerHTML = svg + …`（`:190`）整串替换，
   而内联输入框是 `#canvas` 的子节点（`:430`）。输入期间只要发生一次 hover 变化（`:622-627`）、窗口 resize（`:223`）
   或 420 ms 后的 analyze → `render()`，输入框和已输入内容一起消失，只能重开。

### P1 — 功能错误 / 明显体验缺陷

7. **`discover()` 的 BASE 永不失效**（`editor.js:13-36`）：桥换端口重启后，面板会一直打旧端口，只能重载 iframe。
8. **`ask()` 没有超时**（`:38-47`）：桥侧对 `/edit` 给 240 s 超时（`sidebar-bridge.js:589`），
   Python 卡住时前端按钮长时间「无反应」，且没有取消路径。
9. **「插入官能团」9 个里有 6 个只插进散点，没连键。** `addGroup`（`extras.js:314-352`）里只有
   `cooh`（`:332-337`）、`cho`（`:341-343`）、`cn`（`:346-349`）调了 `addBond`；
   `me`（`:317`）、`et`（`:318`）、`tbu`（`:319-327`）、`oh/nh2/ome`（`:329-330 → 351`）都是建完原子直接返回。
   后果：乙基是两个孤立碳、叔丁基是四个孤立碳、羟基是「碳 + 孤立 O」——
   孤立杂原子会被 `atomLabel` 渲染成 `OH2`/`NH3` 文字（`molecule.js:275-277`）并触发 `lonely-atom` 警告
   （`molecule.js:369-373`）。这一条与「插入」按钮的文案（`extras.js:795`）直接冲突，属功能未完成。
10. **共同骨架高亮不跟随视图。** `drawHighlights` 把圆点放进 `position:fixed` 的全屏层（`extras.js:532-556`），
    只在计算完画一次；之后平移/缩放，圆点留在原地。
11. **两套拖拽实现语义不同，且分子模式有 0.12 单位的死区。** 内核 `move` 用「增量位移 + 每帧回写」
    （`editor.js:633-643`），extras 用「起点快照 + 总位移」覆盖写（`extras.js:174-181`）；
    后者在位移 < 0.12 时提前 `return`（`:167`）且不 `stopPropagation`，事件会漏回内核的 `pointermove`
    去做一次 hover 判定并 `render()`（`editor.js:622-627`）。
    另外分子模式只拦「原子/键」命中（`extras.js:139-158`），点到箭头/文字/形状仍落到内核的 select 分支
    （`editor.js:501-502`）。重写时应收敛为「一个拖拽器 + 一套变换」。两种实现的快照语义也不一致：
    undo 里既有「移动前」也有「按下前」的文档，靠 label 才分得清（而 label 并不显示）。
12. **批量出图可能连弹 N 次保存框。** `batchExport` 对每个片段调 `ed.saveBytes`（`extras.js:505-507`），
    在面板里 `saveBytes` 会请求宿主弹系统「另存为」（`editor.js:1078` → `client.js:660-668`）。
    10 个分子 = 10 次对话框；任一次取消，后续文件仍然继续弹。
13. **远端同步会重置视口并污染撤销栈。** `apply()` 走 `ed.loadDoc`（`session.js:82`），
    而 `loadDoc` 里 `pushHistory('load')` + `fitView()`（`editor.js:941-948`）。
    后果：agent 每改一次画布，用户的缩放和平移被重置，撤销栈里多一条「load」，看起来像自己误操作。
14. **autosave 每次编辑同步写 localStorage**（`editor.js:810-812`）：整份 doc 的 JSON.stringify + 同步 IO，
    大文档（500+ 原子）时会掉帧。反过来，`boot()` 里读 localStorage **没有 try**（`:1551`）：
    事件监听器已经绑好（`:1543-1550`），但这行一旦抛异常，后面的 `fitView()/renderAll()`（`:1565-1566`）
    与 `window.__editor` 的赋值（`:1587`）都不会执行 —— 画布空、工具坞挂载被跳过（`extras.js:711` 判空即返回），
    整块面板看起来「活着但什么都不显示」，且控制台只在初始化时留一条异常。
15. **id 复用。** `nextId` 取当前最大 +1（`molecule.js:72-76`）：删掉最大 id 的原子后再画一个，新原子拿到同一个 id。
    引擎 findings 用「molfile 下标 → `doc.atoms` 顺序」映射（`editor.js:864-871`），暂时不受影响；
    但任何按 id 持久化的外部映射（agent 侧 sidecar、批注）都会错位。
16. **片段顺序不稳定。** 见 §2.4：`batchExport` 的 `mol-N` 命名与 `reactionLayout` 的「最后一个是产物」都依赖它。
17. **3D 模式没有出口提示。** 进入 3D 后 `render()` 直接转 `render3d()`（`editor.js:176`），
    点画布只会旋转（`:460-464`），所有编辑工具「没反应」，只能再点一次「3D」退出。
18. **触摸端只能单指画，不能缩放。** `.canvas` 设了 `touch-action:none`（`editor.css:289`），
    缩放只有 `wheel` 一条路（`editor.js:1548`），没有 pinch；两指也没有平移。
19. **没有剪贴板/右键菜单。** 无 `Ctrl+C/V`（§4.4），右键被 `preventDefault` 且不弹菜单（`:1545`）——
    跨分子复制只能靠工具坞的「复制」（复制首个选中片段，`extras.js:197-223`）。

### P2 — 维护性 / 观感

20. `?v=` 缓存参数是摆设：桥对所有响应都发 `cache-control: no-store`（`sidebar-bridge.js:192-199`），
    `editor.html` 里的 `?v=19/2/1/6` 不会带来任何效果；真正让 iframe 重载的是宿主 `nonce`（`client.js:454, 532`）。
    重写后要么去掉 `?v=`，要么改成构建期真实的 hash。
21. 三套元素配色（`COLORS`/`DARK_COLORS`/`atomColor3d`）+ CSS 变量 + extras 内联色，共 4 个来源（§8.3）。
22. `getBoundingClientRect()` 在 `pointermove` 上每帧调用（`editor.js:377-383`，另有 `:151, :734`），
    属强制同步布局；大文档 + 拖拽时是主要掉帧源之一。
23. 拖拽期间每次 `render()` 都 `cloneDoc`（JSON 往返，`:393-415`）+ 全量重建 SVG 字符串（`:180-190`），
    复杂度 O(原子数 × 键数)（`bondPath` 内每根双键都做一次 BFS 找环心，`molecule.js:966`）。
    200 原子以内流畅，1 000 原子级会明显卡；量化方法：`window.__editor.state.doc` 造 N 原子后测一次拖动帧时间。
24. `render()` 里同时更新 `#stats/#hud/#formula/#mw/#ik/#issues`（`:193-216`），把「绘制」和「读数」耦在一起，
    重写时应拆成「画布渲染」与「读数派生」两条独立更新路径。
25. `markDirty` 与 `session` 的 `dirty` 是两套同名不同义的标记（`editor.js:130-135` vs `session.js:13`），
    顶部胶囊可能同时显示「未保存」和「已同步 rev N」。
26. **拉键的预览元素与落笔元素不一致。** `previewDoc` 用 `state.element`（`editor.js:399, 405`），
    而 `pointerup` 里两端都硬编码 `'C'`（`:665, 681`）。平时无感（默认元素就是 C），但只要在原子模式里
    选过 N/O，再回键模式拖拽，预览显示 `N`、松手变成 `C`。同类问题：`state.order/state.stereo` 是跨模式共享的。

---

## 11. 给重构的最小边界建议（基于以上事实）

1. **保留 `molecule.js` 作为 `core/` 依赖**，新 UI 只通过它的公开面（`emptyDoc/cloneDoc/addAtom/addBond/setAtom/cycleBond/
   removeEntities/moveAtoms/rotate/placeTemplate/toMolfile/fromMolfile/fragments/docBounds/hitAny/snapAngle/
   pushUndo/popUndo/popRedo/toSVG/toExportSVG`）访问文档；不要在新 UI 里再实现一遍几何。
2. **把「视口变换」抽成单一对象**（`{unit, ox, oy}` + `toWorld/toScreen/zoomAt/fit`），
   替掉现在分散在 `worldFromClient/docPoint/screenOf/viewCenter/eventPoint` 五处的同一条公式
   （`editor.js:167, 377`、`extras.js:102-118, 521-530`）。这是「几何被 DOM 污染」的唯一根源。
3. **桥客户端独立成模块**：`discover/ask/edit` + 四个端点（`/edit /canvas /handoff /office`）+ 保存三级退让。
   端点契约按 §5 表实现，**`/canvas` 的 payload 必须带 `labels`**。
4. **同步层重写要点**：乐观写 + rev 冲突时「回读远端并提示」而不是静默保留本地；`apply` 不要经过 `loadDoc`
   （不要 pushHistory、不要 fitView）；只在「用户主动打开远端版本」时才重置视口。
5. **渲染策略**：如果新 UI 要保持「屏幕与导出一致」，继续用 `toSVG` 生成字符串是成本最低的；
   若要增量更新（大文档不卡），只能重写渲染层，但必须同步重写 `toExportSVG` 的等价实现，否则导出与屏幕会分叉。

---

## 12. 需要补充的材料（我无法从代码判定的）

1. **真实面板宽度与高度**：需要宿主侧栏的实际 `getBoundingClientRect()`（`?debug=1` 面板已内建输出，`editor.js:1681-1700`），
   用来确认 296 px 固定占用到底是「挤压」还是「溢出」。
2. **`window.confirm` 在面板 iframe 里的实际返回值**：需在真机点一次「清空」并观察是否清空（对应 P0-3）。
3. **`window.open`（⇱）在 Electron webview 里的行为**：是否开新窗口、新窗口里 `showSaveFilePicker` 是否可用。
4. **`/office` 的宿主路径依赖**：`extras.js:673` 用相对 origin 直连，需确认宿主与桥不同源时是否仍被放行
   （桥全量发 `ACAO:*`，但 Electron 渲染进程策略可能另有限制；`client.js:461-464` 的注释提到过 fetch 被拦的历史）。
5. **验收脚本 `tools/cdp_test.mjs` 的现状**：`editor.js:1584` 说 `window.__editor` 是给 CDP 测试用的；
   该文件在 `~/.dsh` 全树里搜不到（已实测），重写前需要知道这些测试断言了哪些选择器与状态，否则会丢失回归保护。
6. **`M.TEMPLATES` 的 RDKit 期望表**（`molecule.js:523-524` 提到的 `test/w12_editor.mjs`）同样在 `~/.dsh` 全树里
   找不到，需要确认它是否已随源码目录一起被删 —— 这是「模板正确性」唯一的自动化证据，缺失意味着
   18 个模板目前只有人工目视验收。

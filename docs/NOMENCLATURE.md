# 有机命名：规范来源、开源实现与集成方式

> 建立 2026-12-11。这份文档回答三件事：命名到底分几段、每一段用哪个开源实现、
> 中文名为什么不能靠英文名换词。所有版本号、许可证、端点都在 2026-12-11 实测。
>
> 调研结论分两部分：代码侧全部经 GitHub API / PyPI / npm / 官方文档核实；
> 中文规范侧**正文无合法免费全文**，条文为同行评议二手（见 §5 的标注）。

---

## 1. 命名是四段，不是一堆规则

任何命名实现都逃不掉这四段的顺序：

```
感知 perception   认出环系、官能团、立体中心、电荷、同位素
选择 selection    比：谁当母体、从哪头编号（全是逐项比较，不求和、不折中）
装配 assembly     拼：前缀 + 母体 + 位号 + 标点 + 词序
校验 validation   回读：把写出的名字再解析回结构，逐原子核对
```

教材把第 2 段拆散到每类化合物里各讲一遍，第 4 段基本没有——所以"看教材学会
命名"的人永远拼不出全貌，也从不自查。代码必须写成通用函数，所以它不漏。

**本插件的分工**：

| 段 | 谁做 | 代码位置 |
|:--|:--|:--|
| 感知 + 选择 + 装配（英文） | openclatura 0.4.5 | 外部依赖，经 `engine/core/chem/name.py` 调用 |
| 装配（中文） | 本插件 `nomen_zh.py` | `engine/core/chem/nomen_zh.py` |
| 校验（回读） | OPSIN 2.10.0 | `name.py` 的 `_read_names` / `_judge` |
| 第二意见 | NISPO 0.2.2 | `name.py` 的 `_nispo_name` |
| 规则词典 | OPSIN 的 48 个规则 XML | `engine/core/chem/nomen_data/opsin-xml/` |

---

## 2. 已集成的三个引擎（本机实测跑通）

| 引擎 | 方向 | 依赖 | 许可 | 本机实测 |
|:--|:--|:--|:--|:--|
| **openclatura 0.4.5** | 结构 → 英文 IUPAC 名 + 决策轨迹 | Python 3.11+ / RDKit，无 Java | MIT | 5 个分子 0.30 s；46/46 回读通过 |
| **OPSIN 2.10.0** | 名 → 结构（SMILES / InChI） | Java 11+ | MIT | 批量 46 条一次 JVM，约 1 s |
| **NISPO 0.2.2** | 结构 → IUPAC 名 | Python + RDKit，**无 Java 无 GPU** | BSD-3 | 单条 0.01–0.7 s |

三个的关系：openclatura 出名字并给理由，NISPO 出第二份名字当独立票，OPSIN 当
裁判——**两个名字各回读一遍，InChIKey 与输入全等的那个才标 `verified`**。
两家都不过就照实写 `unparsable` / `mismatch`，不冒充正确。

为什么不上神经网络：STOUT / STOUT-V2 这条路线在 2026-12 已经端到端不可用——
原仓库 `psunlpgroup/STOUT` 与 `Kohulan/Smiles-TO-iUpac-Translator` 均 404，
权重所在的 Zenodo 记录 12542360 与 13318286 均为 HTTP 410（2025-02-05 应要求撤下），
PyPI 包 `STOUT-pypi` 已下架。剩下的只有 246 KB 不含权重的源码包。

---

## 3. 开源实现全景（核实于 2026-12-11）

| 名称 | 方向 | 语言 / 依赖 | 许可 | 版本 | 离线 | 说明 |
|:--|:--|:--|:--|:--|:--|:--|
| OPSIN | 名 → 结构 | Java 8+ | MIT | 2.10.0 | 是 | 语法解析，能读新造的系统名；覆盖糖、核苷酸、甾体、phane、von Baeyer |
| openclatura | 结构 → 名 + 轨迹 | Python + RDKit | MIT | 0.4.5 | 是 | 纯规则；每个名字带 P-xx 条款与原子绑定 |
| Orthonym | 结构 → PIN | Python + RDKit + Java 11 + jpype1 | MIT | 1.1.0 | 是（需 JDK） | 分级 `pin_verified`/`systematic_verified`/`best_effort`/`abstain`，不合格就弃名 |
| NISPO | 结构 → 名 | Python + RDKit | BSD-3 | 0.2.2 | 是 | 2026 新出，自报 1.03 亿 PubChem 回环 98.1% |
| Indigo | 名 → 结构 | C++ 内核 + 多语言绑定 | Apache-2.0 | 1.49.0 | 是 | `indigo.nameToStructure()`；结构→名未见文档支持 |
| nazuchem | 双向 | Rust / WASM / Python | Apache-2.0 OR MIT | 0.3.0 | 是 | OPSIN 与 openclatura 的 Rust 移植；**唯一能在 Node 里离线跑名→结构的现成包**，0.x 不稳定 |
| py2opsin | 名 → 结构 | Python | MIT | 1.3.0 | 是 | 内置 OPSIN jar；本插件只用它定位 jar，不用它的调用路径（原因见 §7） |
| RDKit | 无命名能力 | C++ / Python | BSD-3 | 2026.09.1 | 是 | `dir(Chem)` 里带 `IUPAC` 的符号为 0；导出侧没有 `MolToName` |
| STOUT / STOUT-V2 | 结构 ⇄ 名 | Python + TensorFlow 2.15 + CDK | MIT（代码） | 权重已撤 | **不可用** | 见 §2 末段 |

未采用而记录在案的：`cirpy`（CACTUS 壳，2016 年后未更）、`pubchempy`（只查表）、
`OpenIupac`（薄封装）、`chematic`（自述能力未经核实）。

商业侧一律不进流水线：ChemAxon（N2S/S2N 闭源，chemicalize 网页免费但 REST 需
key 计费）、ACD/Name、OpenEye Lexichem、NextMove NameRxn、ChemDraw 均无免费离线接口。

### 在线兜底（只在没有 Java 的机器上用）

| 端点 | 调用 | 语义 |
|:--|:--|:--|
| OPSIN @ EMBL-EBI | `https://www.ebi.ac.uk/opsin/ws/<urlencoded 名字>.json` | 语法解析，与本地同源 |
| PubChem PUG-REST | `/rest/pug/compound/name/<名>/property/IUPACName/JSON` | 查表 |
| NCI CACTUS | `https://cactus.nci.nih.gov/chemical/structure/<名>/iupac_name` | 查表 |

前两个当日实测 HTTP 200。注意 `/opsin/ws/` 这一段不能省，`/opsin/<name>.json` 是 404。

---

## 4. 中文名不是英文名换词

两条序不一样，这是中文渲染必须吃结构化字段的唯一理由。

| | 英文 / 中国化学会 2017 | 中国化学会 1980（多数教材仍在用） |
|:--|:--|:--|
| 取代基排列 | **英文字母序** | **次序规则（CIP）由小到大** |
| 位号位置 | 母体内：丁烷-2-醇 | 母体前：2-丁醇 |
| 连带后果 | 编号方向也跟着变 | —— |

同一结构，两版规范给出不同名字：

```
3-乙基-4-甲基己烷    ← 2017（乙基按字母序在前，编号从乙基那头起）
4-乙基-3-甲基己烷    ← 1980（甲基按次序规则在前，编号从甲基那头起）
```

所以 `chem_name` 的 `order` 参数有两个值：`alpha`（默认，2017）与 `cip`（1980）。
输出里 `zh_rules` 会写明这次用的是哪一套——混用是中文命名最常见的错。

### 用字与格式（2017）

- 位号之间：半角逗号 `,`；位号与名称之间：半角连字符 `-`。全套标点半角。
- 数字与汉字之间不留空格。
- 倍乘词判据是**取代基名内部是否已含阿拉伯数字**：不含用 二/三 不加括号
  （`2,3-二甲基`），含则用 双/三 并加括号（`2,5-双(丙-2-基)`）。
- 立体描述符保留拉丁字母，位置最前：`(2R,3R)-丁烷-2,3-二醇`；系统描述符不再用汉字顺/反。
- 碳数 ≥ 11 用中文数字：十一烷、二十一烷；1–10 用天干。
- 杂环有俗名优先音译（呋喃、吡咯、噻吩、吡啶、喹啉），无俗名才走汉语化 Hantzsch-Widman。

### 与本插件实现有关的三个取舍

1. **`oxo` 译"氧亚基"**（2017），不是"氧代"（1980）。`dialect=c1980` 可切回旧用字。
2. **位号默认写进母体名**（`丁烷-2-醇`）。`style=prefix` 出 `2-丁醇`。
3. **杂环 `噁` 用 U+5641**。2017 规范改用扩展 E 区的 `𫫇`（U+2BAC7），但该字大量
   字体缺字，输出会变方块，所以默认仍用 `噁`，需要时再替换。

---

## 5. 规范文本：哪些能合法拿到

| 资料 | 可获取性 | 说明 |
|:--|:--|:--|
| IUPAC《Nomenclature of Organic Chemistry: Recommendations and Preferred Names 2013》（Blue Book） | IUPAC 官网提供免费 PDF | P-xx 条款号即出自此书 |
| Blue Book 在线版（Moss 编，QMUL 托管） | 网页免费 | 按章节浏览，条款号与书上一致 |
| 中国化学会《有机化合物命名原则 2017》 | **正文无合法免费全文** | 科学出版社 2018-01，ISBN 9787030552952。目录可在科学智汇免费查看，正文需机构订阅 |
| 中国化学会 1980《有机化学命名原则》 | 同上 | 2017 版的前身，2017 版是其"增补修订本" |
| 术语在线 termonline.cn | 免费 | 含《化学名词》第二版（2016，9142 条），查术语用字 |
| GB/T 23955-2009《化学品命名通则》 | 标准全文公开系统只给题录 | 适用范围是 REACH 框架下物质命名，**不是有机系统命名** |

2017 版是**学会规范，不是国标**，无强制力；教材与考试大量仍用 1980 式。这是
`order` / `style` / `dialect` 三个开关存在的原因：不是含糊，是两种规范都在用。

> 诚实标注：本文件里 2017 版的具体条文（排序依据、位号位置、倍乘词判据、标点）
> 来自《大学化学》2018/2020/2022、《化学通报》2024、《化学教育》等同行评议文献，
> 作者多为修订组或审定委员会相关人士，三篇独立文献结论一致；**未逐字核对原书**。
> 待核项：§1.3.5 标点条文原文、§1.3.2.2 中文数字用法、§1.2.2.9 顺反边界。

---

## 6. 中文渲染是怎么做的

`nomen_zh.py` 不吃英文名字符串，吃 openclatura 的 `AssemblyParts`：
`parent_length`、`is_ring`、`retained_name`、`principal_group.locants`、
`unsaturations`、`substituents[].atom_ids`、`stereo_features`、`front_modifiers`。

装配顺序：`立体前缀 + 取代基（按序） + 母体词干 + 不饱和 + 后缀`。

三个实现细节值得记下来：

1. **openclatura 没有公开"给我 AssemblyParts"的入口**，它在 namer 内部现算现拼。
   所以 `name.py` 在 `assemble_name_raw` 外面套一层把参数留下。这是内部接口，
   升级 openclatura 时可能失效——失效时只出英文名，中文报"没有结构化字段"，不猜。
2. **`tricyclo_xyzw` 默认是 `(0,0,0,0)` 而不是空**，判空要用 `any()`，否则每个
   分子都会被写成"三环[0.0.0.0]某烷"。
3. **位号省略要跟着英文走**：`dichloromethane`、`ethanol`、`ethene` 英文都不写
   位号，中文也不能写。判据是"母体碳数为 1"或"位号全为 1 且是单取代普通环"，
   桥环/螺环不适用（`1-氮杂双环[2.1.1]己烷` 的 1 不能省）。

词表都在文件头：`STEM_ZH`、`SUFFIX_ZH`、`RETAINED_ZH`、`RETAINED_ESTER`、
`PREFIX_ZH`、`BENZENE_COMMON`、`MULT_SIMPLE`、`MULT_COMPLEX`、`UNSAT_ZH`。
**缺词就整名不给**，返回 `pending` 列出缺哪个——半截翻译比不给更误导。

---

## 7. 调 OPSIN 的两个坑

1. **`py2opsin` 在 stdout 被重定向时会崩**：它用 `sys.stdout.encoding` 去 decode
   子进程输出，引擎里 stdout 是重定向的 `StringIO`，encoding 为 None，抛
   `TypeError`，然后它把这个异常当字符串拼进警告，真正的错误反而丢了。所以
   `name.py` 只借 py2opsin 定位 jar，实际用 `java -jar` 直接调。
2. **OPSIN 命令行要文件输入**，不能把名字当位置参数（那会被当成文件名）。

jar 的查找顺序：`DSH_CHEM_OPSIN_JAR` → 插件 `engine/opsin/opsin.jar` →
py2opsin 随包的那份。java 的查找顺序：`DSH_CHEM_JAVA` → `PATH`。

---

## 8. 覆盖与限制

实测（2026-12-11，两个集子）：

| 集子 | 规模 | 英文名生成 | OPSIN 回读一致 | 回读错结构 | 中文名出得来 |
|:--|:--|:--|:--|:--|:--|
| 教科书分子（手编，含桥环/螺环/稠环/杂环/手性/多官能团/酯/酰胺/腈） | 46 | 46 | 46 | 0 | 46 |
| ZINC22 类药物抽样 | 200 | 200 | 195 | 0 | 11 |

结论要分开看：

- **结构 → 名称** 这一半可以放心用：200 条里没有一个名字指向错误的结构。
  读不回的 5 条（2.5%）与已知现象一致——openclatura 会写小写 `s/r`（顺反）
  描述符，OPSIN 只认大写 `R/S`。
- **中文名** 目前覆盖的是教科书范围（常用骨架、常见官能团、常见杂环）。
  类药物分子上只有 5.5% 能整名给出，原因是深嵌套取代基（`2-(2-((2-甲氧基乙基)
  巯基)乙酰氨基)己基` 这类）需要成套的词表，缺词就整名不给并列出 `pending`。

已知边界：

- openclatura 覆盖链/环 1–1000 个骨架原子、稠环/螺环/桥环、Blue Book 保留名；
  聚合物、配位化合物、部分天然产物会直接失败并报 `naming-failed`。
- 融合杂环的保留名没命中时会退化成"双环[x.y.z]某烷"，那会把环上杂原子悄悄丢掉。
  代码里加了 `_hetero_guard`：母体杂原子数大于 a 前缀覆盖数就拒绝出名字。
- 中文词表覆盖的是常用骨架与官能团；罕见取代基走 `pending`。

---

## 9. 怎么扩展

- **加一个中文取代基**：往 `PREFIX_ZH` 加一条英文 → 中文。带位号的复杂取代基
  （`4-(2-methylpropyl)phenyl`）会被递归拆解，不必单独登记。
- **加一个官能团后缀**：往 `SUFFIX_ZH` 加，键是 openclatura `FunctionalGroupRule.suffix`。
- **换/加引擎**：`name.py` 的候选名单在 `handle()` 里构造，把新引擎的名字 append
  进去就会自动参与回读投票，不需要改校验逻辑。
- **查规则原文**：`chem_name(action="rule", query="suffixes.xml")` 给内容预览，
  `query="aza"` 全文检索 48 个 XML。

---

## 10. 回归测试建议

最实用的本地回归集不是现成的：PubChem 抽 1k–10k 个 CID 的 `IUPACName` 字段，
本地重新生成名字，全部丢给 OPSIN 回读，**指标用 InChIKey 回环通过率**，不用
字符串相似度。这条链全离线、全开源、可重复。

现成可复用的基准：openclatura 仓库的 `evaluations/`（QM9 / PubChem / ZINC22
抽样与重跑脚本）、Orthonym 的 ChEBI 2000 留出集（PIN 59.30% / best-effort 99.70%）。

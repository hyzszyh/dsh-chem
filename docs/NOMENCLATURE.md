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

## 4. 两套装配代码，共用一层结构分析

命名 = 感知 + 选择 + 装配 + 回读。前两段在比较分子，与语言无关；第三段才是语言的事。

```
nomen_skeleton.py   感知 + 选择：分子 → Skeleton（语义键 + 位号，不含任何语言的词）
nomen_en.py         装配（英）：自带 STEM_EN / SUFFIX_EN / PREFIX_EN / MULT_EN
nomen_zh.py         装配（中）：自带 STEM_ZH / SUFFIX_ZH / PREFIX_ZH / MULT_ZH
name.py             门面：动作分发、OPSIN 回读校验、规则词表、Blue Book 索引
```

两边只共用第一层。改中文的词表不会碰到英文，反之亦然；也不存在"英文写完再汉化"——
中文装配拿的是语义键（`methyl`、`oic_acid`），不是英文成品名。

### 中国化学会 2017 的规则（本插件只实现这一套）

| 项 | 2017 |
|:--|:--|
| 取代基排列 | 英文字母序（与 IUPAC 一致），倍乘词 二/三 不计入排序 |
| 位号位置 | 写进母体名：丁烷-2-醇、丁-1,3-二烯 |
| 位号省略 | 唯一时省：乙醇、乙烯、二氯甲烷、甲苯 |
| 倍乘词 | 简单取代基 二/三；复杂取代基（名内含阿拉伯数字）双/三 并加括号 |
| 标点 | 全套半角：位号间逗号，位号与名称间连字符 |
| 立体 | 保留拉丁字母，放最前：(2R,3S)-丁烷-2,3-二醇 |
| 碳数 | 1–10 天干；≥11 中文数字（十一烷、二十一烷） |
| oxo 前缀 | 氧亚基 |

三组已核对的实例（《大学化学》2020, 35(7):130-141，原文同时给出 IUPAC 2013 与
CCS1980 对照）：

| IUPAC 2013 | CCS 2017 | CCS 1980 |
|:--|:--|:--|
| 3-ethyl-4-methylhexane | 3-乙基-4-甲基己烷 | 3-甲基-4-乙基己烷 |
| 3-ethyl-2,5-dimethylhexane | 3-乙基-2,5-二甲基己烷 | 2,5-二甲基-3-乙基己烷 |
| 5-ethyl-3,7-dimethylundecane | 5-乙基-3,7-二甲基十一烷 | 3,7-二甲基-5-乙基十一烷 |

三条本插件全部逐字命中（见 §8 的检验脚本）。

### 为什么不做 1980

两套规范在同一份代码里靠开关切换，任何一个开关设错都会给出既不是 2017 也不是 1980
的名字。而中学教材与高考答案仍普遍用 1980 写法（`4-甲基-2-戊醇`、`2,4-二甲基-3-乙基戊烷`），
遇到时按 2017 会得到 `4-甲基戊烷-2-醇`、`3-乙基-2,4-二甲基戊烷`——**顺序和位号位置都不同，
但指同一个分子**。这是规范差异，不是错。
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

## 6. 实现细节（踩过的坑都在这）

**结构分析层**：openclatura 没有公开"给我 AssemblyParts"的入口，它在 namer 内部现算现拼，
所以 `nomen_skeleton.build()` 在 `assemble_name_raw` 外面套一层把参数留下。这是内部接口，
升级 openclatura 时可能失效——失效时只报"没有结构化字段"，不猜。

**英文装配**：母体末字母 e 遇元音开头的后缀要省（butane + ol → butan-2-ol），辅音开头不省
（ethane + thiol → ethanethiol）；不饱和键带倍乘词时母体后加 a（buta-1,3-diene）；
`-ene` 一律写在 `-yne` 前（P-31.1.1），与位号大小无关。

**中文装配**：中文的"烷"去留与英文省 e 不是一回事，单独写一条规则——
后缀唯一时不带烷（乙醇/乙醛/丙酸），后缀带位号时保留烷（丙烷-2-醇/丁-2-烯-1-醇），
环母体接羧酸/磺酸时也要保留烷（环己烷羧酸）。
**位号写不写的三条判据**（中文和英文各写一遍，逻辑一致）：

1. 链端后缀（-酸、-醛、-腈）从不带位号：丁酸、丁醛、丁腈。
2. 环上的羧酸/磺酸/甲醛要看情况：环己烷羧酸（位号冗余，省）、吡啶-3-羧酸（位号必要，写）。
3. 有取代基时主官能团位号要写出来：2-甲氧基乙烷-1-醇，不能写成 2-甲氧基乙醇。
   只保留名自带官能团时除外（乙醇、环己醇）。

**酯单开一条路径**：酸的骨架照常拼，酯基位号不写，烷基来自 `front`，
中文是 酸+烷基+酯（2-羟基丙酸乙酯），英文是 烷基+酸酯（ethyl 2-hydroxypropanoate），
两边词序相反，所以各拼各的。

**中文名不能反查结构**：OPSIN 只认英文 IUPAC 名。`action=read` / `check` 收到中文字符
直接报 `chinese-name-unsupported`，不会假装解析。

**位号省略**要跟着规范走：`dichloromethane`、`ethanol`、`ethene`、`methylbenzene` 都不写位号。
判据是母体碳数为 1、或碳数为 2 且只有一个取代基且无主官能团、或苯环单取代。
桥环/螺环不适用（`1-氮杂双环[2.1.1]己烷` 的 1 不能省）。

**融合杂环守卫**：保留名没命中时会退化成"双环[x.y.z]某烷"，那会把环上杂原子悄悄丢掉。
`hetero_uncovered > 0` 且母体不是保留名时直接拒绝出名字——那种名字看起来正常，其实指错了分子。
保留名（吡啶、呋喃）自带杂原子，守卫跳过。

**苯环俗名**：中文教材写甲苯、氯苯、硝基苯，不写甲基苯。只有苯环 + 单个取代基 +
无位号歧义时才启用俗名表，`1,2-二甲基苯` 不会误变成甲苯。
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

实测（2026-12-11）。检验脚本随仓库分发：`docs/nomen-check.py`（基础 59 条）、`docs/nomen-check-advanced.py`（复杂 35 条），改完代码直接重跑。

| 集子 | 规模 | 英文自装成功 | 与引擎一致 | OPSIN 回读一致 | 错结构 | 中文出得来 |
|:--|:--|:--|:--|:--|:--|:--|
| 教科书分子（手编：链/环/桥/螺/稠/杂环/手性/多官能团/酯/酰胺/腈/醚/卤代） | 59 | 59 | 59 | 59 | 0 | 59 |
| 复杂命名（多官能团、环上羧酸、酯、N-取代酰胺、立体多中心） | 35 | 34 | 34 | 35 | 0 | 35 |
| 三组 2017 规范实例（《大学化学》原文） | 3 | 3 | 3 | 3 | 0 | 3 |
| ZINC22 类药物抽样 | 200 | 1 | 1 | 195 | 0 | 1 |

结论要分开看：

- **结构 → 名称** 这一半可以放心用：药物分子 200 条里没有一个名字指向错误的结构。
  读不回的 5 条（2.5%）是 openclatura 写小写 `s/r`（顺反）描述符、OPSIN 只认大写 `R/S`。
- **教科书范围** 英文自装与中文装配都覆盖到；英文自装与 openclatura 逐字一致 58/59，
  唯一差异是 `1-phenylethanone` vs `1-phenylethan-1-one`（后缀位号是否重复写出，两者都合法）。
- **类药物分子** 自装覆盖低（200 条里 1 条），卡在深嵌套取代基的词表上；缺词就整名不给，英文退回引擎成品名并标注 `assembler`，中文列 `pending`。自装拒绝而不是硬拼，所以错结构仍是 0。

已知边界：

- 英文自装超出词表时退回 openclatura 的成品名，并在 `assembler` 字段标注来源。
- 中文装配没有兜底，缺词即 `pending`。
- openclatura 覆盖链/环 1–1000 个骨架原子、稠环/螺环/桥环、Blue Book 保留名；
  聚合物、配位化合物、部分天然产物直接失败并报 `naming-failed`。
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

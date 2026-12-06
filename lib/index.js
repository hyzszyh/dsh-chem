// dsh-chem — 16 tools, one engine. 15 of them are thin forwarders: each picks
// arguments, calls bin/chem.py through ./engine.js, and hands back the JSON
// envelope. No chemistry, no COM, no ctypes in this file.
//
// Why so thin: the Python package owns all computation, so a chemistry fix
// never needs a plugin reload, and the same entry point is what the sidebar
// panel and the CLI use -- one code path, one set of numbers.

import { defineTool } from '@deepseek-ai/dsh-tools'

import { startBridge } from './sidebar-bridge.js'
import { call, status } from './engine.js'
import {
  arrangeInto,
  listHistory,
  rollbackCanvas,
  editorDir, emptyDoc, fragToMolblock, fragments, molblockToDoc,
  readCanvas, readHandoff, writeCanvas,
} from './canvas.js'
import { createGate } from './tools-gate.js'

export const name = 'dsh-chem'
export const inject = ['tools']

const MAX_INLINE = 100

function headline(payload) {
  const lines = []
  if (payload && payload.ok === false) {
    const failure = payload.failure || {}
    lines.push('✗ ' + (failure.code || 'failed'))
    if (failure.message) lines.push('   ' + failure.message)
    if (failure.hint) lines.push('   修正：' + failure.hint)
    return lines
  }
  lines.push('✓ ' + ((payload && payload.channel) || 'ok'))
  const data = payload && payload.data && typeof payload.data === 'object' ? payload.data : (payload || {})
  for (const [key, value] of Object.entries(data)) {
    if (key === 'ok' || value === null || value === undefined || value === '') continue
    if (typeof value === 'object') continue
    const text = String(value)
    if (text.length > MAX_INLINE) continue
    lines.push('   ' + key + ': ' + text)
  }
  for (const warning of (payload && payload.warnings) || []) {
    lines.push('   ! ' + String(warning).slice(0, MAX_INLINE))
  }
  return lines
}

const OUTPUT = {
  schema: { type: 'string' },
  render: (_args, value) => {
    let payload = null
    try { payload = JSON.parse(value) } catch { /* not ours to format */ }
    if (!payload) return [{ type: 'text', text: value }]
    const head = headline(payload)
    const full = JSON.stringify(payload, null, 2)
    return [{ type: 'text', text: head.length ? head.join('\n') + '\n\n— 完整结果 —\n' + full : full }]
  },
}

const asText = (payload) => JSON.stringify(payload, null, 2)

// Tool table. `description` is the agent-facing contract: first sentence says
// when to reach for it, the rest says what it refuses to guess.
const TOOLS = [
  {
    name: 'chem_parse',
    cmd: 'parse',
    description: '把「名字 / 缩写 / 截图 / 氨基酸序列」变成结构。凡是用户给的是文字描述或图片而不是 SMILES，先用它。图片识别走本机双引擎投票（molvec + DECIMER，可选 MolScribe 第三票），多候选与置信度一起返回，不会凭记忆编一个结构。名字先查内置词典再走 OPSIN（需要本机 java）。CAS 号不解析：本机没有 CAS 库，只有 network=true 时才会拿 CAS 号去查 PubChem。',
    parameters: {
      source: { type: 'string', required: true, description: '名称、缩写、图片路径，或序列（CAS 号会返回 unsupported-cas）' },
      kind: { type: 'string', description: 'name | image | seq，留空自动判断' },
      network: { type: 'boolean', description: '可选：允许联网查 PubChem（默认关）' },
    },
  },
  {
    name: 'chem_clean',
    cmd: 'clean',
    description: '结构体检与修好：价键、芳香性、电荷、自由基、断开的片段、未标手性、原子过近，外加去盐/中和/互变异构归一/药化结构警示（PAINS 等）。交作业或入库前跑一遍，比盯图看可靠。',
    parameters: {
      smiles: { type: 'string', required: true, description: 'SMILES 或 molblock' },
      action: { type: 'string', description: 'check（只报）| fix（顺手修）| filter（药化警示），默认 check' },
    },
  },
  {
    name: 'chem_draw',
    cmd: 'draw',
    description: '出图：分子、反应式、机理箭头、联系表、3D 构象。可按期刊宽度与 dpi 出 PNG/SVG/向量 PDF/TIFF/EPS，留白与键长有阈值检查。全程本地 RDKit，不启动 ChemDraw。view=mol 单分子；view=grid 在 smiles 里传逗号或换行分隔的多个分子；view=mech 必须给 arrows（否则返回 missing-arrows，不会给一张没有箭头的「机理图」）；view=rxn 传 A.B>>C.D；view=3d 出 mol/xyz/pdb。不给 out 时图只在返回值里（path=null）。',
    parameters: {
      smiles: { type: 'string', description: 'SMILES 或 molblock；view=grid 时传多个（逗号/换行分隔），view=rxn 时传反应 SMILES' },
      view: { type: 'string', description: 'mol（默认）| rxn | mech | grid | 3d' },
      arrows: { type: 'array', items: { type: 'string' }, description: 'view=mech 用：每根电子箭头 "起点原子序号,终点原子序号[,弯曲0.25]"，序号从 0 起' },
      widthMm: { type: 'number', description: '物理宽度（毫米），如 85 / 170' },
      dpi: { type: 'number', description: '分辨率，默认 300' },
      format: { type: 'string', description: 'png | svg | pdf | tif | eps，默认 png' },
      out: { type: 'string', description: '输出文件路径；不给则只在返回值里' },
    },
  },
  {
    name: 'chem_props',
    cmd: 'props',
    description: '算性质：分子式、精确质量、分子量、logP、TPSA、氢键给受、可旋转键、环系、Fsp3、QED、复杂度。数值来自本机 RDKit，同一输入永远同一答案，不要自己心算或用模型记忆。',
    parameters: {
      smiles: { type: 'string', required: true, description: 'SMILES 或 molblock' },
      fields: { type: 'string', description: '可选：逗号分隔的字段名，留空返回全套' },
    },
  },
  {
    name: 'chem_calc',
    cmd: 'calc',
    description: '算账：反应配平、当量/投料质量、理论产率、高分辨质谱文字（calcd/found 句）、96 孔板加样表与稀释序列。给反应 SMILES 就能用，不猜数字；配不平会说清缺哪一步，不硬凑系数。',
    parameters: {
      kind: { type: 'string', description: 'stoich | hrms | plate，默认 stoich' },
      reaction: { type: 'string', description: '反应 SMILES，如 CC(=O)O.OCC>>CC(=O)OCC.O' },
      smiles: { type: 'string', description: 'kind=hrms 时用' },
      scaleMmol: { type: 'number', description: '投料 mmol，默认 1' },
      yieldPercent: { type: 'number', description: '可选：收率百分比' },
    },
  },
  {
    name: 'chem_compare',
    cmd: 'compare',
    description: '比较：相似性打分（ECFP/MACCS/Tanimoto）、共同骨架 MCS、聚类与代表性挑样、SAR 表。分子库挑候选、问「这两个像不像」、找共同核心时用它。',
    parameters: {
      mode: { type: 'string', description: 'sim（默认）| mcs | cluster | sar' },
      query: { type: 'string', description: '查询分子 SMILES' },
      smilesList: { type: 'string', description: '候选分子，换行或逗号分隔' },
    },
  },
  {
    name: 'chem_table',
    cmd: 'table',
    description: '批量算表与实验数据处理：一批 SMILES → 描述符表 → 条件筛选排序 → CSV；也能做数据清洗与 IC50 四参数拟合。三百个分子的活不要手算。action=fit 要给 x（浓度）与 y（响应）两组数。',
    parameters: {
      action: { type: 'string', description: 'matrix（默认）| clean | fit' },
      smilesList: { type: 'string', description: '分子列表，换行或逗号分隔' },
      filter: { type: 'string', description: '可选：筛选表达式，如 MW<250 and HBD<=2' },
      sort: { type: 'string', description: '可选：按某个描述符排序（如 mw）' },
      x: { type: 'array', items: { type: 'number' }, description: 'action=fit 用：浓度序列（必须为正数）' },
      y: { type: 'array', items: { type: 'number' }, description: 'action=fit 用：对应的响应值' },
      out: { type: 'string', description: '可选：CSV 输出路径（仅 matrix）' },
    },
  },
  {
    name: 'chem_db',
    cmd: 'db',
    description: '本地小分子库存与检索：导入 SMILES/CSV/SDF、按编号取、子结构查（SMARTS）、相似度查（Morgan Tanimoto）、按 InChIKey 去重。给一批分子建可反复查询的库时用它，不要每次重算。op=sim 走相似度而不是子结构；op=dedupe 带 input 时是「导入前预演去重」，不带 input 时扫描库里的重复。',
    parameters: {
      op: { type: 'string', description: 'import | get | sub | sim | dedupe（也接受 list / stats / export / remove）' },
      db: { type: 'string', description: '库文件路径（.sqlite）；不给就用 %LOCALAPPDATA%\\dsh-chem\\library.db' },
      input: { type: 'string', description: 'op=import / dedupe 的数据来源：文件路径或分子文本（换行/逗号分隔）' },
      query: { type: 'string', description: 'op=get 的编号或 InChIKey / op=sub 的 SMARTS / op=sim 的 SMILES' },
      limit: { type: 'number', description: '返回条数上限，默认 50' },
    },
  },
  {
    name: 'chem_ml',
    cmd: 'ml',
    description: '从结构建预测模型：描述符 → 训练 → 骨架切分交叉验证 → 指标 → 对新分子预测。交叉验证按 Murcko 骨架分组（同一骨架的分子不跨折），所以指标回答的是「换一个新骨架还灵不灵」；数据量小时不要吹指标，骨架切分不给面子；不适用的场景会明说样本不足。action=predict 要用 name 指定训练返回的模型名。',
    parameters: {
      action: { type: 'string', description: 'train | predict | evaluate（evaluate 只算指标、不存模型）' },
      data: { type: 'string', description: 'CSV 路径或 CSV 文本，含 smiles 与目标列' },
      target: { type: 'string', description: '目标列名（默认 activity）' },
      model: { type: 'string', description: 'train 的算法：rf | gb | linear，默认 rf（predict 时忽略）' },
      name: { type: 'string', description: '模型名：train 时给（默认按时间戳），predict 时必填' },
      out: { type: 'string', description: '可选：模型与 meta 的输出目录（默认 %LOCALAPPDATA%\\dsh-chem\\models）' },
    },
  },
  {
    name: 'chem_enum',
    cmd: 'enum',
    description: '铺开结构：同系列变体、立体异构枚举、R 基/组合库、互变异构枚举。出题、做库设计、检查有没有漏掉对应异构体时用它。',
    parameters: {
      mode: { type: 'string', description: 'variant | stereo | library | tautomer' },
      scaffold: { type: 'string', description: '带 [*] 的骨架 SMILES' },
      substituents: { type: 'string', description: '取代基 SMILES，换行或逗号分隔' },
      smiles: { type: 'string', description: 'mode=stereo/tautomer 时的输入分子' },
    },
  },
  {
    name: 'chem_retro',
    cmd: 'retro',
    description: '逆合成：单步断键给出可能前体（本地模板库 + RDKit RunReactants，秒级），depth=2 做一层启发式多步搜索（最多展开 40 个节点，可能漏解）。给目标分子问「这一步怎么做出来」时用它；它不保证路线可采购可行，只给化学上说得通的断键。',
    parameters: {
      smiles: { type: 'string', required: true, description: '目标分子 SMILES' },
      depth: { type: 'number', description: '1（默认，单步）| 2（多步启发式）' },
    },
  },
  {
    name: 'chem_spectra',
    cmd: 'spectra',
    description: '谱图估算与核对：从 SMILES 出 1H/13C 化学位移规则表、IR 基团、MS 精确质量与加合物；用观测峰核对结构（kind=compare）；从精确质量反推分子式（kind=formula，枚举 + RDBE 过滤并发觉可能的加合物）。不读谱图原始文件（jdx/fid/RAW），也不做寻峰积分——这类请求会返回 unsupported。',
    parameters: {
      kind: { type: 'string', description: 'nmr | ms | formula | compare | ir' },
      input: { type: 'string', description: 'kind=formula 时是精确质量数值；kind=compare 时是观测峰（也可用 peaks）；其余传 SMILES' },
      smiles: { type: 'string', description: '结构 SMILES（kind=compare 时必需）' },
      peaks: { type: 'array', items: { type: 'number' }, description: 'kind=compare 用：观测到的 1H 化学位移（ppm）' },
      tolerance: { type: 'number', description: 'kind=compare 的匹配容差（ppm），默认 0.3' },
    },
  },
  {
    name: 'chem_exam',
    cmd: 'exam',
    description: '教学：批改学生答案（结构式/命名/图片，逐项说明差在哪）、生成批改用的答案与断言集、导出批改报告、给判定口径。判定用 InChIKey 与分子式比对，不用眼睛；错立体化学、互变异构体、同分异构各自单独判定。不生成题目变体——出题变体请用 chem_enum。',
    parameters: {
      action: { type: 'string', description: 'grade（默认）| make（答案+断言集）| report | rubric' },
      answer: { type: 'string', description: '标准答案（SMILES/名称/图片路径）；make 时可给多个，换行分隔' },
      submissions: { type: 'string', description: '学生答案，换行分隔' },
      out: { type: 'string', description: 'action=report 的 docx 路径' },
      title: { type: 'string', description: 'action=report 的标题' },
    },
  },
  {
    name: 'chem_office',
    cmd: 'office',
    description: '把结构交付到文档里：Word/PPT 中插入结构图或已有的图（imagePath）、生成 SI 三线表（rows 或 db 二选一）、把结构画进页。纯图片插入不必用它，直接 chem_draw 即可。可编辑的 ChemDraw OLE 对象本机不可用，会明确告知并退回 600 dpi PNG。',
    parameters: {
      target: { type: 'string', description: 'docx | pptx | si-table' },
      path: { type: 'string', description: '目标文档路径（不存在则新建）；要给绝对路径' },
      smiles: { type: 'string', description: '要画进文档的分子（si-table 不用）' },
      imagePath: { type: 'string', description: '可选：已有的图片路径，给了就用它而不再画' },
      title: { type: 'string', description: '文档标题 / 表格标题' },
      caption: { type: 'string', description: '可选：图/表题注' },
      rows: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            canonical: { type: 'string' },
            formula: { type: 'string' },
            mw: { type: 'number' },
            name: { type: 'string' },
          },
        },
        description: 'si-table 的行：[{canonical, formula, mw, logp, tpsa, name}, ...]',
      },
      db: { type: 'string', description: 'si-table 也可以直接指向 chem_db 建的 .sqlite 库' },
      columns: { type: 'string', description: '可选：列顺序，逗号分隔，默认 canonical,formula,mw,logp,tpsa,name' },
    },
  },
  {
    name: 'chem_vendor',
    cmd: 'vendor',
    description: '厂商通道，只做 ChemDraw/KingDraw 专属格式：读 .cdx（ChemDraw 二进制）、探测安装、出厂商预览图、关窗口。写 .cdx 依赖 ChemDraw COM，本机实测 SaveAs 是静默空操作，会返回 vendor-save-failed——要可编辑文件请写 cdxml（面板编辑器）或用 ChemDraw 界面另存。cdxml / sdf / mol 是本地格式，在面板编辑器里改（/edit 是面板的内部通道，不是工具）；EPS 用 chem_draw format=eps。',
    parameters: {
      do: { type: 'string', description: 'cdx-read | cdx-write | preview | info | probe | close' },
      path: { type: 'string', description: '文件路径（.cdx）' },
      smiles: { type: 'string', description: '要写进 .cdx 的分子，可选' },
    },
  },
]

// ---------------------------------------------------------------- 画布工作区
//
// 侧栏画布的真身是 canvas.json（见 lib/canvas.js）。这个工具只做搬运：
//   get      把画布上的分子逐个读成 SMILES（一个连通分量 = 一个分子）
//   set/add  把对话算出来的结构推回画布，多个分子按网格并排
//   handoff  取用户点「发到会话」时提交的那一份
// SMILES <-> 画布要 2D 坐标，只有这一步问引擎（edit:import / edit:export）。
async function importOne(source) {
  const res = await call('edit', { action: 'import', source })
  if (!res || !res.ok || !res.data || !res.data.mol) {
    return { ok: false, error: (res && res.failure && res.failure.message) || ('解析不了：' + source) }
  }
  const parsed = molblockToDoc(res.data.mol)
  if (!parsed.ok) return { ok: false, error: parsed.error }
  const parts = fragments(parsed.doc)
  if (!parts.length) return { ok: false, error: '空结构' }
  return { ok: true, frag: parts[0], smiles: res.data.smiles || source }
}

async function exportOne(frag, name) {
  const block = fragToMolblock(frag, name)
  const res = await call('edit', { action: 'export', mol: block, format: 'smiles' })
  if (res && res.ok && res.data) return res.data.text
  return null
}

function itemsOf(args) {
  const list = []
  if (Array.isArray(args.smiles)) for (const s of args.smiles) if (s) list.push({ smiles: String(s), label: '' })
  if (Array.isArray(args.molecules)) {
    for (const m of args.molecules) {
      if (typeof m === 'string') { if (m) list.push({ smiles: m, label: '' }); continue }
      if (m && m.smiles) list.push({ smiles: String(m.smiles), label: String(m.label || '') })
    }
  }
  return list.slice(0, 24)
}

async function workspace(args = {}) {
  const action = String(args.action || 'get').toLowerCase()
  const state = readCanvas()
  if (action === 'status') {
    return { ok: true, channel: 'canvas', data: {
      rev: state.rev, molecules: fragments(state.doc).length,
      updatedAt: state.updatedAt, source: state.source, dir: editorDir(),
    } }
  }
  if (action === 'clear') {
    const written = writeCanvas(emptyDoc(), { source: 'agent' })
    return { ok: true, channel: 'canvas', data: { cleared: true, rev: written.rev } }
  }
  if (action === 'history') {
    const items = listHistory(20)
    return { ok: true, channel: 'canvas', data: { dir: editorDir(), current: state.rev, versions: items } }
  }
  if (action === 'rollback') {
    const rev = Number(args.rev)
    if (!rev) return { ok: false, failure: { code: 'no-rev', message: 'rollback 要带 rev（先用 history 看有哪几版）' } }
    const rolled = rollbackCanvas(rev)
    if (!rolled.ok) return { ok: false, failure: { code: 'no-such-rev', message: rolled.error, known: rolled.known } }
    return { ok: true, channel: 'canvas', data: rolled }
  }
  if (action === 'handoff') {
    const payload = readHandoff({ consume: true })
    if (!payload) {
      return { ok: false, failure: { code: 'empty-handoff', message: '用户还没在侧栏点过「发到会话」', hint: '让用户在编辑器里点一次那个按钮' } }
    }
    const parts = fragments(payload.doc)
    const molecules = []
    for (let i = 0; i < parts.length && i < 12; i += 1) {
      molecules.push({ index: i + 1, label: payload.labels[i] || '', atoms: parts[i].atoms.length, smiles: await exportOne(parts[i], 'handoff' + (i + 1)) })
    }
    return { ok: true, channel: 'canvas', data: { createdAt: payload.createdAt, note: payload.note, rev: payload.rev, molecules } }
  }
  if (action === 'get') {
    const parts = fragments(state.doc)
    const limit = args.full ? parts.length : Math.min(parts.length, 12)
    const molecules = []
    for (let i = 0; i < limit; i += 1) {
      molecules.push({ index: i + 1, atoms: parts[i].atoms.length, bonds: parts[i].bonds.length, smiles: await exportOne(parts[i], 'canvas' + (i + 1)) })
    }
    return { ok: true, channel: 'canvas', data: { rev: state.rev, updatedAt: state.updatedAt, source: state.source, count: parts.length, molecules } }
  }
  if (action === 'set' || action === 'add') {
    const items = itemsOf(args)
    if (!items.length) return { ok: false, failure: { code: 'no-input', message: '给 smiles 数组，或 molecules: [{smiles, label}]' } }
    const built = []
    const skipped = []
    for (const item of items) {
      const got = await importOne(item.smiles)
      if (got.ok) built.push(got.frag)
      else skipped.push({ smiles: item.smiles, error: got.error })
    }
    if (!built.length) return { ok: false, failure: { code: 'import-failed', message: '一个都没解析出来', detail: skipped } }
    const base = action === 'add' ? state.doc : emptyDoc()
    const doc = arrangeInto(base, built, { cols: Number(args.cols) || 0 })
    const written = writeCanvas(doc, { source: 'agent', labels: items.map((i) => i.label) })
    if (!written.ok) return { ok: false, failure: { code: 'conflict', message: '画布刚被面板改过，稍后再试一次', rev: written.rev } }
    return { ok: true, channel: 'canvas', data: { action, added: built.length, skipped, rev: written.rev, molecules: fragments(doc).length } }
  }
  return { ok: false, failure: { code: 'unknown-action', message: '认识的 action：get | set | add | clear | handoff | status' } }
}

// ---------------------------------------------------------------- C1 自动上画布
// chem_draw 画完顺手把结构推到侧栏画布，省掉「再手抄一遍 SMILES」这一步。
// 默认开；DSH_CHEM_AUTOCANVAS=0 关掉。画布空、或只有同一个分子时替换，否则追加。
function autoCanvasOn() {
  const flag = process.env.DSH_CHEM_AUTOCANVAS
  return String(flag === undefined || flag === '' ? '1' : flag) !== '0'
}

function fragSignature(frag) {
  return frag.atoms.length + ':' + frag.atoms.map((atom) => atom.el).sort().join(',')
}

export async function pushAfterDraw(args, result) {
  if (!autoCanvasOn() || !result || !result.ok) return null
  const source = args.smiles || args.structure || args.molblock || args.name
  if (!source) return null
  try {
    const got = await importOne(String(source))
    if (!got.ok) return null
    const state = readCanvas()
    const parts = fragments(state.doc)
    const replace = !parts.length
      || (parts.length === 1 && fragSignature(parts[0]) === fragSignature(got.frag))
    const doc = replace ? arrangeInto(emptyDoc(), [got.frag]) : arrangeInto(state.doc, [got.frag])
    const labels = replace ? [String(args.label || '')] : state.labels.concat([String(args.label || '')])
    const written = writeCanvas(doc, { source: 'auto-draw', labels })
    return written && written.ok ? written.rev : null
  } catch (error) {
    return null
  }
}

export function apply(ctx) {
  const runtime = status()

  // ------------------------------------------------------------ 按需可见的闸门
  // 16 个工具的 schema 序列化后 9,667 字符（约 3.4k token），随每个请求注入工具
  // 面，与本次会话是否涉及化学无关。这里把固定成本改成按需：会话里先调一次
  // chem_tools(action="enable")，其余工具才在下一个模型 step 出现；
  // `register(definition, { when })` 每个 step 求值一次，false 时整段 schema
  // 不进请求（不只是调用被拒）。闸门只开不关，理由见 tools-gate.js。
  const gate = createGate()
  // `when` 与 execute 拿到的 agent 不是同一种对象：2026-12-06 实测，execute 里
  // `agent.session.id` 有值，`when` 的上下文里却是空的，于是闸门在所有会话上都放行。
  // 两条路径统一按同一个顺序解析，并接受 sessionId 写法。
  const agentOf = (candidate) => {
    const direct = candidate || null
    if (direct && ((direct.session && direct.session.id) || direct.sessionId)) return direct
    try {
      const svc = typeof ctx.get === 'function' ? ctx.get('agents') : null
      const found = svc && typeof svc.currentInitiator === 'function' ? svc.currentInitiator() : null
      if (found) return found
    } catch (error) { /* 服务未挂载 */ }
    return direct
  }
  const whenVisible = (context) => {
    const agent = agentOf(context && context.agent)
    return gate.noteWhen(agent, gate.enabled(agent))
  }
  // execute 里拿不到 agent 时，退回宿主 agents 服务的「当前发起者」——它正是为
  // “把发起 Agent 带过一整条异步调用链”准备的。解析逻辑与 whenVisible 共用一份。
  const agentOfExec = (exec) => {
    try { if (exec && exec.agent) return agentOf(exec.agent) } catch (error) { /* 继续退让 */ }
    return agentOf(null)
  }

  for (const spec of TOOLS) {
    ctx.tools.register(defineTool({
      name: spec.name,
      description: spec.description,
      parameters: spec.parameters,
      output: OUTPUT,
      async execute(args) {
        if (!runtime.ready) {
          return asText({
            ok: false,
            failure: { code: 'no-runtime', message: '运行时未就绪，工具无法执行', hint: runtime.hint },
          })
        }
        const result = await call(spec.cmd, args || {})
        if (spec.cmd === 'draw') await pushAfterDraw(args || {}, result)
        return asText(result)
      },
    }), { when: whenVisible })
  }
  // ---------------------------------------------------------------- 画布工具
  // 16 个工具里的一个例外：它不转发给 Python，而是读写侧栏的 canvas.json。
  // 这样"用户在面板画、agent 在对话算、结果回到面板"才是同一张画布。
  ctx.tools.register(defineTool({
    name: 'chem_workspace',
    description: '侧栏画布的多分子进出口：get 把面板上的分子逐个读成 SMILES；set 用给定结构重画画布；add 把结构追加到画布右侧（多个分子按网格并排）；handoff 取用户点「发到会话」提交的那一份；history 看最近 20 版；rollback 退回某一版（回退本身也算新一版，能再退回来）。典型用法：用户在面板画好反应物 → get → 你算出产物 → add 推回面板。',
    // 参数写成 dsh-tools 的「参数映射」，不是原始 JSON Schema。
    // 宿主只认 { 参数名: 值schema }；写成 { type:'object', properties:{…} } 会在
    // defineTool 里抛 JsonSchemaError，整个 apply 回滚，16 个工具一个都不剩。
    parameters: {
      action: { type: 'string', description: 'get（默认）| set | add | clear | handoff | status | history | rollback' },
      rev: { type: 'number', description: 'rollback 用：要退回到哪一版（history 里列出的 rev）' },
      smiles: { type: 'array', items: { type: 'string' }, description: '要推到画布的结构（SMILES / 名字 / CAS），set/add 用' },
      molecules: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: true,
          properties: {
            smiles: { type: 'string', required: true },
            label: { type: 'string' },
          },
        },
        description: '同 smiles，但可带 label：[{smiles, label}]',
      },
      labels: { type: 'array', items: { type: 'string' }, description: '每个分子对应的标签，可选' },
      cols: { type: 'number', description: '网格列数，默认按个数自动（最多 4 列）' },
      full: { type: 'boolean', description: 'get 时导出全部片段（默认最多 12）' },
    },
    output: OUTPUT,
    async execute(args) {
      try {
        return asText(await workspace(args || {}))
      } catch (error) {
        return asText({ ok: false, failure: { code: 'workspace-failed', message: String((error && error.message) || error) } })
      }
    },
  }), { when: whenVisible })

  // ---------------------------------------------------------------- 总闸与目录
  // 本会话唯一常驻的化学工具（序列化 342 字符，实测 2026-12-06）。描述必须让模型在
  // “要算化学”时第一反应是它，否则只会撞上 UNKNOWN_TOOL —— 那不是能力缺失，是没开闸。
  const INVENTORY = TOOLS.map((spec) => ({
    name: spec.name,
    line: String(spec.description || '').split('。')[0],
  })).concat([{
    name: 'chem_workspace',
    line: '侧栏画布的多分子进出口：把面板上的分子读成 SMILES，或把结构推回画布',
  }])

  ctx.tools.register(defineTool({
    name: 'chem_tools',
    description: '化学工具箱的总闸与目录。本会话第一次涉及化学（分子、结构式、SMILES/InChI、分子式、性质、配图、配平投料、批改、3D 构象）时，先调 action="enable"：其余 16 个 chem_* 工具会在下一个模型 step 出现，本会话不再关闭。只想看有什么工具用 action="list"。未启用时直接调 chem_parse 之类会得到 UNKNOWN_TOOL，那是没开闸，不是能力缺失。',
    parameters: {
      action: { type: 'string', description: 'enable 打开本会话的化学工具；list（默认）只看目录，不改变可见性' },
    },
    output: OUTPUT,
    async execute(args, exec) {
      const action = String((args && args.action) || 'list').toLowerCase()
      if (action === 'enable') {
        const opened = gate.enable(agentOfExec(exec))
        return asText({
          ok: true,
          channel: 'chem-tools',
          data: {
            enabled: true,
            session: opened.session || '(未知会话，已全局放行)',
            note: '下一个模型 step 起这 16 个工具可直接调用；本会话不再关闭。',
            tools: INVENTORY.map((tool) => tool.name),
          },
        })
      }
      return asText({
        ok: true,
        channel: 'chem-tools',
        data: {
          enabled: gate.enabled(agentOfExec(exec)),
          count: INVENTORY.length,
          tools: INVENTORY.map((tool) => tool.name + ' — ' + tool.line),
          hint: '要算化学就 action="enable"。',
          lastWhen: gate.lastWhen(),
        },
      })
    },
  }))

  // The panel cannot spawn Python, so the host half opens a loopback bridge and
  // forwards only the 15 registered names. Started here (not at import time) so a
  // failed bind never takes the tool registration down with it.
  let bridge = null
  try {
    bridge = startBridge(ctx)
  } catch (error) {
    ctx?.logger?.warn?.('[dsh-chem] panel bridge failed to start: ' + String((error && error.message) || error))
  }
  // 插件被停用/重挂时必须把监听关掉，否则同一进程里会越积越多，
  // 新实例只能往上找端口，客户端还优先打到旧代码那个（2026-11-22 实测）。
  if (bridge && typeof ctx.effect === 'function') {
    try {
      ctx.effect(() => () => {
        try { bridge.close() } catch (error) { /* 已经关了 */ }
      })
    } catch (error) { /* effect 注册失败时至少保留 closeBridge */ }
  }

  // Warm the resident OCR readers in the background. DECIMER spends ~60 s
  // importing TensorFlow before it can read a picture; paying that once at
  // startup means the first real call costs seconds. Fire and forget: a failed
  // warm-up only falls back to the one-shot worker, which is slower, not wrong.
  setTimeout(() => {
    try { call('ocr-warm', {}, { timeoutMs: 240000 }).catch(() => {}) } catch (error) { /* tools still work */ }
  }, 1500)

  // Exposed for the contract test and for the sidebar panel: one place that
  // knows both the declared tool names and the runtime they will use.
  return {
    tools: TOOLS.map((t) => t.name).concat(['chem_workspace', 'chem_tools']),
    runtime,
    bridgePort: bridge ? bridge.port() : null,
    closeBridge: () => { try { bridge?.close() } catch (error) { /* already gone */ } },
    gate: () => ({ alwaysOn: gate.alwaysOn, sessionsEnabled: gate.size(), latched: gate.latched() }),
  }
}
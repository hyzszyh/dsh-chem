// dsh-chem — 17 tools, one engine. 16 of them are thin forwarders: each picks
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
    description: "将名称、缩写、图片或氨基酸序列转换为结构。输入不是 SMILES 时先使用此工具。图片识别会比较本机 molvec、DECIMER 及可选的 MolScribe 结果，并返回候选与置信度。名称先查内置词典，再使用需要 Java 的 OPSIN。默认不联网；network=true 时可通过 PubChem 查询 CAS 号。",
    parameters: {
      source: { type: 'string', required: true, description: '名称、缩写、图片路径，或序列（CAS 号会返回 unsupported-cas）' },
      kind: { type: 'string', description: 'name | image | seq，留空自动判断' },
      network: { type: 'boolean', description: '可选：允许联网查 PubChem（默认关）' },
    },
  },
  {
    name: 'chem_clean',
    cmd: 'clean',
    description: "检查价键、芳香性、电荷、自由基、片段连接、手性和原子间距，并可执行去盐、中和、互变异构归一及 PAINS 等药化结构警示。action=check 只检查，fix 同时修正，filter 只做结构警示。",
    parameters: {
      smiles: { type: 'string', required: true, description: 'SMILES 或 molblock' },
      action: { type: 'string', description: 'check（只报）| fix（顺手修）| filter（药化警示），默认 check' },
    },
  },
  {
    name: 'chem_name',
    cmd: 'name',
    description: "结构 ⇄ 名称。action=en 出英文 IUPAC 名，zh 出中文系统名（中国化学会 2017：取代基按字母序、位号插入母体名），read 把名称读回结构，why 逐段说明母体选择、编号、取代基来源与 Blue Book 条款，check 判定一个名字与一个结构是否对得上，rule 查本机规则词表。写出的名字默认带回读校验（OPSIN 解析回结构、InChIKey 全等才算通过）。order=cip 可切到 1980 规范的次序规则排法。",
    parameters: {
      action: { type: 'string', description: 'en（默认）| zh | read | why | check | rule' },
      smiles: { type: 'string', description: '结构（SMILES 或 molblock）；read 以外都要' },
      name: { type: 'string', description: '名称：read 的输入，check 的比对对象' },
      style: { type: 'string', description: '位号写法：infix（默认，丁烷-2-醇）| prefix（2-丁醇）' },
      order: { type: 'string', description: '取代基序：alpha（默认，2017 字母序）| cip（次序规则）' },
      dialect: { type: 'string', description: '用字：c2017（默认）| c1980' },
      verify: { type: 'boolean', description: '是否回读校验，默认 true' },
      query: { type: 'string', description: 'action=rule 的检索词，如 suffixes.xml 或 aza' },
    },
  },
  {
    name: 'chem_draw',
    cmd: 'draw',
    description: "绘制分子、反应式、机理箭头、联系表和 3D 构象，可导出 PNG、SVG、PDF、TIFF、EPS。支持毫米宽度和 dpi 设置。view=mol 绘制单分子，grid 接收多个 SMILES，rxn 使用 A.B>>C.D，mech 必须提供 arrows，3d 输出 mol/xyz/pdb。指定 out 时写入文件，否则只返回结果。",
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
    description: "计算分子式、精确质量、分子量、logP、TPSA、氢键供受体数、可旋转键、环系、Fsp3、QED 和复杂度。结果由本机 RDKit 计算，fields 可限定返回字段。",
    parameters: {
      smiles: { type: 'string', required: true, description: 'SMILES 或 molblock' },
      fields: { type: 'string', description: '可选：逗号分隔的字段名，留空返回全套' },
    },
  },
  {
    name: 'chem_calc',
    cmd: 'calc',
    description: "配平反应并计算投料质量、理论产率、HRMS 的 calcd/found 文本，或生成 96 孔板加样表与稀释序列。kind 可选 stoich、hrms、plate；无法配平的反应会返回缺失步骤。",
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
    description: "比较分子相似性（ECFP、MACCS、Tanimoto）、共同骨架（MCS），或对分子库聚类、挑选代表分子、生成 SAR 表。mode 可选 sim、mcs、cluster、sar。",
    parameters: {
      mode: { type: 'string', description: 'sim（默认）| mcs | cluster | sar' },
      query: { type: 'string', description: '查询分子 SMILES' },
      smilesList: { type: 'string', description: '候选分子，换行或逗号分隔' },
    },
  },
  {
    name: 'chem_table',
    cmd: 'table',
    description: "由一批 SMILES 生成描述符表，按条件筛选和排序并导出 CSV；也可清洗数据或拟合 IC50 四参数曲线。拟合时提供浓度 x 和响应 y。",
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
    description: "管理本地 SQLite 分子库。支持导入 SMILES、CSV、SDF，按编号或 InChIKey 取值，以及子结构、相似度检索和去重。sim 按相似度检索；dedupe 带 input 时预演导入去重，否则检查库内重复。",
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
    description: "用分子描述符训练预测模型，按 Murcko 骨架分组交叉验证，再预测新分子。评估结果用于判断对新骨架的适用性；样本不足时会明确说明。action=predict 需指定训练返回的模型 name。",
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
    description: "生成同系列变体、立体异构体、组合库或互变异构体，可用于结构设计和检查对应异构体。mode 可选 variant、stereo、library、tautomer。",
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
    description: "根据本地模板和 RDKit 反应规则给出可能的单步断键前体。depth=2 会尝试两步启发式搜索，节点数有限，结果可能遗漏路线，需进一步确认可操作性。",
    parameters: {
      smiles: { type: 'string', required: true, description: '目标分子 SMILES' },
      depth: { type: 'number', description: '1（默认，单步）| 2（多步启发式）' },
    },
  },
  {
    name: 'chem_spectra',
    cmd: 'spectra',
    description: "从 SMILES 估算 1H/13C 化学位移和 IR 基团，计算 MS 精确质量与加合物，比较观测峰，或由精确质量推断分子式。kind 可选 nmr、ms、formula、compare、ir。不读取 jdx/fid/RAW 原始谱图，也不做寻峰积分。",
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
    description: "批改结构式、名称或图片答案，生成答案与断言集、判定口径及 Word 报告。使用 InChIKey 和分子式判定，并分别报告立体化学、互变异构和同分异构问题。题目变体使用 chem_enum。",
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
    description: "将结构图或已有图片插入 Word、PPT，或生成 SI 三线表。纯图片导出可直接使用 chem_draw。ChemDraw OLE 对象不可用时，文档中插入 600 dpi PNG。",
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
    description: "读取 CDX、检测 ChemDraw 安装、生成预览或关闭窗口。CDX 写入依赖 ChemDraw COM，失败时返回 vendor-save-failed；可编辑文件可使用 CDXML。EPS 导出使用 chem_draw。",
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
  // 17 个工具的 schema 序列化后 9,667 字符（约 3.4k token），随每个请求注入工具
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
  // 17 个工具里的一个例外：它不转发给 Python，而是读写侧栏的 canvas.json。
  // 这样"用户在面板画、agent 在对话算、结果回到面板"才是同一张画布。
  ctx.tools.register(defineTool({
    name: 'chem_workspace',
    description: '在对话与侧栏画布之间同步结构。get 读取画布上的分子，set 替换画布，add 追加结构，handoff 获取用户发送的内容，history 和 rollback 查看或恢复历史版本。',
    // 参数写成 dsh-tools 的「参数映射」，不是原始 JSON Schema。
    // 宿主只认 { 参数名: 值schema }；写成 { type:'object', properties:{…} } 会在
    // defineTool 里抛 JsonSchemaError，整个 apply 回滚，17 个工具一个都不剩。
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
    description: '查看或开启化学工具。会话首次涉及分子、结构式、性质、配图、计算或批改时，调用 action="enable"；后续模型步骤可使用其余 17 个工具，本会话不再自动关闭。action="list" 只查看目录。',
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
            note: '下一个模型 step 起这 17 个工具可直接调用；本会话不再关闭。',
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
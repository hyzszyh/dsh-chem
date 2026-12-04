// 画布文档的共享层：编解码 + 落盘 + 多分子排版。
//
// 画布的真身是编辑器那份 JSON（atoms/bonds/arrows/texts/shapes），不是图片。
// 桥（面板读写）和 chem_workspace 工具（agent 读写）都走这里，两端用同一份
// 格式，才不会出现「面板看到 3 个分子、agent 只数出 1 个」这种漂移。
//
// 为什么要自己写 molblock：面板与 agent 之间交换的是结构，不是像素；RDKit 只认
// 标准 molfile，而画布是自己的 JSON。转换只做 V2000，够用且能双向。
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// 编辑器 1 单位 = 0.6667 Å；molblock 用 Å。和 web/app/model.js 的 ANGSTROM 对齐。
const ANGSTROM = 1.5
const DOC_VERSION = 1

export function emptyDoc() {
  return { version: DOC_VERSION, atoms: [], bonds: [], arrows: [], texts: [], shapes: [] }
}

function numOr(value, fallback = 0) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

// 只保留编辑器认识的字段；不认识的一律丢弃，别把脏数据带进画布。
export function normalizeDoc(raw) {
  if (!raw || !Array.isArray(raw.atoms) || !Array.isArray(raw.bonds)) return null
  return {
    version: DOC_VERSION,
    atoms: raw.atoms.map((a) => ({
      id: numOr(a.id), el: String(a.el || 'C'), x: numOr(a.x), y: numOr(a.y),
      charge: numOr(a.charge), radical: numOr(a.radical), isotope: numOr(a.isotope),
      label: a.label ? String(a.label) : '', h: (a.h === null || a.h === undefined) ? null : numOr(a.h),
    })),
    bonds: raw.bonds.map((b) => ({
      id: numOr(b.id), a: numOr(b.a), b: numOr(b.b),
      order: numOr(b.order, 1) || 1, stereo: numOr(b.stereo),
    })),
    arrows: Array.isArray(raw.arrows) ? raw.arrows : [],
    texts: Array.isArray(raw.texts) ? raw.texts : [],
    shapes: Array.isArray(raw.shapes) ? raw.shapes : [],
  }
}

export function docHash(doc) {
  return createHash('sha256').update(JSON.stringify(normalizeDoc(doc) || emptyDoc())).digest('hex').slice(0, 16)
}

// 连通分量 = 一个分子。画布是自由的，多分子就是多坨互不相连的原子。
export function fragments(doc) {
  const source = normalizeDoc(doc) || emptyDoc()
  if (!source.atoms.length) return []
  const parent = new Map(source.atoms.map((a) => [a.id, a.id]))
  const find = (x) => {
    let cur = x
    while (parent.get(cur) !== cur) { parent.set(cur, parent.get(parent.get(cur))); cur = parent.get(cur) }
    return cur
  }
  const union = (x, y) => { const rx = find(x); const ry = find(y); if (rx !== ry) parent.set(rx, ry) }
  const ids = new Set(source.atoms.map((a) => a.id))
  for (const b of source.bonds) if (ids.has(b.a) && ids.has(b.b)) union(b.a, b.b)
  const groups = new Map()
  for (const a of source.atoms) {
    const root = find(a.id)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(a.id)
  }
  const out = []
  for (const group of groups.values()) {
    const set = new Set(group)
    const atoms = source.atoms.filter((a) => set.has(a.id))
    const bonds = source.bonds.filter((b) => set.has(b.a) && set.has(b.b))
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity
    for (const a of atoms) { x1 = Math.min(x1, a.x); y1 = Math.min(y1, a.y); x2 = Math.max(x2, a.x); y2 = Math.max(y2, a.y) }
    out.push({ atoms, bonds, bbox: { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 } })
  }
  return out.sort((a, b) => (a.bbox.x1 - b.bbox.x1) || (a.bbox.y1 - b.bbox.y1))
}

function pad(value, width, decimals) {
  const text = Number(value).toFixed(decimals)
  return text.length >= width ? text : ' '.repeat(width - text.length) + text
}

export function fragToMolblock(frag, name = 'structure') {
  const atoms = frag.atoms || []
  const bonds = frag.bonds || []
  const index = new Map(atoms.map((a, i) => [a.id, i + 1]))
  const lines = []
  lines.push(String(name).slice(0, 80))
  lines.push('  dsh-chem  2D')
  lines.push('')
  lines.push(String(atoms.length).padStart(3) + String(bonds.length).padStart(3) + '  0  0  0  0  0  0  0  0999 V2000')
  for (const a of atoms) {
    const symbol = (a.label && a.label.length <= 3) ? a.label : (a.el || 'C')
    lines.push(pad(a.x * ANGSTROM, 10, 4) + pad(a.y * ANGSTROM, 10, 4) + pad(0, 10, 4) + ' ' + String(symbol).padEnd(3).slice(0, 3) + ' 0  0  0  0  0  0  0  0  0  0  0  0')
  }
  for (const b of bonds) {
    const from = index.get(b.a); const to = index.get(b.b)
    if (!from || !to) continue
    const order = b.order === 2 ? 2 : b.order === 3 ? 3 : 1
    const stereo = (b.stereo === 1 || b.stereo === 6) ? b.stereo : 0
    lines.push(String(from).padStart(3) + String(to).padStart(3) + String(order).padStart(3) + String(stereo).padStart(3) + '  0  0  0')
  }
  const charged = atoms.map((a, i) => ({ at: i + 1, q: a.charge || 0 })).filter((x) => x.q)
  for (let i = 0; i < charged.length; i += 8) {
    const chunk = charged.slice(i, i + 8)
    lines.push('M  CHG' + String(chunk.length).padStart(3) + chunk.map((c) => String(c.at).padStart(4) + String(c.q).padStart(4)).join(''))
  }
  lines.push('M  END')
  return lines.join('\n') + '\n'
}

// 与 web/app/model.js 的 parseMolblock 同一套切法（列宽写死，别用 split 猜）。
export function molblockToDoc(text) {
  const source = String(text || '')
  if (!source.trim()) return { ok: false, error: '空的 molfile' }
  if (source.indexOf('V3000') >= 0) return { ok: false, error: 'V3000 暂不支持' }
  const lines = source.split(/\r?\n/)
  if (lines.length < 4) return { ok: false, error: 'molfile 行数不足' }
  const counts = lines[3] || ''
  const atomCount = Number(counts.slice(0, 3).trim())
  const bondCount = Number(counts.slice(3, 6).trim())
  if (!Number.isFinite(atomCount) || !Number.isFinite(bondCount)) return { ok: false, error: '计数行读不出' }
  const doc = emptyDoc()
  const ids = []
  for (let i = 0; i < atomCount; i += 1) {
    const line = lines[4 + i] || ''
    const x = numOr(line.slice(0, 10).trim()) / ANGSTROM
    const y = numOr(line.slice(10, 20).trim()) / ANGSTROM
    let el = line.slice(31, 34).trim() || 'C'
    if (el === '*' || el === 'R#' || el === 'R') el = 'R'
    const atom = { id: i + 1, el, x, y, charge: 0, radical: 0, isotope: 0, label: '', h: null }
    doc.atoms.push(atom)
    ids.push(atom.id)
  }
  for (let i = 0; i < bondCount; i += 1) {
    const line = lines[4 + atomCount + i] || ''
    const a = Number(line.slice(0, 3).trim())
    const b = Number(line.slice(3, 6).trim())
    const order = Number(line.slice(6, 9).trim()) || 1
    const stereo = Number(line.slice(9, 12).trim()) || 0
    if (!a || !b) continue
    doc.bonds.push({
      id: doc.bonds.length + 1, a: ids[a - 1], b: ids[b - 1],
      order: order >= 4 ? 1 : order, stereo: (stereo === 1 || stereo === 6) ? stereo : 0,
    })
  }
  for (const line of lines) {
    const trimmed = line.trim()
    const kind = trimmed.slice(0, 6)
    if (kind !== 'M  CHG' && kind !== 'M  RAD' && kind !== 'M  ISO') continue
    const tag = trimmed.slice(3, 6).trim()
    const count = Number(trimmed.slice(6, 9).trim()) || 0
    for (let k = 0; k < count; k += 1) {
      const at = Number(trimmed.slice(9 + k * 8, 13 + k * 8).trim())
      const value = Number(trimmed.slice(13 + k * 8, 17 + k * 8).trim())
      const target = doc.atoms[at - 1]
      if (!target) continue
      if (tag === 'CHG') target.charge = value
      else if (tag === 'RAD') target.radical = value
      else target.isotope = value
    }
  }
  return { ok: true, doc }
}

// 把一批连通分量按网格摆好，再接进目标文档。多分子并排就靠这个。
export function arrangeInto(baseDoc, parts, options = {}) {
  const doc = normalizeDoc(baseDoc) || emptyDoc()
  const list = (parts || []).filter((p) => p && p.atoms && p.atoms.length)
  if (!list.length) return doc
  let nextAtom = 1
  for (const a of doc.atoms) nextAtom = Math.max(nextAtom, a.id + 1)
  let nextBond = 1
  for (const b of doc.bonds) nextBond = Math.max(nextBond, b.id + 1)

  const gapX = Number(options.gapX ?? 4)
  const gapY = Number(options.gapY ?? 5)
  const count = list.length
  const cols = Number(options.cols) > 0 ? Number(options.cols) : Math.min(Math.max(1, Math.ceil(Math.sqrt(count))), 4)
  const rows = Math.ceil(count / cols)
  const widest = Math.max(...list.map((p) => (p.bbox ? p.bbox.w : 0)), 1)
  const tallest = Math.max(...list.map((p) => (p.bbox ? p.bbox.h : 0)), 1)

  // 已有内容时，新分子整体排到右边（不覆盖用户画的反应物）。
  const existing = fragments(doc)
  let originX = 0
  if (existing.length) {
    originX = Math.max(...existing.map((f) => f.bbox.x2)) + gapX * 2
  }

  list.forEach((part, i) => {
    const col = i % cols
    const row = Math.floor(i / cols)
    const box = part.bbox || { x1: 0, y1: 0, w: 0, h: 0 }
    const dx = originX + col * (widest + gapX) - box.x1
    const dy = row * (tallest + gapY) - box.y1
    const map = new Map()
    for (const a of part.atoms) {
      const id = nextAtom++
      map.set(a.id, id)
      doc.atoms.push({ ...a, id, x: a.x + dx, y: a.y + dy })
    }
    for (const b of part.bonds) {
      const from = map.get(b.a); const to = map.get(b.b)
      if (!from || !to) continue
      doc.bonds.push({ ...b, id: nextBond++, a: from, b: to })
    }
  })
  void rows
  return doc
}

// ---------------------------------------------------------------- 落盘
function localAppData() {
  return process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '.', 'AppData', 'Local')
}

export function editorDir() {
  // DSH_CHEM_EDITOR_DIR 只给测试用：指到临时目录，别动用户真正的画布。
  return process.env.DSH_CHEM_EDITOR_DIR || join(localAppData(), 'dsh-chem', 'editor')
}

const CANVAS_FILE = () => join(editorDir(), 'canvas.json')
const HANDOFF_FILE = () => join(editorDir(), 'handoff.json')

function readJson(file, fallback) {
  try { if (existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) } catch (error) { /* 坏文件当空 */ }
  return fallback
}

function writeJson(file, value) {
  mkdirSync(editorDir(), { recursive: true })
  writeFileSync(file, JSON.stringify(value))
}

export function readCanvas() {
  const state = readJson(CANVAS_FILE(), null)
  if (!state || typeof state !== 'object') return { rev: 0, doc: emptyDoc(), updatedAt: null, source: 'init', labels: [] }
  return {
    rev: Number(state.rev) || 0,
    doc: normalizeDoc(state.doc) || emptyDoc(),
    updatedAt: state.updatedAt || null,
    source: state.source || 'unknown',
    labels: Array.isArray(state.labels) ? state.labels : [],
  }
}

export function writeCanvas(doc, options = {}) {
  const current = readCanvas()
  const expected = (options.expectedRev === undefined || options.expectedRev === null) ? null : Number(options.expectedRev)
  if (expected !== null && expected !== current.rev) {
    return { ok: false, conflict: true, rev: current.rev, updatedAt: current.updatedAt }
  }
  archiveCanvas(current)
  const next = {
    rev: current.rev + 1,
    doc: normalizeDoc(doc) || emptyDoc(),
    updatedAt: new Date().toISOString(),
    source: String(options.source || 'agent'),
    labels: Array.isArray(options.labels) ? options.labels : [],
  }
  writeJson(CANVAS_FILE(), next)
  return { ok: true, rev: next.rev, updatedAt: next.updatedAt }
}

export function writeHandoff(doc, meta = {}) {
  const payload = {
    rev: Number(meta.rev) || readCanvas().rev,
    doc: normalizeDoc(doc) || emptyDoc(),
    labels: Array.isArray(meta.labels) ? meta.labels : [],
    note: String(meta.note || ''),
    createdAt: new Date().toISOString(),
    consumedAt: null,
  }
  writeJson(HANDOFF_FILE(), payload)
  return { ok: true, createdAt: payload.createdAt }
}

export function readHandoff(options = {}) {
  const payload = readJson(HANDOFF_FILE(), null)
  if (!payload || !payload.doc) return null
  if (options.consume) {
    payload.consumedAt = new Date().toISOString()
    writeJson(HANDOFF_FILE(), payload)
  }
  return {
    rev: Number(payload.rev) || 0,
    doc: normalizeDoc(payload.doc) || emptyDoc(),
    labels: Array.isArray(payload.labels) ? payload.labels : [],
    note: payload.note || '',
    createdAt: payload.createdAt || null,
    consumed: Boolean(payload.consumedAt),
  }
}

// ---------------------------------------------------------------- 画布历史（B2）
// 每次覆盖前把上一版存成 editor/history/rev-N.json，只留最近 20 版。
// 按 rev 编号存而不是按时间戳：回滚时人能对上「第几版」。
const HISTORY_KEEP = 20
const HISTORY_DIR = () => join(editorDir(), 'history')

function historyEntries() {
  const dir = HISTORY_DIR()
  if (!existsSync(dir)) return []
  let names = []
  try { names = readdirSync(dir) } catch (error) { return [] }
  return names
    .filter((name) => /^rev-\d+\.json$/.test(name))
    .map((name) => ({ name, rev: Number(name.slice(4, -5)), file: join(dir, name) }))
    .sort((a, b) => b.rev - a.rev)
}

function pruneHistory() {
  for (const entry of historyEntries().slice(HISTORY_KEEP)) {
    try { rmSync(entry.file, { force: true }) } catch (error) { /* 删不掉就留到下次 */ }
  }
}

function archiveCanvas(state) {
  const atoms = (state.doc && state.doc.atoms) ? state.doc.atoms.length : 0
  if (!state.rev || !atoms) return
  const dir = HISTORY_DIR()
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'rev-' + state.rev + '.json')
  if (existsSync(file)) return
  writeFileSync(file, JSON.stringify({
    rev: state.rev, doc: state.doc, labels: state.labels || [],
    archivedAt: new Date().toISOString(),
  }))
  pruneHistory()
}

export function listHistory(limit = HISTORY_KEEP) {
  return historyEntries().slice(0, limit).map((entry) => {
    const payload = readJson(entry.file, null) || {}
    const doc = normalizeDoc(payload.doc) || emptyDoc()
    return {
      rev: entry.rev,
      atoms: doc.atoms.length,
      molecules: fragments(doc).length,
      archivedAt: payload.archivedAt || null,
    }
  })
}

export function readHistoryDoc(rev) {
  const want = Number(rev)
  const entry = historyEntries().filter((item) => item.rev === want)[0]
  if (!entry) return null
  const payload = readJson(entry.file, null)
  if (!payload || !payload.doc) return null
  return { rev: entry.rev, doc: normalizeDoc(payload.doc) || emptyDoc(), labels: payload.labels || [] }
}

export function rollbackCanvas(rev) {
  const entry = readHistoryDoc(rev)
  if (!entry) return { ok: false, error: '没有第 ' + rev + ' 版', known: listHistory().map((item) => item.rev) }
  const written = writeCanvas(entry.doc, { source: 'rollback', labels: entry.labels })
  if (!written.ok) return written
  return { ok: true, rev: written.rev, from: entry.rev, atoms: entry.doc.atoms.length }
}
export function summary(doc) {
  const parts = fragments(doc)
  return parts.map((f, i) => ({
    index: i + 1,
    atoms: f.atoms.length,
    bonds: f.bonds.length,
    formula: f.atoms.reduce((acc, a) => { acc[a.el] = (acc[a.el] || 0) + 1; return acc }, {}),
    bbox: { x: Math.round(f.bbox.cx * 100) / 100, y: Math.round(f.bbox.cy * 100) / 100, w: Math.round(f.bbox.w * 100) / 100, h: Math.round(f.bbox.h * 100) / 100 },
  }))
}

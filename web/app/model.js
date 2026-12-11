// 画布文档模型 —— 与 lib/canvas.js 同一份格式（agent 的 chem_workspace 读的就是它）。
//
//   doc = { version, atoms[{id, el, x, y, charge, radical, isotope, label, h}],
//           bonds[{id, a, b, order, stereo}], arrows[], texts[], shapes[] }
//
// 坐标系：1 单位 = 1 个标准键长（对应 0.6667 Å，与 canvas.js 的 ANGSTROM=1.5 一致）。
// 渲染时 1 单位 = 40 px（k=40）。所有几何计算都在这个单位里做。

export const ANGSTROM = 1.5
export const DOC_VERSION = 1
export const BOND_UNIT = 1

export function emptyDoc() {
  return { version: DOC_VERSION, atoms: [], bonds: [], arrows: [], texts: [], shapes: [] }
}

export function cloneDoc(doc) {
  return JSON.parse(JSON.stringify(doc || emptyDoc()))
}

export function normalize(raw) {
  if (!raw || !Array.isArray(raw.atoms) || !Array.isArray(raw.bonds)) return emptyDoc()
  const num = (v, f = 0) => (Number.isFinite(Number(v)) ? Number(v) : f)
  return {
    version: DOC_VERSION,
    atoms: raw.atoms.map((a) => ({
      id: num(a.id), el: String(a.el || 'C'), x: num(a.x), y: num(a.y),
      charge: num(a.charge), radical: num(a.radical), isotope: num(a.isotope),
      label: a.label ? String(a.label) : '',
      h: (a.h === null || a.h === undefined) ? null : num(a.h),
    })),
    bonds: raw.bonds.map((b) => ({
      id: num(b.id), a: num(b.a), b: num(b.b),
      order: num(b.order, 1) || 1, stereo: num(b.stereo) || 0,
    })),
    arrows: Array.isArray(raw.arrows) ? raw.arrows : [],
    texts: Array.isArray(raw.texts) ? raw.texts : [],
    shapes: Array.isArray(raw.shapes) ? raw.shapes : [],
  }
}

export function atomCount(doc) { return doc && doc.atoms ? doc.atoms.length : 0 }
export function isEmpty(doc) { return !doc || !doc.atoms || doc.atoms.length === 0 }

export function atomMap(doc) {
  const map = new Map()
  for (const a of doc.atoms) map.set(a.id, a)
  return map
}

export function nextId(list) {
  let max = 0
  for (const item of list) if (item.id > max) max = item.id
  return max + 1
}

// ---------------------------------------------------------------- 连通分量
// 与 canvas.js fragments() 完全一致（顺序都一致：先按 x1 再按 y1），
// 否则面板数出"第 2 个分子"和 agent 数出的不是同一坨。
export function fragments(doc) {
  const src = normalize(doc)
  if (!src.atoms.length) return []
  const parent = new Map(src.atoms.map((a) => [a.id, a.id]))
  const find = (x) => {
    let cur = x
    while (parent.get(cur) !== cur) { parent.set(cur, parent.get(parent.get(cur))); cur = parent.get(cur) }
    return cur
  }
  const union = (x, y) => { const rx = find(x); const ry = find(y); if (rx !== ry) parent.set(rx, ry) }
  const ids = new Set(src.atoms.map((a) => a.id))
  for (const b of src.bonds) if (ids.has(b.a) && ids.has(b.b)) union(b.a, b.b)
  const groups = new Map()
  for (const a of src.atoms) {
    const root = find(a.id)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root).push(a.id)
  }
  const out = []
  for (const group of groups.values()) {
    const set = new Set(group)
    const atoms = src.atoms.filter((a) => set.has(a.id))
    const bonds = src.bonds.filter((b) => set.has(b.a) && set.has(b.b))
    let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity
    for (const a of atoms) {
      x1 = Math.min(x1, a.x); y1 = Math.min(y1, a.y)
      x2 = Math.max(x2, a.x); y2 = Math.max(y2, a.y)
    }
    out.push({ atoms, bonds, bbox: { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 } })
  }
  return out.sort((a, b) => (a.bbox.x1 - b.bbox.x1) || (a.bbox.y1 - b.bbox.y1))
}

export function fragOfAtom(doc, id) {
  const parts = fragments(doc)
  for (const part of parts) if (part.atoms.some((a) => a.id === id)) return part
  return null
}

export function docBBox(doc) {
  const atomList = (doc && doc.atoms) || []
  if (!atomList.length) return null
  let x1 = Infinity; let y1 = Infinity; let x2 = -Infinity; let y2 = -Infinity
  for (const a of atomList) {
    x1 = Math.min(x1, a.x); y1 = Math.min(y1, a.y)
    x2 = Math.max(x2, a.x); y2 = Math.max(y2, a.y)
  }
  return { x1, y1, x2, y2, w: x2 - x1, h: y2 - y1, cx: (x1 + x2) / 2, cy: (y1 + y2) / 2 }
}

export function bondsOf(doc, atomId) {
  return doc.bonds.filter((b) => b.a === atomId || b.b === atomId)
}

export function bondOrderSum(doc, atomId) {
  let sum = 0
  for (const b of doc.bonds) {
    if (b.a !== atomId && b.b !== atomId) continue
    sum += b.order === 3 ? 3 : b.order === 2 ? 2 : 1
  }
  return sum
}

// ---------------------------------------------------------------- 价与氢
const VALENCE_ELECTRONS = { H: 1, B: 3, C: 4, N: 5, O: 6, F: 7, Si: 4, P: 5, S: 6, Cl: 7, Br: 7, I: 7, Se: 6, As: 5 }

// 目标成键数（价）：八隅体规则 + 常见离子修正。只用于显示与本地体检，
// 权威判定永远来自引擎（/edit analyze）。
export function targetValence(el, charge = 0) {
  const v = VALENCE_ELECTRONS[el]
  if (v === undefined) return 0 // R / 拟素：不猜
  if (v === 1) return Math.max(0, 1 - Math.abs(charge))
  if (v <= 3) return Math.max(0, 3 - Math.abs(charge) + (charge < 0 ? 1 : 0))
  if (v === 4) return charge === 0 ? 4 : 3
  return Math.max(0, 8 - (v - charge))
}

export function implicitH(doc, atom) {
  if (atom.el === 'R' || atom.el === '*') return 0
  if (atom.h !== null && atom.h !== undefined) return atom.h
  if (atom.el === 'H') return 0
  const used = bondOrderSum(doc, atom.id)
  const target = targetValence(atom.el, atom.charge || 0)
  return Math.max(0, target - used)
}

const SUB = ['₀', '₁', '₂', '₃', '₄', '₅', '₆', '₇', '₈', '₉']

// 原子标签：返回 null 表示"不画字"（骨架碳）。
export function atomGlyph(doc, atom) {
  const h = implicitH(doc, atom)
  let body = atom.label ? atom.label : atom.el
  const bare = !atom.label && atom.el === 'C' && !atom.charge && !atom.isotope && !atom.radical
  if (bare && doc.bonds.some((b) => b.a === atom.id || b.b === atom.id)) return null
  if (bare && h === 0) return null
  if (bare && h > 0) body = 'CH' + (h > 1 ? SUB[h] || String(h) : '')
  else if (!atom.label && h > 0) body += 'H' + (h > 1 ? SUB[h] || String(h) : '')
  return {
    text: body,
    h,
    charge: atom.charge || 0,
    isotope: atom.isotope || 0,
    color: atom.el,
  }
}

// ---------------------------------------------------------------- Hill 分子式
export function formulaOf(doc) {
  const counts = new Map()
  for (const a of doc.atoms) {
    const el = a.el === 'R' || a.el === '*' ? 'R' : a.el
    counts.set(el, (counts.get(el) || 0) + 1)
    const h = implicitH(doc, a)
    if (h > 0) counts.set('H', (counts.get('H') || 0) + h)
  }
  if (!counts.size) return ''
  const order = []
  if (counts.has('C')) order.push('C')
  if (counts.has('H')) order.push('H')
  const rest = Array.from(counts.keys()).filter((k) => k !== 'C' && k !== 'H').sort()
  order.push(...rest)
  return order.map((el) => el + (counts.get(el) > 1 ? counts.get(el) : '')).join('')
}

export function massOf(doc) {
  const MASS = { H: 1.008, C: 12.011, N: 14.007, O: 15.999, F: 18.998, P: 30.974, S: 32.06,
    Cl: 35.45, Br: 79.904, I: 126.9, B: 10.81, Si: 28.085, Se: 78.971, As: 74.922, R: 0 }
  let total = 0
  for (const a of doc.atoms) {
    total += MASS[a.el] || 0
    total += (MASS.H) * implicitH(doc, a)
  }
  return total
}

// ---------------------------------------------------------------- 本地体检
// 只报"肉眼能判断"的矛盾，给画布上的红圈与即时提示用；完整结论走引擎。
export function localIssues(doc) {
  const issues = []
  for (const a of doc.atoms) {
    if (a.el === 'R' || a.el === '*') continue
    const used = bondOrderSum(doc, a.id)
    const target = targetValence(a.el, a.charge || 0)
    if (target && used > target) {
      issues.push({ atoms: [a.id], code: 'over-valence', severity: 'error',
        message: atomGlyph(doc, a) ? atomGlyph(doc, a).text : a.el,
        detail: (used) + ' 根键超过 ' + a.el + ' 的价 ' + target })
    }
  }
  for (const b of doc.bonds) {
    if (b.a === b.b) issues.push({ atoms: [b.a], code: 'self-bond', severity: 'error', message: '自连键', detail: '原子的两端是同一个原子' })
  }
  return issues
}

// 能不能在这个原子上再加一根键。已满价时必须拒绝——否则画出来的是一个
// RDKit 消毒失败的 5 价碳，面板只会显示"有问题"，而用户不知道自己错在哪一步。
export function canBond(doc, atomId, order = 1) {
  const atom = doc.atoms.find((a) => a.id === atomId)
  if (!atom) return { ok: false, reason: '找不到这个原子' }
  if (atom.el === 'R' || atom.el === '*') return { ok: true }
  const used = bondOrderSum(doc, atomId)
  const target = targetValence(atom.el, atom.charge || 0)
  if (!target) return { ok: true }
  if (used + order > target) {
    const glyph = atomGlyph(doc, atom)
    return {
      ok: false, used, target, order,
      reason: (glyph ? glyph.text : atom.el) + ' 已经有 ' + used + ' 根键（价 ' + target + '），不能再加',
    }
  }
  return { ok: true, used, target }
}

// ---------------------------------------------------------------- 编辑操作
export function addAtom(doc, atom) {
  const id = atom.id || nextId(doc.atoms)
  const created = { id, el: 'C', x: 0, y: 0, charge: 0, radical: 0, isotope: 0, label: '', h: null, ...atom }
  doc.atoms.push(created)
  return created
}

export function addBond(doc, a, b, order = 1, stereo = 0) {
  if (a === b) return null
  const dup = doc.bonds.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))
  if (dup) { dup.order = order; dup.stereo = stereo; return dup }
  const bond = { id: nextId(doc.bonds), a, b, order, stereo }
  doc.bonds.push(bond)
  return bond
}

export function removeAtoms(doc, ids) {
  const set = new Set(ids)
  doc.atoms = doc.atoms.filter((a) => !set.has(a.id))
  doc.bonds = doc.bonds.filter((b) => !set.has(b.a) && !set.has(b.b))
}

export function removeBonds(doc, ids) {
  const set = new Set(ids)
  doc.bonds = doc.bonds.filter((b) => !set.has(b.id))
}

// 删键后顺手清掉因此变成孤儿的碳。
//
// 为什么只清碳、且只在一根 C–C 键被删时清：删掉 C–C 键后剩下的两个裸碳没有任何化学
// 意义，用户还得再点两次把它们删掉（2026-12-11 反馈）。杂原子不在此列 —— 孤立的
// O / Cl 可能是用户故意留下的片段（盐、配体），替他删就是越权。带电荷或显式氢数的
// 碳也不动：那两种都是用户明确设过的信息，删掉会丢数据。
//
// 返回被清掉的原子 id，调用方据此收拾选中集。
export function removeBondAndOrphanCarbons(doc, ids) {
  const set = new Set(ids)
  const doomed = doc.bonds.filter((b) => set.has(b.id))
  const map = atomMap(doc)
  const ends = []
  for (const bond of doomed) {
    const a = map.get(bond.a); const b = map.get(bond.b)
    if (!a || !b) continue
    if (a.el !== 'C' || b.el !== 'C') continue
    ends.push(a, b)
  }
  doc.bonds = doc.bonds.filter((b) => !set.has(b.id))
  const drop = []
  for (const atom of ends) {
    if ((atom.charge || 0) !== 0) continue
    if (atom.h !== null && atom.h !== undefined) continue
    const degree = doc.bonds.reduce((n, b) => n + (b.a === atom.id || b.b === atom.id ? 1 : 0), 0)
    if (degree === 0 && !drop.includes(atom.id)) drop.push(atom.id)
  }
  if (drop.length) removeAtoms(doc, drop)
  return drop
}

export function moveAtoms(doc, ids, dx, dy) {
  const set = new Set(ids)
  for (const a of doc.atoms) if (set.has(a.id)) { a.x += dx; a.y += dy }
}

export function translateDoc(doc, dx, dy) {
  for (const a of doc.atoms) { a.x += dx; a.y += dy }
  for (const t of doc.texts || []) { t.x += dx; t.y += dy }
}

// 把整份文档的键长归一化到 1 单位（导入的 molfile 可能不是 1.5 Å 标准键长）。
export function scaleToUnitBond(doc) {
  const lengths = []
  const map = atomMap(doc)
  for (const b of doc.bonds) {
    const a1 = map.get(b.a); const a2 = map.get(b.b)
    if (!a1 || !a2) continue
    const d = Math.hypot(a2.x - a1.x, a2.y - a1.y)
    if (d > 1e-6) lengths.push(d)
  }
  if (!lengths.length) return 1
  lengths.sort((x, y) => x - y)
  const median = lengths[Math.floor(lengths.length / 2)]
  if (!(median > 0) || Math.abs(median - 1) < 0.05) return 1
  const k = 1 / median
  for (const a of doc.atoms) { a.x *= k; a.y *= k }
  for (const t of doc.texts || []) { t.x *= k; t.y *= k }
  return k
}

// ---------------------------------------------------------------- 几何
export const SNAP = Math.PI / 6 // 30°

// 画键时的方向吸附：只把**角度**对齐到 30° 的整数倍，长度跟指针走。
// 旧版把长度钉死成 1 个标准键长，于是画什么都一样长，想拉一根长键做不到 ——
// 化学图里键长是有信息量的（比如强调某个片段、给取代基让位）。
// fixedLength=true 时退回"标准键长"，接给 Shift。
export function snapDir(from, to, step = SNAP, fixedLength = false) {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const d = Math.hypot(dx, dy)
  if (d < 1e-6) return { x: from.x + BOND_UNIT, y: from.y }
  let angle = Math.atan2(dy, dx)
  angle = Math.round(angle / step) * step
  const len = fixedLength ? BOND_UNIT : d
  return { x: from.x + Math.cos(angle) * len, y: from.y + Math.sin(angle) * len }
}

export function findAtomNear(doc, point, radius) {
  let best = null
  let bestDist = radius
  for (const a of doc.atoms) {
    const d = Math.hypot(a.x - point.x, a.y - point.y)
    if (d <= bestDist) { bestDist = d; best = a }
  }
  return best
}

// 给新原子找落点：优先吸附到已有原子的 30° 方向；没有参考就从正右方开始。
export function placementAngle(doc, atomId) {
  const bonds = bondsOf(doc, atomId)
  const anchor = doc.atoms.find((a) => a.id === atomId)
  if (!anchor) return 0
  if (!bonds.length) return 0
  const used = bonds.map((b) => {
    const other = doc.atoms.find((a) => a.id === (b.a === atomId ? b.b : b.a))
    if (!other) return 0
    return Math.atan2(other.y - anchor.y, other.x - anchor.x)
  }).sort((x, y) => x - y)
  // 找最大的角度空隙，把新键放在它的中线上
  let bestGap = -1
  let bestAngle = 0
  for (let i = 0; i < used.length; i += 1) {
    const a1 = used[i]
    const a2 = i + 1 < used.length ? used[i + 1] : used[0] + Math.PI * 2
    const gap = a2 - a1
    if (gap > bestGap) { bestGap = gap; bestAngle = a1 + gap / 2 }
  }
  if (used.length === 1) return used[0] + Math.PI
  return bestAngle
}

// 环插到画布上：attachId 给定时把顶点 0 接在该原子外侧的最大空隙里。
export function addRing(doc, tpl, center, attachId = null) {
  const geo = tpl.points ? tpl : { ...tpl, points: ringPoints(tpl) }
  const pts = geo.points.map((p) => ({ ...p }))
  let ox = center.x
  let oy = center.y
  let theta = 0
  if (attachId) {
    const anchor = doc.atoms.find((a) => a.id === attachId)
    if (anchor) {
      theta = placementAngle(doc, attachId) - Math.atan2(pts[0].dy, pts[0].dx)
      const r0x = pts[0].dx * Math.cos(theta) - pts[0].dy * Math.sin(theta)
      const r0y = pts[0].dx * Math.sin(theta) + pts[0].dy * Math.cos(theta)
      ox = anchor.x - r0x
      oy = anchor.y - r0y
    }
  } else {
    // 空白处插入：顶点 0 落在点击点上，环朝右侧展开
    ox = center.x
    oy = center.y
  }
  const created = []
  const ids = []
  for (const a of geo.atoms) {
    const rx = a.dx * Math.cos(theta) - a.dy * Math.sin(theta)
    const ry = a.dx * Math.sin(theta) + a.dy * Math.cos(theta)
    const atom = addAtom(doc, { el: a.el, x: ox + rx, y: oy + ry })
    created.push(atom)
    ids.push(atom.id)
  }
  const anchorAtom = attachId ? doc.atoms.find((a) => a.id === attachId) : null
  if (anchorAtom) addBond(doc, anchorAtom.id, ids[0], 1, 0)
  for (const b of geo.bonds) addBond(doc, ids[b.i], ids[b.j], b.order, 0)
  return { atoms: created, ids }
}

export function ringPoints(tpl) {
  const n = tpl.n
  return Array.from({ length: n }, (_, i) => {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n
    return { dx: Math.cos(a), dy: Math.sin(a) }
  })
}

// ---------------------------------------------------------------- molfile
const pad = (value, width, decimals) => {
  const text = Number(value).toFixed(decimals)
  return text.length >= width ? text : ' '.repeat(width - text.length) + text
}

export function molblockOf(doc, name = 'structure') {
  const src = normalize(doc)
  const index = new Map(src.atoms.map((a, i) => [a.id, i + 1]))
  const lines = []
  lines.push(String(name).slice(0, 80) || 'structure')
  lines.push('  dsh-chem 2D')
  lines.push('')
  lines.push(String(src.atoms.length).padStart(3)
    + String(src.bonds.length).padStart(3) + '  0  0  0  0  0  0  0  0999 V2000')
  for (const a of src.atoms) {
    const symbol = (a.label && a.label.length <= 3) ? a.label : (a.el || 'C')
    lines.push(pad(a.x * ANGSTROM, 10, 4) + pad(a.y * ANGSTROM, 10, 4) + pad(0, 10, 4)
      + ' ' + String(symbol).padEnd(3).slice(0, 3) + ' 0  0  0  0  0  0  0  0  0  0  0  0')
  }
  for (const b of src.bonds) {
    const from = index.get(b.a); const to = index.get(b.b)
    if (!from || !to) continue
    const order = b.order === 2 ? 2 : b.order === 3 ? 3 : 1
    const stereo = (b.stereo === 1 || b.stereo === 6) ? b.stereo : 0
    lines.push(String(from).padStart(3) + String(to).padStart(3)
      + String(order).padStart(3) + String(stereo).padStart(3) + '  0  0  0')
  }
  const charged = src.atoms.map((a, i) => ({ at: i + 1, q: a.charge || 0, i: a.isotope || 0 }))
    .filter((x) => x.q)
  for (let i = 0; i < charged.length; i += 8) {
    const chunk = charged.slice(i, i + 8)
    lines.push('M  CHG' + String(chunk.length).padStart(3)
      + chunk.map((c) => String(c.at).padStart(4) + String(c.q).padStart(4)).join(''))
  }
  const isotopes = src.atoms.map((a, i) => ({ at: i + 1, m: a.isotope || 0 })).filter((x) => x.m)
  for (let i = 0; i < isotopes.length; i += 8) {
    const chunk = isotopes.slice(i, i + 8)
    lines.push('M  ISO' + String(chunk.length).padStart(3)
      + chunk.map((c) => String(c.at).padStart(4) + String(c.m).padStart(4)).join(''))
  }
  lines.push('M  END')
  return lines.join('\n') + '\n'
}

export function parseMolblock(text) {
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
  for (let i = 0; i < atomCount; i += 1) {
    const line = lines[4 + i] || ''
    const x = Number(line.slice(0, 10).trim()) / ANGSTROM
    const y = Number(line.slice(10, 20).trim()) / ANGSTROM
    let el = line.slice(31, 34).trim() || 'C'
    if (el === '*' || el === 'R#' || el === 'R') el = 'R'
    doc.atoms.push({
      id: i + 1, el, x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0,
      charge: 0, radical: 0, isotope: 0, label: '', h: null,
    })
  }
  for (let i = 0; i < bondCount; i += 1) {
    const line = lines[4 + atomCount + i] || ''
    const a = Number(line.slice(0, 3).trim())
    const b = Number(line.slice(3, 6).trim())
    const order = Number(line.slice(6, 9).trim()) || 1
    const stereo = Number(line.slice(9, 12).trim()) || 0
    if (!a || !b || !doc.atoms[a - 1] || !doc.atoms[b - 1]) continue
    doc.bonds.push({
      id: doc.bonds.length + 1, a: doc.atoms[a - 1].id, b: doc.atoms[b - 1].id,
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
  // 显式氢：并入标签之后就不该再画一排 H 原子。这里只标出来，渲染时跳过。
  return { ok: true, doc }
}

// 只更新坐标（布局回包时用）：原子顺序与数量必须一致，否则返回 false。
export function applyCoords(doc, molblock) {
  const lines = String(molblock || '').split(/\r?\n/)
  if (lines.length < 4) return false
  const counts = lines[3] || ''
  const atomCount = Number(counts.slice(0, 3).trim())
  if (atomCount !== doc.atoms.length) return false
  for (let i = 0; i < atomCount; i += 1) {
    const line = lines[4 + i] || ''
    const x = Number(line.slice(0, 10).trim()) / ANGSTROM
    const y = Number(line.slice(10, 20).trim()) / ANGSTROM
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false
    doc.atoms[i].x = x
    doc.atoms[i].y = y
  }
  return true
}

// ---------------------------------------------------------------- 排版
// 把一批片段按网格接到文档右侧（与 canvas.js arrangeInto 同一套间距）。
export function arrange(doc, parts, cols = 0) {
  const list = (parts || []).filter((p) => p && p.atoms && p.atoms.length)
  if (!list.length) return doc
  let nextAtom = nextId(doc.atoms)
  let nextBond = nextId(doc.bonds)
  const gapX = 4
  const gapY = 5
  const count = list.length
  const columns = cols > 0 ? cols : Math.min(Math.max(1, Math.ceil(Math.sqrt(count))), 4)
  const widest = Math.max(...list.map((p) => (p.bbox ? p.bbox.w : 0)), 1)
  const tallest = Math.max(...list.map((p) => (p.bbox ? p.bbox.h : 0)), 1)
  const existing = fragments(doc)
  let originX = 0
  if (existing.length) originX = Math.max(...existing.map((f) => f.bbox.x2)) + gapX * 2
  list.forEach((part, i) => {
    const col = i % columns
    const row = Math.floor(i / columns)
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
  return doc
}

export function docSignature(doc) {
  const parts = fragments(doc)
  return parts.map((p) => p.atoms.length + ':' + p.atoms.map((a) => a.el).sort().join('')).join('|')
}

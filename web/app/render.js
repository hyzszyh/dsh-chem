// SVG 渲染器。屏幕与出图共用同一套画法，区别只有配色和是否画网格。
//
// 约定：任何坐标变换都只在这个文件里算（旧前端把同一条公式散在 5 处，缩放
// 与命中测试各写一份，于是永远对不齐）。外部只给 view={x,y,k}，其中 k 是
// 「1 个键长 = 多少 px」。

import { fragments, docBBox, atomGlyph } from './model.js'
import { elColor } from './data.js'

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

const FONT = '"Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif'

// ---------------------------------------------------------------- 视图变换
export const toScreen = (view, x, y) => ({ x: x * view.k + view.x, y: y * view.k + view.y })
export const toWorld = (view, sx, sy) => ({ x: (sx - view.x) / view.k, y: (sy - view.y) / view.k })

export function fitView(doc, width, height, pad = 26) {
  const box = docBBox(doc)
  if (!box) return { x: width / 2, y: height / 2, k: 40 }
  // 多留半个键长的边：标签（OH、NH₂、电荷）比原子中心宽，只按原子算会把字顶出画布。
  const w = Math.max(box.w + 1.2, 1.2)
  const h = Math.max(box.h + 1.2, 1.2)
  const k = Math.min((width - pad * 2) / w, (height - pad * 2) / h, 96)
  const kk = Math.max(13, k)
  return { x: width / 2 - box.cx * kk, y: height / 2 - box.cy * kk, k: kk }
}

// ---------------------------------------------------------------- 命中测试
function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1
  const dy = y2 - y1
  const len2 = dx * dx + dy * dy
  if (len2 < 1e-9) return Math.hypot(px - x1, py - y1)
  let t = ((px - x1) * dx + (py - y1) * dy) / len2
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy))
}

export function hitTest(doc, view, sx, sy, options = {}) {
  const atomR = options.atomR || Math.max(9, Math.min(14, view.k * 0.28))
  const bondR = options.bondR || Math.max(6, Math.min(10, view.k * 0.2))
  const map = new Map(doc.atoms.map((a) => [a.id, a]))
  for (let i = doc.atoms.length - 1; i >= 0; i -= 1) {
    const a = doc.atoms[i]
    const p = toScreen(view, a.x, a.y)
    if (Math.hypot(sx - p.x, sy - p.y) <= atomR + 2) return { kind: 'atom', id: a.id, atom: a }
  }
  let best = null
  let bestDist = bondR
  for (const b of doc.bonds) {
    const a1 = map.get(b.a); const a2 = map.get(b.b)
    if (!a1 || !a2) continue
    const p1 = toScreen(view, a1.x, a1.y)
    const p2 = toScreen(view, a2.x, a2.y)
    const d = distToSegment(sx, sy, p1.x, p1.y, p2.x, p2.y)
    if (d <= bestDist) { bestDist = d; best = { kind: 'bond', id: b.id, bond: b } }
  }
  if (best) return best
  for (const t of doc.texts || []) {
    const p = toScreen(view, t.x, t.y)
    if (Math.abs(sx - p.x) < 40 && Math.abs(sy - p.y) < 12) return { kind: 'text', id: t.id, text: t }
  }
  return null
}

export function fragAt(doc, id) {
  const parts = fragments(doc)
  for (const part of parts) if (part.atoms.some((a) => a.id === id)) return part
  return null
}

// ---------------------------------------------------------------- 配色
export function buildPaint(theme = 'dark') {
  const css = getComputedStyle(document.documentElement)
  const read = (name, fallback) => {
    const value = css.getPropertyValue(name).trim()
    return value || fallback
  }
  return {
    dark: theme !== 'light',
    bg: read('--dsw-alias-bg-base', theme === 'light' ? '#ffffff' : '#151517'),
    text: read('--dsw-alias-label-primary', theme === 'light' ? '#0f1115' : '#f9fafb'),
    text2: read('--dsw-alias-label-tertiary', theme === 'light' ? '#81858c' : '#adb2b8'),
    accent: read('--dsw-alias-state-business-primary', theme === 'light' ? '#4176e6' : '#7aaaff'),
    bad: read('--dsw-alias-state-error-primary', theme === 'light' ? '#ec1313' : '#f25a5a'),
    ok: read('--dsw-alias-state-success-primary', '#22c55e'),
    font: FONT,
  }
}

const PAPER = { dark: false, bg: '#ffffff', text: '#111111', text2: '#333333', accent: '#111111', bad: '#cc0000', ok: '#0a7f3f', font: FONT }

// ---------------------------------------------------------------- 分子画法
function bondGeometry(p1, p2, k) {
  const dx = p2.x - p1.x
  const dy = p2.y - p1.y
  const len = Math.hypot(dx, dy) || 1
  return { ux: dx / len, uy: dy / len, len, nx: -dy / len, ny: dx / len }
}

function bondSVG(b1, b2, bond, centroid, paint, k, opts) {
  const p1 = toScreen(opts.view, b1.x, b1.y)
  const p2 = toScreen(opts.view, b2.x, b2.y)
  const { ux, uy, nx, ny, len } = bondGeometry(p1, p2, k)
  const width = Math.max(1.4, Math.min(2.6, k * 0.045))
  const stroke = paint.text
  const order = bond.order || 1
  const stereo = bond.stereo || 0
  const out = []

  if (stereo === 1 || stereo === 6) {
    // 楔形/虚线：窄端在 a，宽端在 b
    const wide = Math.max(3, Math.min(9, k * 0.16))
    if (stereo === 1) {
      out.push('<polygon points="' + (p1.x + nx * 0.7) + ',' + (p1.y + ny * 0.7) + ' '
        + (p1.x - nx * 0.7) + ',' + (p1.y - ny * 0.7) + ' '
        + (p2.x - nx * wide / 2) + ',' + (p2.y - ny * wide / 2) + ' '
        + (p2.x + nx * wide / 2) + ',' + (p2.y + ny * wide / 2)
        + '" fill="' + stroke + '" stroke="none"/>')
    } else {
      const count = 6
      for (let i = 1; i <= count; i += 1) {
        const t = i / (count + 1)
        const cx = p1.x + ux * len * t
        const cy = p1.y + uy * len * t
        const half = (wide / 2) * t
        out.push('<line x1="' + (cx - nx * half) + '" y1="' + (cy - ny * half)
          + '" x2="' + (cx + nx * half) + '" y2="' + (cy + ny * half)
          + '" stroke="' + stroke + '" stroke-width="' + (width * 0.8) + '" stroke-linecap="round"/>')
      }
    }
    return out
  }

  const line = (x1, y1, x2, y2, w) => '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2
    + '" y2="' + y2 + '" stroke="' + stroke + '" stroke-width="' + w + '" stroke-linecap="round"/>'

  if (order === 1) {
    out.push(line(p1.x, p1.y, p2.x, p2.y, width))
    return out
  }

  if (order === 2) {
    const off = Math.max(2.4, Math.min(5, k * 0.078))
    // 第二条线画在"朝向片段中心"的一侧：环里的双键自动落在内侧。
    const cx = centroid ? centroid.x : (p1.x + p2.x) / 2
    const cy = centroid ? centroid.y : (p1.y + p2.y) / 2
    const midx = (p1.x + p2.x) / 2
    const midy = (p1.y + p2.y) / 2
    const sign = ((cx - midx) * nx + (cy - midy) * ny) >= 0 ? 1 : -1
    out.push(line(p1.x, p1.y, p2.x, p2.y, width))
    const trim = 0.13
    const ax = p1.x + ux * len * trim + nx * off * sign
    const ay = p1.y + uy * len * trim + ny * off * sign
    const bx = p2.x - ux * len * trim + nx * off * sign
    const by = p2.y - uy * len * trim + ny * off * sign
    out.push(line(ax, ay, bx, by, width))
    return out
  }

  // 三键
  const off = Math.max(3, Math.min(6, k * 0.095))
  out.push(line(p1.x, p1.y, p2.x, p2.y, width))
  for (const sign of [1, -1]) {
    out.push(line(p1.x + nx * off * sign, p1.y + ny * off * sign,
      p2.x + nx * off * sign, p2.y + ny * off * sign, width))
  }
  return out
}

function atomLabelSVG(atom, glyph, paint, k, opts) {
  const p = toScreen(opts.view, atom.x, atom.y)
  // 字号跟着键长走：键长 40 px 时约 14.4 px，缩到 13 px 时约 4.7 px（读不清是正常的，
  // 但绝不能像上一版那样把字钉死在 10.5 px —— 那样一缩小，字比键还大）。
  const size = Math.max(6.5, Math.min(26, k * 0.36))
  const color = opts.mono ? paint.text : elColor(glyph.color || atom.el, paint.dark)
  const text = glyph.text
  const width = text.length * size * 0.6
  const height = size * 1.06
  const chargeText = glyph.charge
    ? ((glyph.charge > 0 ? '+' : '−') + (Math.abs(glyph.charge) > 1 ? String(Math.abs(glyph.charge)) : ''))
    : ''
  const boxW = width + (chargeText ? size * 0.55 : 0)
  const out = []
  // 底色方块遮住穿过标签的键（ChemDraw 也是这么干的）。用描边做 halo 会把
  // 字母的孔糊死：小字号下 O 会变成红圈。
  out.push('<rect x="' + (p.x - boxW / 2 - size * 0.06) + '" y="' + (p.y - height / 2)
    + '" width="' + (boxW + size * 0.12) + '" height="' + height
    + '" rx="' + (size * 0.16) + '" fill="' + paint.bg + '"/>')
  out.push('<text x="' + (p.x - (chargeText ? size * 0.2 : 0)) + '" y="' + p.y
    + '" text-anchor="middle" dominant-baseline="central"'
    + ' font-family=\'' + paint.font + '\' font-size="' + size + '" font-weight="500"'
    + ' fill="' + color + '">' + esc(text) + '</text>')
  if (chargeText) {
    out.push('<text x="' + (p.x + width / 2 + 0.5) + '" y="' + (p.y - size * 0.34)
      + '" text-anchor="start" dominant-baseline="central"'
      + ' font-family=\'' + paint.font + '\' font-size="' + (size * 0.66) + '" font-weight="500"'
      + ' fill="' + color + '">' + esc(chargeText) + '</text>')
  }
  return out
}

function selectionRing(p, color, k, extra = '') {
  const r = Math.max(9, Math.min(16, k * 0.3))
  return '<circle cx="' + p.x + '" cy="' + p.y + '" r="' + r + '" fill="' + color
    + '" fill-opacity="0.10" stroke="' + color + '" stroke-width="1.6" ' + extra + '/>'
}

// ---------------------------------------------------------------- 主渲染
export function render(svg, scene) {
  const doc = scene.doc
  const view = scene.view
  const paint = scene.paint || PAPER
  const width = svg.clientWidth || 320
  const height = svg.clientHeight || 320
  const k = view.k
  const parts = []

  // 底纹：跟着平移缩放走，给"画布在动"的锚点
  if (scene.showGrid !== false) {
    const cell = Math.max(22, k * 2)
    const ox = ((view.x % cell) + cell) % cell
    const oy = ((view.y % cell) + cell) % cell
    parts.push('<defs><pattern id="chem-grid" width="' + cell + '" height="' + cell
      + '" patternUnits="userSpaceOnUse" x="' + ox + '" y="' + oy + '">'
      + '<circle cx="1" cy="1" r="1" fill="' + paint.text2 + '" fill-opacity="0.22"/>'
      + '</pattern></defs>')
    parts.push('<rect x="0" y="0" width="' + width + '" height="' + height + '" fill="url(#chem-grid)"/>')
  }

  const map = new Map(doc.atoms.map((a) => [a.id, a]))
  const selAtoms = scene.selAtoms || new Set()
  const selBonds = scene.selBonds || new Set()
  const issueAtoms = scene.issueAtoms || new Set()
  const hover = scene.hover
  const multi = scene.multiFrag

  const pieces = fragments(doc)
  pieces.forEach((frag, index) => {
    const cx = (frag.bbox.x1 + frag.bbox.x2) / 2
    const cy = (frag.bbox.y1 + frag.bbox.y2) / 2
    const centroid = toScreen(view, cx, cy)
    // 多分子时给每坨一个极淡的编号，方便对上"第 2 个结构"
    if (multi) {
      const p = toScreen(view, frag.bbox.x1, frag.bbox.y1)
      parts.push('<text x="' + (p.x - 6) + '" y="' + (p.y - 10) + '" text-anchor="end"'
        + ' font-family=\'' + paint.font + '\' font-size="10" fill="' + paint.text2
        + '" fill-opacity="0.75">' + (index + 1) + '</text>')
    }
    for (const bond of frag.bonds) {
      const a1 = map.get(bond.a); const a2 = map.get(bond.b)
      if (!a1 || !a2) continue
      const isSel = selBonds.has(bond.id)
      const isHover = hover && hover.kind === 'bond' && hover.id === bond.id
      if (isSel || isHover) {
        const p1 = toScreen(view, a1.x, a1.y)
        const p2 = toScreen(view, a2.x, a2.y)
        const w = isSel ? 2.6 : 2
        parts.push('<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y
          + '" stroke="' + paint.accent + '" stroke-width="' + w + '" stroke-linecap="round"'
          + ' stroke-opacity="' + (isSel ? 0.95 : 0.45) + '"/>')
      }
      parts.push(...bondSVG(a1, a2, bond, centroid, paint, k, scene))
    }
    for (const atom of frag.atoms) {
      const glyph = atomGlyph(doc, atom)
      const p = toScreen(view, atom.x, atom.y)
      if (glyph) parts.push(...atomLabelSVG(atom, glyph, paint, k, scene))
      else if (atom.label) parts.push(...atomLabelSVG(atom, { text: atom.label, color: atom.el }, paint, k, scene))
      if (issueAtoms.has(atom.id)) {
        const r = Math.max(8, Math.min(15, k * 0.26))
        parts.push('<circle cx="' + p.x + '" cy="' + p.y + '" r="' + r + '" fill="' + paint.bad
          + '" fill-opacity="0.10" stroke="' + paint.bad + '" stroke-width="1.3"/>')
      }
      if (selAtoms.has(atom.id)) parts.push(selectionRing(p, paint.accent, k))
      else if (hover && hover.kind === 'atom' && hover.id === atom.id) {
        parts.push(selectionRing(p, paint.accent, k, 'stroke-opacity="0.45" fill-opacity="0.05"'))
      }
    }
  })

  // 文字标注
  for (const t of doc.texts || []) {
    const p = toScreen(view, t.x, t.y)
    const size = Math.max(10, Math.min(20, k * 0.3))
    parts.push('<text x="' + p.x + '" y="' + p.y + '" font-family=\'' + paint.font
      + '\' font-size="' + size + '" fill="' + paint.text + '" dominant-baseline="central">'
      + esc(t.text || '') + '</text>')
  }

  // 拖动预览：新键、新环、移动中的虚影
  const ghost = scene.ghost
  if (ghost) {
    if (ghost.kind === 'bond') {
      const p1 = toScreen(view, ghost.from.x, ghost.from.y)
      const p2 = toScreen(view, ghost.to.x, ghost.to.y)
      parts.push('<line x1="' + p1.x + '" y1="' + p1.y + '" x2="' + p2.x + '" y2="' + p2.y
        + '" stroke="' + paint.accent + '" stroke-width="2" stroke-linecap="round" stroke-dasharray="5 4"/>')
      parts.push('<circle cx="' + p2.x + '" cy="' + p2.y + '" r="' + Math.max(8, k * 0.26)
        + '" fill="none" stroke="' + paint.accent + '" stroke-width="1.2" stroke-dasharray="3 3"/>')
    } else if (ghost.kind === 'ring') {
      const pts = ghost.points.map((pt) => toScreen(view, pt.x, pt.y))
      parts.push('<polygon points="' + pts.map((p) => p.x + ',' + p.y).join(' ')
        + '" fill="' + paint.accent + '" fill-opacity="0.10" stroke="' + paint.accent
        + '" stroke-width="1.4" stroke-dasharray="4 3"/>')
    } else if (ghost.kind === 'marquee') {
      const x = Math.min(ghost.x1, ghost.x2)
      const y = Math.min(ghost.y1, ghost.y2)
      const w = Math.abs(ghost.x2 - ghost.x1)
      const h = Math.abs(ghost.y2 - ghost.y1)
      parts.push('<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h
        + '" fill="' + paint.accent + '" fill-opacity="0.08" stroke="' + paint.accent
        + '" stroke-width="1" stroke-dasharray="4 3"/>')
    } else if (ghost.kind === 'move') {
      for (const id of ghost.ids || []) {
        const atom = map.get(id)
        if (!atom) continue
        const p = toScreen(view, atom.x + ghost.dx, atom.y + ghost.dy)
        parts.push('<circle cx="' + p.x + '" cy="' + p.y + '" r="' + Math.max(6, k * 0.2)
          + '" fill="' + paint.accent + '" fill-opacity="0.12" stroke="' + paint.accent
          + '" stroke-width="1" stroke-dasharray="3 3"/>')
      }
    }
  }

  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height)
  svg.innerHTML = parts.join('')
}

// ---------------------------------------------------------------- 出图（矢量）
// 白底黑线，够投稿；尺寸由调用方按 widthMm 缩放，这里只管比例。
export function figureSVG(doc, options = {}) {
  const scale = options.scale || 64
  const padding = options.padding === undefined ? 14 : options.padding
  const box = docBBox(doc)
  if (!box) return ''
  const w = Math.max(1, (box.w * scale) + padding * 2)
  const h = Math.max(1, (box.h * scale) + padding * 2)
  const view = { x: padding - box.x1 * scale, y: padding - box.y1 * scale, k: scale }
  const scene = {
    doc, view, paint: PAPER, showGrid: false, mono: true,
    selAtoms: new Set(), selBonds: new Set(), issueAtoms: new Set(),
  }
  const width = Math.round(w)
  const height = Math.round(h)
  // 复用屏幕渲染的图元构造：给一个离屏 svg 元素收集内容
  const holder = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  holder.setAttribute('width', width)
  holder.setAttribute('height', height)
  Object.defineProperty(holder, 'clientWidth', { value: width })
  Object.defineProperty(holder, 'clientHeight', { value: height })
  render(holder, scene)
  const body = holder.innerHTML.replace(/<defs>[\s\S]*?<\/defs>/, '')
  const background = options.transparent ? '' : '<rect width="' + width + '" height="' + height + '" fill="#ffffff"/>'
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height
    + '" viewBox="0 0 ' + width + ' ' + height + '">' + background + body + '</svg>'
}

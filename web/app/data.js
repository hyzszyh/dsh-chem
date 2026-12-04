// 数据表：图标、元素、环模板、工具、动作、示例。
// 只放"数据"，不放逻辑 —— 改这里不会碰到交互代码。

const S = (body, opts = '') =>
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" '
  + 'stroke-linecap="round" stroke-linejoin="round" ' + opts + '>' + body + '</svg>'

export const ICONS = {
  send: S('<path d="M14 2 7.2 8.8"/><path d="M14 2 9.6 14 7.2 8.8 2 6.4z"/>'),
  more: S('<circle cx="3.4" cy="8" r="1.15" fill="currentColor" stroke="none"/>'
    + '<circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none"/>'
    + '<circle cx="12.6" cy="8" r="1.15" fill="currentColor" stroke="none"/>'),
  clean: S('<path d="M3 13 10.5 5.5"/><path d="M9.6 3.4l1 2.2 2.2 1-2.2 1-1 2.2-1-2.2-2.2-1 2.2-1z"/>'),
  select: S('<path d="M4.4 2.4v10.4l2.7-2.7 1.9 4.1 1.9-.9-1.9-4h3.7z"/>'),
  bond: S('<circle cx="3.6" cy="12.4" r="1.35"/><circle cx="12.4" cy="3.6" r="1.35"/>'
    + '<path d="M4.7 11.3 11.3 4.7"/>'),
  ring: S('<path d="M8 2.1 13 5v6l-5 2.9L3 11V5z"/>'),
  element: S('<rect x="2.4" y="2.4" width="11.2" height="11.2" rx="1.6"/>'
    + '<path d="M5.2 10.8 8 5.2l2.8 5.6"/><path d="M6.1 9.1h3.8"/>'),
  text: S('<path d="M3 4h10"/><path d="M8 4v9"/>'),
  erase: S('<path d="M9.2 13.4H13.6"/><path d="M4.2 8.7 8.6 4.3a1.5 1.5 0 0 1 2.1 0l2.1 2.1a1.5 1.5 0 0 1 0 2.1L8.4 13H5.6L4.2 11.6a2 2 0 0 1 0-2.9z"/>'),
  import: S('<path d="M2.6 10.6v2.6h10.8v-2.6"/><path d="M8 2.4v7.2"/><path d="M5.2 6.6 8 9.4l2.8-2.8"/>'),
  analyze: S('<path d="M2.4 13.4h11.2"/><path d="M4.4 13V8.6"/><path d="M8 13V4.4"/><path d="M11.6 13v-2.8"/>'),
  export: S('<path d="M2.6 10.6v2.6h10.8v-2.6"/><path d="M8 9.6V2.4"/><path d="M5.2 5.2 8 2.4l2.8 2.8"/>'),
  all: S('<rect x="2.4" y="2.4" width="4.6" height="4.6" rx="1.2"/>'
    + '<rect x="9" y="2.4" width="4.6" height="4.6" rx="1.2"/>'
    + '<rect x="2.4" y="9" width="4.6" height="4.6" rx="1.2"/>'
    + '<rect x="9" y="9" width="4.6" height="4.6" rx="1.2"/>'),
  flask: S('<path d="M6.2 2.4h3.6"/><path d="M7 2.4v3.4L3.9 11.5a1.3 1.3 0 0 0 1.1 1.9h6a1.3 1.3 0 0 0 1.1-1.9L9 5.8V2.4"/>'
    + '<path d="M5.1 9.6h5.8"/>'),
  file: S('<path d="M9.2 2.4H5.4A1.4 1.4 0 0 0 4 3.8v8.4a1.4 1.4 0 0 0 1.4 1.4h5.2A1.4 1.4 0 0 0 12 12.2V5.4z"/>'
    + '<path d="M9.2 2.4v3h2.8"/>'),
  image: S('<rect x="2.4" y="3.4" width="11.2" height="9.2" rx="1.6"/>'
    + '<circle cx="5.9" cy="6.4" r="1"/><path d="M3.4 11.2 6.4 8.6l2.1 1.8 2-2.1 2.3 2.9"/>'),
  history: S('<path d="M8 4.4v4l2.6 1.6"/><path d="M2.8 8a5.2 5.2 0 1 0 1.6-3.7"/>'
    + '<path d="M2.6 3.4v2.7h2.7"/>'),
  undo: S('<path d="M5.4 3.4 2.4 6.4l3 3"/><path d="M2.4 6.4h7.4a3.5 3.5 0 0 1 0 7H7"/>'),
  redo: S('<path d="M10.6 3.4 13.6 6.4l-3 3"/><path d="M13.6 6.4H6.2a3.5 3.5 0 0 0 0 7H9"/>'),
  copy: S('<rect x="5.6" y="5.6" width="7.8" height="7.8" rx="1.4"/>'
    + '<path d="M10.4 5.6V4.2A1.4 1.4 0 0 0 9 2.8H4.2A1.4 1.4 0 0 0 2.8 4.2V9a1.4 1.4 0 0 0 1.4 1.4h1.4"/>'),
  trash: S('<path d="M3.4 4.6h9.2"/><path d="M6.2 4.6V3.2h3.6v1.4"/>'
    + '<path d="M5 4.6 5.6 13h4.8L11 4.6"/>'),
  check: S('<path d="M3 8.6 6.2 12 13 4"/>'),
  plus: S('<path d="M8 3.2v9.6"/><path d="M3.2 8h9.6"/>'),
  refresh: S('<path d="M13 8a5 5 0 1 1-1.5-3.5"/><path d="M13.1 2.9v3.2h-3.2"/>'),
  close: S('<path d="M4.2 4.2l7.6 7.6"/><path d="M11.8 4.2l-7.6 7.6"/>'),
  chevron: S('<path d="M6.2 3.6 10.6 8l-4.4 4.4"/>'),
  download: S('<path d="M8 2.6v8"/><path d="M4.6 7.4 8 10.8l3.4-3.4"/><path d="M3 13.2h10"/>'),
  settings: S('<path d="M2.6 5.2h10.8"/><path d="M2.6 10.8h10.8"/>'
    + '<circle cx="6" cy="5.2" r="1.7" fill="var(--bg)"/><circle cx="10" cy="10.8" r="1.7" fill="var(--bg)"/>'),
  help: S('<circle cx="8" cy="8" r="5.4"/><path d="M6.3 6.3a1.7 1.7 0 1 1 2.3 1.6c-.4.2-.6.5-.6 1v.2"/>'
    + '<circle cx="8" cy="11.4" r=".75" fill="currentColor" stroke="none"/>'),
  compute: S('<circle cx="8" cy="8" r="1.7"/>'
    + '<ellipse cx="8" cy="8" rx="5.8" ry="2.5"/>'
    + '<ellipse cx="8" cy="8" rx="5.8" ry="2.5" transform="rotate(60 8 8)"/>'
    + '<ellipse cx="8" cy="8" rx="5.8" ry="2.5" transform="rotate(-60 8 8)"/>'),
  fit: S('<path d="M2.6 6V2.6H6"/><path d="M13.4 6V2.6H10"/><path d="M2.6 10v3.4H6"/><path d="M13.4 10v3.4H10"/>'),
  link: S('<path d="M6.6 9.4 9.4 6.6"/><path d="M7.4 4.6 8.8 3.2a2.4 2.4 0 0 1 3.4 3.4L10.8 8"/>'
    + '<path d="M8.6 11.4 7.2 12.8a2.4 2.4 0 0 1-3.4-3.4L5.2 8"/>'),
  warn: S('<path d="M8 2.8 14 13H2z"/><path d="M8 6.4v3.2"/>'
    + '<circle cx="8" cy="11.4" r=".7" fill="currentColor" stroke="none"/>'),
  code: S('<path d="M5.6 4.4 2.4 8l3.2 3.6"/><path d="M10.4 4.4 13.6 8l-3.2 3.6"/>'),
}

export function icon(name, cls = 'ico') {
  return '<span class="' + cls + '">' + (ICONS[name] || ICONS.file) + '</span>'
}

// ---------------------------------------------------------------- 元素
// 118 个，按原子序数排：[序数, 符号, 中文名, 类别]。Z=0 的 R 是拟素（Markush），
// 不是一个真元素，但画通式要用，放在最后。
//
// 104 号以后的超重元素中文名留空：那些字是近年新造的扩展区汉字，本机字体没有
// 字形，写出来是豆腐块。面板里只显示符号足够了。
//
// 类别只决定配色与分组，不参与任何化学判断 —— 价、氢、分子式都走 model.js。
const EL_ROWS = [
  [1, 'H', '氢', 'nm'], [2, 'He', '氦', 'ng'],
  [3, 'Li', '锂', 'al'], [4, 'Be', '铍', 'ae'],
  [5, 'B', '硼', 'ml'], [6, 'C', '碳', 'nm'], [7, 'N', '氮', 'nm'], [8, 'O', '氧', 'nm'],
  [9, 'F', '氟', 'hl'], [10, 'Ne', '氖', 'ng'],
  [11, 'Na', '钠', 'al'], [12, 'Mg', '镁', 'ae'], [13, 'Al', '铝', 'pm'], [14, 'Si', '硅', 'ml'],
  [15, 'P', '磷', 'nm'], [16, 'S', '硫', 'nm'], [17, 'Cl', '氯', 'hl'], [18, 'Ar', '氩', 'ng'],
  [19, 'K', '钾', 'al'], [20, 'Ca', '钙', 'ae'], [21, 'Sc', '钪', 'tm'], [22, 'Ti', '钛', 'tm'],
  [23, 'V', '钒', 'tm'], [24, 'Cr', '铬', 'tm'], [25, 'Mn', '锰', 'tm'], [26, 'Fe', '铁', 'tm'],
  [27, 'Co', '钴', 'tm'], [28, 'Ni', '镍', 'tm'], [29, 'Cu', '铜', 'tm'], [30, 'Zn', '锌', 'tm'],
  [31, 'Ga', '镓', 'pm'], [32, 'Ge', '锗', 'ml'], [33, 'As', '砷', 'ml'], [34, 'Se', '硒', 'nm'],
  [35, 'Br', '溴', 'hl'], [36, 'Kr', '氪', 'ng'],
  [37, 'Rb', '铷', 'al'], [38, 'Sr', '锶', 'ae'], [39, 'Y', '钇', 'tm'], [40, 'Zr', '锆', 'tm'],
  [41, 'Nb', '铌', 'tm'], [42, 'Mo', '钼', 'tm'], [43, 'Tc', '锝', 'tm'], [44, 'Ru', '钌', 'tm'],
  [45, 'Rh', '铑', 'tm'], [46, 'Pd', '钯', 'tm'], [47, 'Ag', '银', 'tm'], [48, 'Cd', '镉', 'tm'],
  [49, 'In', '铟', 'pm'], [50, 'Sn', '锡', 'pm'], [51, 'Sb', '锑', 'ml'], [52, 'Te', '碲', 'ml'],
  [53, 'I', '碘', 'hl'], [54, 'Xe', '氙', 'ng'],
  [55, 'Cs', '铯', 'al'], [56, 'Ba', '钡', 'ae'], [57, 'La', '镧', 'ln'], [58, 'Ce', '铈', 'ln'],
  [59, 'Pr', '镨', 'ln'], [60, 'Nd', '钕', 'ln'], [61, 'Pm', '钷', 'ln'], [62, 'Sm', '钐', 'ln'],
  [63, 'Eu', '铕', 'ln'], [64, 'Gd', '钆', 'ln'], [65, 'Tb', '铽', 'ln'], [66, 'Dy', '镝', 'ln'],
  [67, 'Ho', '钬', 'ln'], [68, 'Er', '铒', 'ln'], [69, 'Tm', '铥', 'ln'], [70, 'Yb', '镱', 'ln'],
  [71, 'Lu', '镥', 'ln'],
  [72, 'Hf', '铪', 'tm'], [73, 'Ta', '钽', 'tm'], [74, 'W', '钨', 'tm'], [75, 'Re', '铼', 'tm'],
  [76, 'Os', '锇', 'tm'], [77, 'Ir', '铱', 'tm'], [78, 'Pt', '铂', 'tm'], [79, 'Au', '金', 'tm'],
  [80, 'Hg', '汞', 'tm'], [81, 'Tl', '铊', 'pm'], [82, 'Pb', '铅', 'pm'], [83, 'Bi', '铋', 'pm'],
  [84, 'Po', '钋', 'pm'], [85, 'At', '砹', 'hl'], [86, 'Rn', '氡', 'ng'],
  [87, 'Fr', '钫', 'al'], [88, 'Ra', '镭', 'ae'], [89, 'Ac', '锕', 'an'], [90, 'Th', '钍', 'an'],
  [91, 'Pa', '镤', 'an'], [92, 'U', '铀', 'an'], [93, 'Np', '镎', 'an'], [94, 'Pu', '钚', 'an'],
  [95, 'Am', '镅', 'an'], [96, 'Cm', '锔', 'an'], [97, 'Bk', '锫', 'an'], [98, 'Cf', '锎', 'an'],
  [99, 'Es', '锿', 'an'], [100, 'Fm', '镄', 'an'], [101, 'Md', '钔', 'an'], [102, 'No', '锘', 'an'],
  [103, 'Lr', '铹', 'an'],
  [104, 'Rf', '', 'tm'], [105, 'Db', '', 'tm'], [106, 'Sg', '', 'tm'], [107, 'Bh', '', 'tm'],
  [108, 'Hs', '', 'tm'], [109, 'Mt', '', 'tm'], [110, 'Ds', '', 'tm'], [111, 'Rg', '', 'tm'],
  [112, 'Cn', '', 'tm'], [113, 'Nh', '', 'pm'], [114, 'Fl', '', 'pm'], [115, 'Mc', '', 'pm'],
  [116, 'Lv', '', 'pm'], [117, 'Ts', '', 'hl'], [118, 'Og', '', 'ng'],
]

// 深色底上调过的 CPK 近似色。没列到的走类别色，再没列到就用正文色（碳/氢）。
const EL_COLOR = {
  N: '#6fb2ff', O: '#f25a5a', P: '#f59e0b', S: '#f0b429',
  Se: '#f0b429', Te: '#f0b429',
  B: '#e79ac0', Si: '#c8b6a6', As: '#c8b6a6', Ge: '#c8b6a6', Sb: '#c8b6a6',
  F: '#4ed17e', Cl: '#4ed17e', Br: '#4ed17e', I: '#4ed17e', At: '#4ed17e',
  R: '#b0a8ff', '*': '#b0a8ff',
}

const CAT_COLOR = {
  nm: null, ng: '#a78bfa', al: '#b0a8ff', ae: '#8fb8ff', ml: '#c8b6a6',
  tm: '#7fd1c8', pm: '#9fb3c8', hl: '#4ed17e', ln: '#e79ac0', an: '#d8a0e8',
}

export const ELEMENTS = EL_ROWS.map(([z, sym, zh, cat]) => ({
  z, sym, zh, cat, color: EL_COLOR[sym] || CAT_COLOR[cat] || null,
})).concat([{ z: 0, sym: 'R', zh: '拟素', cat: 'sp', color: EL_COLOR.R }])

export const EL_BY_SYM = new Map(ELEMENTS.map((e) => [e.sym, e]))
export const EL_BY_Z = new Map(ELEMENTS.map((e) => [e.z, e]))

// 有机化学里真正会用到的，顺序按出现频率。元素条和原子卡片的快捷格读这一份。
export const COMMON_ELEMENTS = ['C', 'N', 'O', 'S', 'P', 'F', 'Cl', 'Br', 'I', 'B', 'Si', 'H']

// 元素面板的分组。不按周期表排 —— 侧栏只有 381 px，18 列会让每个格子缩到
// 20 px 点不准；按"会不会用到"分组，找元素靠扫而不是靠找位置。
export const ELEMENT_GROUPS = [
  { id: 'common', label: '常用', syms: COMMON_ELEMENTS },
  {
    id: 'hetero',
    label: '杂原子',
    syms: ['Se', 'As', 'Te', 'Ge', 'Sn', 'Al', 'Sb', 'Bi', 'Pb', 'At', 'Po'],
  },
  {
    id: 'metal',
    label: '金属 / 催化',
    syms: ['Li', 'Na', 'K', 'Mg', 'Ca', 'Zn', 'Fe', 'Cu', 'Ni', 'Co', 'Mn', 'Ag',
      'Pt', 'Pd', 'Au', 'Hg', 'Rh', 'Ir', 'Ru', 'Ti'],
  },
  { id: 'gases', label: '稀有气体', syms: ['He', 'Ne', 'Ar', 'Kr', 'Xe', 'Rn'] },
  { id: 'special', label: '特殊', syms: ['R', '*'] },
]

// 元素面板的搜索：符号、中文名、原子序数三种输法都认。
export function findElements(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return []
  const hits = ELEMENTS.filter((e) => e.sym.toLowerCase() === q)
    .concat(ELEMENTS.filter((e) => e.zh && e.zh === q && e.sym.toLowerCase() !== q))
    .concat(ELEMENTS.filter((e) => /^\d+$/.test(q) && e.z === Number(q)))
  const seen = new Set()
  return hits.filter((e) => (seen.has(e.sym) ? false : (seen.add(e.sym), true)))
}

export function elColor(sym, dark = true) {
  const entry = EL_BY_SYM.get(sym)
  const base = entry && entry.color ? entry.color : (dark ? '#f9fafb' : '#0f1115')
  return base
}

// 元素格上要写的中文名，超重元素为空时退回符号本身。
export function elLabel(sym) {
  const entry = EL_BY_SYM.get(sym)
  return (entry && entry.zh) || sym
}

// ---------------------------------------------------------------- 环模板
// 正多边形顶点（半径为 1 个键长），els 从索引 0 开始按顺时针；orders[i] 是
// 顶点 i 与 i+1 之间的键级。全部按"先画环、再连取代基"使用。
const NGON = (n, rot = 0) => Array.from({ length: n }, (_, i) => {
  const a = -Math.PI / 2 + rot + (i * 2 * Math.PI) / n
  return { dx: Math.cos(a), dy: Math.sin(a) }
})

export const RINGS = [
  { id: 'benzene', label: '苯环', n: 6, els: [], orders: [2, 1, 2, 1, 2, 1] },
  { id: 'cyclohexane', label: '环己烷', n: 6, els: [], orders: [] },
  { id: 'cyclopentane', label: '环戊烷', n: 5, els: [], orders: [] },
  { id: 'pyridine', label: '吡啶', n: 6, els: { 0: 'N' }, orders: [2, 1, 2, 1, 2, 1] },
  { id: 'pyrrole', label: '吡咯', n: 5, els: { 0: 'N' }, orders: [2, 1, 2, 1, 1] },
  { id: 'furan', label: '呋喃', n: 5, els: { 0: 'O' }, orders: [2, 1, 2, 1, 1] },
  { id: 'thiophene', label: '噻吩', n: 5, els: { 0: 'S' }, orders: [2, 1, 2, 1, 1] },
  { id: 'imidazole', label: '咪唑', n: 5, els: { 0: 'N', 2: 'N' }, orders: [1, 2, 1, 2, 1] },
  { id: 'piperidine', label: '哌啶', n: 6, els: { 0: 'N' }, orders: [] },
  { id: 'oxane', label: '四氢吡喃', n: 6, els: { 0: 'O' }, orders: [] },
  { id: 'cycloheptane', label: '环庚烷', n: 7, els: [], orders: [] },
]

export function ringGeometry(tpl) {
  const pts = NGON(tpl.n)
  return {
    ...tpl,
    points: pts,
    atoms: pts.map((p, i) => ({ dx: p.dx, dy: p.dy, el: (tpl.els && tpl.els[i]) || 'C' })),
    bonds: pts.map((_, i) => ({
      i, j: (i + 1) % tpl.n,
      order: (tpl.orders && tpl.orders[i]) || 1,
    })),
  }
}

// ---------------------------------------------------------------- 工具 / 动作
export const TOOLS = [
  { id: 'select', label: '选择', icon: 'select', hint: '点选原子或键，拖动移动，空白处框选' },
  { id: 'bond', label: '键', icon: 'bond', hint: '从原子拖到空处连键，松开处长出新原子' },
  { id: 'ring', label: '环', icon: 'ring', hint: '在空处或原子上插入一个环' },
  { id: 'element', label: '元素', icon: 'element', hint: '点原子改成当前元素；也可以直接按 C/N/O…' },
  { id: 'text', label: '文字', icon: 'text', hint: '在画布上写标签（取代基名、条件）' },
  { id: 'erase', label: '删除', icon: 'erase', hint: '点或划过要删的原子、键' },
]

export const ACTIONS = [
  { id: 'import', label: '导入结构', sub: 'SMILES / 名字 / 文件', icon: 'import' },
  { id: 'analyze', label: '分析', sub: '性质 · 体检 · 命名', icon: 'analyze' },
  { id: 'export', label: '导出', sub: '图片 · 文件 · 复制', icon: 'export' },
  { id: 'all', label: '所有功能', sub: '搜一下就能找到', icon: 'all' },
]

export const EXAMPLES = [
  { label: '阿司匹林', source: '阿司匹林' },
  { label: '咖啡因', source: 'caffeine' },
  { label: '苯', source: 'c1ccccc1' },
  { label: '布洛芬', source: 'ibuprofen' },
  { label: '葡萄糖', source: 'glucose' },
]

// 快捷键表：功能地图与帮助面板都读这一份，避免两处漂移。
export const SHORTCUTS = [
  ['Ctrl+Z / Ctrl+Shift+Z', '撤销 / 重做'],
  ['Delete', '删除选中'],
  ['Ctrl+A', '全选'],
  ['Ctrl+C / Ctrl+V', '复制为 SMILES / 粘贴 SMILES'],
  ['Ctrl+K', '所有功能（可搜）'],
  ['Ctrl+Enter', '发送到对话'],
  ['Ctrl+L', '整理布局'],
  ['+ / − / 0', '放大 / 缩小 / 适应窗口'],
  ['Esc', '关浮层、取消当前操作'],
  ['单字母 C N O S P F …', '把选中原子改成该元素'],
]

// 界面层：外壳、抽屉、气泡、toast。
// 所有交互都转给 app（main.js 里的控制器），这里不碰化学、不碰网络。

import {
  icon, TOOLS, ACTIONS, EXAMPLES, SHORTCUTS, RINGS,
  EL_BY_SYM, COMMON_ELEMENTS, ELEMENT_GROUPS, findElements, elColor, elLabel,
} from './data.js'
import { copyText } from './api.js'

export function h(tag, props = {}, ...children) {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue
    if (key === 'class') node.className = value
    else if (key === 'text') node.textContent = value
    else if (key === 'html') node.innerHTML = value
    // 自定义属性（--el-c 之类）必须走 setProperty，Object.assign 对它们无效 ——
    // 这是 CSS 变量最常踩的一个坑：属性设上了，样式不生效，还查不出为什么。
    else if (key === 'style') {
      for (const [prop, v] of Object.entries(value)) {
        if (prop.startsWith('--')) node.style.setProperty(prop, v)
        else node.style[prop] = v
      }
    }
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value)
    else if (key === 'dataset') Object.assign(node.dataset, value)
    else node.setAttribute(key, value === true ? '' : value)
  }
  for (const child of children.flat(3)) {
    if (child === null || child === undefined || child === false) continue
    node.appendChild(typeof child === 'string' || typeof child === 'number'
      ? document.createTextNode(String(child)) : child)
  }
  return node
}

const el = (id) => document.getElementById(id)

export function createUI(app) {
  const S = app.S
  const toastRoot = el('toast-root')
  const sheetRoot = el('sheet-root')
  const popRoot = el('pop-root')

  let openSheet = null
  let openPop = null

  // ---------------------------------------------------------------- toast
  function toast(text, kind = 'ok', action) {
    const node = h('div', { class: 'toast', dataset: { kind } },
      h('span', { class: 'tdot' }),
      h('span', { class: 'toast-text', text }),
      action ? h('button', { class: 'toast-act', text: action.label, onclick: () => { action.onClick(); remove() } }) : null)
    const remove = () => { node.remove() }
    toastRoot.appendChild(node)
    // 警告／错误多留一会儿：拒绝操作的原因（"这个氧已经两根键了"）必须来得及读完。
    setTimeout(remove, kind === 'err' ? 9000 : kind === 'warn' ? 6500 : 4200)
    return remove
  }

  // ---------------------------------------------------------------- 抽屉
  function closeSheet() {
    if (!openSheet) return
    openSheet.backdrop.remove()
    openSheet.node.remove()
    openSheet = null
    document.removeEventListener('keydown', onSheetKey)
  }

  function onSheetKey(event) {
    if (event.key === 'Escape') { event.stopPropagation(); closeSheet() }
  }

  function sheet(options) {
    closeSheet()
    const backdrop = h('div', { class: 'sheet-backdrop', onclick: closeSheet })
    const body = h('div', { class: 'sheet-body' })
    const foot = h('div', { class: 'sheet-foot' })
    if (options.body) body.appendChild(options.body)
    for (const button of options.footer || []) {
      foot.appendChild(h('button', {
        class: 'btn' + (button.primary ? ' btn-primary' : '') + (button.danger ? ' btn-danger' : ''),
        text: button.label,
        onclick: () => button.onClick(closeSheet),
      }))
    }
    const node = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'sheet-head' },
        h('div', { class: 'sheet-titles' },
          h('div', { class: 'sheet-title', text: options.title || '' }),
          options.sub ? h('div', { class: 'sheet-sub', text: options.sub }) : null),
        h('button', { class: 'sheet-x', text: '✕', title: '关闭（Esc）', onclick: closeSheet })),
      body,
      (options.footer || []).length ? foot : null)
    sheetRoot.appendChild(backdrop)
    sheetRoot.appendChild(node)
    openSheet = { backdrop, node, body }
    document.addEventListener('keydown', onSheetKey)
    queueMicrotask(() => {
      const first = node.querySelector('input, textarea') 
      if (first && options.autofocus) first.focus()
    })
    return { body, close: closeSheet }
  }

  // ---------------------------------------------------------------- 气泡
  function closePopover() {
    if (!openPop) return
    openPop.remove()
    openPop = null
    document.removeEventListener('pointerdown', onPopOutside, true)
  }

  function onPopOutside(event) {
    if (!openPop) return
    if (openPop.contains(event.target)) return
    closePopover()
  }

  // anchor: {x, y} 屏幕坐标；气泡不越过视口
  function popover(anchor, content, options = {}) {
    closePopover()
    const node = h('div', { class: 'pop' }, content)
    popRoot.appendChild(node)
    const rect = node.getBoundingClientRect()
    const width = rect.width || 220
    const height = rect.height || 120
    let left = anchor.x - width / 2
    let top = anchor.y + 14
    left = Math.max(8, Math.min(window.innerWidth - width - 8, left))
    if (top + height > window.innerHeight - 8) top = Math.max(8, anchor.y - height - 14)
    node.style.left = left + 'px'
    node.style.top = top + 'px'
    openPop = node
    setTimeout(() => document.addEventListener('pointerdown', onPopOutside, true), 0)
    return node
  }

  // ---------------------------------------------------------------- 外壳
  function setSummary(name, sub) {
    el('ab-name').textContent = name
    el('ab-sub').innerHTML = sub || ''
  }

  function setActiveTool(id) {
    for (const button of document.querySelectorAll('.tool')) {
      button.dataset.active = button.dataset.tool === id ? '1' : '0'
    }
    // 元素工具按钮角上带当前元素的记号：切回选择工具后元素条会收起来，
    // 没有这个角标就不知道下一次点原子会变成什么。
    const elButton = document.querySelector('.tool[data-tool="element"]')
    if (elButton) {
      elButton.dataset.el = S.element
      elButton.style.setProperty('--el-c', elColor(S.element, S.theme !== 'light'))
    }
    S.canvas.dataset.tool = id
  }

  function mountChrome() {
    // 静态按钮（app bar / 画布角上）在 HTML 里只写了 data-icon，这里统一补图标，
    // 免得漏一个就变成一块看不出能点的空方块。
    for (const node of document.querySelectorAll('[data-icon]')) {
      if (node.querySelector('.ico')) continue
      node.insertAdjacentHTML('afterbegin', icon(node.dataset.icon))
    }
    const tools = el('tools')
    for (const tool of TOOLS) {
      tools.appendChild(h('button', {
        class: 'tool', dataset: { tool: tool.id, active: '0' }, title: tool.hint,
        html: icon(tool.icon) + '<span class="tool-label">' + tool.label + '</span>',
        onclick: () => app.setTool(tool.id),
      }))
    }
    const actions = el('actions')
    for (const action of ACTIONS) {
      actions.appendChild(h('button', {
        class: 'act', dataset: { action: action.id },
        title: action.label + ' — ' + action.sub,
        html: icon(action.icon) + '<span class="act-label">' + action.label + '</span>'
          + '<span class="act-sub">' + action.sub + '</span>',
        onclick: () => openAction(action.id),
      }))
    }
    if (!el('empty-examples').childElementCount) {
      for (const example of EXAMPLES) {
        el('empty-examples').appendChild(h('button', {
          class: 'ex-chip', text: example.label,
          onclick: () => app.importSource(example.source, 'name'),
        }))
      }
    }
  }

  function openAction(id) {
    if (id === 'import') openImport()
    else if (id === 'analyze') openAnalyze()
    else if (id === 'export') openExport()
    else openAll()
  }

  // 工具下方的选项条：元素 / 环。
  // 元素条的第一格是「当前元素」并带 CPK 色 —— 之前 12 个格子长得一样、只有一圈
  // 淡蓝边表示选中，选完 N 再点原子，心里没底。
  function setToolOptions(toolId) {
    const box = el('tool-options')
    box.innerHTML = ''
    box.hidden = true
    if (toolId === 'element') {
      box.hidden = false
      // 一行铺开常用元素，点一下就是选它 —— 不再有「点当前元素 chip → 弹一个
      // 全屏抽屉 → 选完还得关」这一圈。当前是哪个，看高亮和工具按钮上的角标。
      const scroll = h('div', { class: 'opt-scroll' })
      for (const sym of COMMON_ELEMENTS.slice(0, 9)) {
        scroll.appendChild(elChip(sym, () => app.setElement(sym)))
      }
      box.appendChild(scroll)
      box.appendChild(h('button', {
        class: 'opt opt-more',
        title: '全部 118 个元素（按符号、中文名或序号找）',
        html: icon('all'),
        onclick: () => openElementSheet(S.element, (sym) => app.setElement(sym), true),
      }))
    } else if (toolId === 'ring') {
      box.hidden = false
      const scroll = h('div', { class: 'opt-scroll' })
      for (const ring of RINGS) {
        scroll.appendChild(h('button', {
          class: 'opt', dataset: { active: S.ring === ring.id ? '1' : '0' },
          text: ring.label,
          onclick: () => app.setRing(ring.id),
        }))
      }
      box.appendChild(scroll)
    }

    // 元素条 / 环条浮在工具条上方，而 toast 的底距是固定的，正好压在它们身上
    // （2026-12-11 反馈：选元素后「元素工具：点原子改成 S」盖住了元素条本身）。
    // 把条的高度写进 --options-h，让 #toast-root 的 bottom 跟着抬。
    document.documentElement.style.setProperty(
      '--options-h',
      box.hidden ? '0px' : (box.offsetHeight + 6) + 'px',
    )
  }

  // 元素小格：符号着色，当前元素那一格描边高亮。
  function elChip(sym, onClick) {
    return h('button', {
      class: 'opt opt-el-chip',
      dataset: { active: S.element === sym ? '1' : '0', sym },
      title: elLabel(sym) + ' ' + sym + ' —— 点这里选它，再去点原子（或点空白画新原子）',
      style: { '--el-c': elColor(sym, S.theme !== 'light') },
      onclick: onClick,
    }, h('span', { class: 'opt-el', text: sym }))
  }

  // ---------------------------------------------------------------- 元素抽屉
  // 点一格就应用；closeOnPick=true 时选完即关（从元素条进来的走这条），
  // 否则保持打开，方便连着改好几个原子。
  function openElementSheet(currentSym, onPick, closeOnPick) {
    let active = currentSym || 'C'
    let dialog = null
    const grid = h('div', { class: 'el-groups' })
    const search = h('input', {
      class: 'input', autocomplete: 'off', spellcheck: 'false',
      placeholder: '找元素：N、氮、7',
    })

    const mark = () => {
      for (const tile of grid.querySelectorAll('.el-tile')) {
        tile.dataset.active = tile.dataset.sym === active ? '1' : '0'
      }
    }

    const apply = (sym) => {
      active = sym
      onPick(sym)
      if (closeOnPick && dialog) { dialog.close(); return }
      mark()
    }

    const build = (groups) => {
      grid.innerHTML = ''
      let shown = 0
      for (const group of groups) {
        const tiles = h('div', { class: 'el-tiles' })
        for (const sym of group.syms) {
          const element = EL_BY_SYM.get(sym)
          if (!element) continue
          shown += 1
          tiles.appendChild(elTile(element, apply, active))
        }
        if (!tiles.childElementCount) continue
        grid.appendChild(h('div', { class: 'el-group-title', text: group.label }))
        grid.appendChild(tiles)
      }
      if (!shown) grid.appendChild(h('div', { class: 'empty-hint', text: '没有匹配的元素' }))
      mark()
    }

    build(ELEMENT_GROUPS)

    search.addEventListener('input', () => {
      const query = search.value.trim()
      if (!query) { build(ELEMENT_GROUPS); return }
      const hits = findElements(query)
      build([{ id: 'hit', label: hits.length ? '匹配 ' + hits.length + ' 个' : '没找到', syms: hits.map((e) => e.sym) }])
    })
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      const hit = findElements(search.value)[0]
      if (hit) { apply(hit.sym); search.value = ''; build(ELEMENT_GROUPS) }
    })

    dialog = sheet({
      title: '选元素',
      sub: closeOnPick ? '点一下就选中它' : '点一下即应用，可以连着点；当前：' + active,
      body: h('div', {},
        h('div', { class: 'el-search' }, search),
        grid),
      footer: [{ label: '完成', primary: true, onClick: (close) => close() }],
      autofocus: true,
    })
  }

  function elTile(element, onPick, activeSym) {
    const tile = h('button', {
      class: 'el-tile',
      dataset: { sym: element.sym, active: element.sym === activeSym ? '1' : '0' },
      title: (element.z ? element.z + ' · ' : '') + element.sym
        + (element.zh ? ' · ' + element.zh : ''),
      style: { '--el-c': elColor(element.sym, S.theme !== 'light') },
      onclick: () => onPick(element.sym),
    },
      h('span', { class: 'el-tile-sym', text: element.sym }),
      element.zh ? h('span', { class: 'el-tile-zh', text: element.zh }) : null)
    return tile
  }

  // ---------------------------------------------------------------- 忙 / 错误
  function busy(text) {
    const node = el('busy')
    el('busy-label').textContent = text || '引擎正在算…'
    node.hidden = false
  }
  function idle() { el('busy').hidden = true }

  function banner(text, kind = 'err') {
    const node = el('banner')
    node.dataset.kind = kind
    el('banner-text').textContent = text
    node.hidden = false
  }
  function clearBanner() { el('banner').hidden = true }

  // ---------------------------------------------------------------- 空状态
  function setEmpty(show) { el('empty').hidden = !show }

  // ---------------------------------------------------------------- 导入
  function openImport() {
    const area = h('textarea', {
      class: 'textarea',
      placeholder: 'SMILES / 中文名 / 英文名 / CAS / InChI / molblock 都可以，例如 aspirin 或 CC(=O)Oc1ccccc1C(=O)O',
      rows: 4,
    })
    const note = h('div', { class: 'hint', text: '名字走本地词典 + OPSIN；CAS 号支持有限，认不出时会明确说。' })
    const body = h('div', {},
      h('div', { class: 'field' }, h('label', { text: '粘贴或输入结构' }), area, note),
      h('div', { class: 'chip-row', style: { marginBottom: '10px' } },
        ...EXAMPLES.map((example) => h('button', {
          class: 'ex-chip', text: example.label,
          onclick: () => { area.value = example.source; area.focus() },
        }))),
      h('div', { class: 'grid2' },
        h('button', { class: 'btn', html: icon('file') + '<span>打开文件</span>', onclick: () => { closeSheet(); app.openFile() } }),
        h('button', { class: 'btn', html: icon('image') + '<span>识别图片</span>', onclick: () => { closeSheet(); app.pickImage() } })),
      h('div', { class: 'hint', text: '也可以直接把 .mol / .sdf / 图片拖到画布上。' }))
    const dialog = sheet({
      title: '导入结构',
      sub: '粘进去，或者从文件/图片来',
      body,
      footer: [
        { label: '取消', onClick: (close) => close() },
        {
          label: '载入',
          primary: true,
          onClick: async (close) => {
            const text = area.value.trim()
            if (!text) { toast('先粘一个结构进来', 'warn'); area.focus(); return }
            close()
            app.importSource(text, '')
          },
        },
      ],
    })
    setTimeout(() => area.focus(), 30)
    return dialog
  }

  // ---------------------------------------------------------------- 分析
  const PROP_LABELS = [
    ['formula', '分子式'], ['mw', '分子量'], ['exact_mass', '精确质量'],
    ['logp', 'logP'], ['tpsa', 'TPSA'], ['hbd', '氢键给体'], ['hba', '氢键受体'],
    ['rings', '环数'], ['qed', 'QED'], ['charge', '总电荷'], ['stereocenters', '手性中心'],
  ]

  function propRows(data) {
    const rows = []
    for (const [key, label] of PROP_LABELS) {
      const value = data[key]
      if (value === undefined || value === null) continue
      rows.push(h('dt', { text: label }), h('dd', { text: String(value) }))
    }
    if (data.smiles) rows.push(h('dt', { text: 'SMILES' }), h('dd', { class: 'mono', text: data.smiles }))
    if (data.inchikey) rows.push(h('dt', { text: 'InChIKey' }), h('dd', { class: 'mono', text: data.inchikey }))
    return h('dl', { class: 'kv' }, ...rows)
  }

  function findingList(findings) {
    if (!findings || !findings.length) {
      return h('div', { class: 'empty-hint', text: '结构没发现问题（价键、芳香性、电荷都正常）。' })
    }
    return h('div', { class: 'findings' },
      ...findings.map((finding) => h('div', { class: 'finding', dataset: { sev: finding.severity || 'info' } },
        h('span', { class: 'fdot' }),
        h('div', {},
          h('b', { text: finding.message || finding.code || '问题' }),
          finding.hint ? h('small', { text: finding.hint }) : null))))
  }

  async function openAnalyze() {
    const box = h('div', {},
      h('div', { class: 'sec-title', text: '性质' }),
      h('div', { class: 'empty-hint', text: '正在问引擎…' }))
    const dialog = sheet({ title: '分析', sub: '性质、体检、名字都来自本机 RDKit', body: box })
    const data = await app.analyzeNow()
    box.innerHTML = ''
    if (!data) {
      box.appendChild(h('div', { class: 'empty-hint', text: '还没有结构可分析。先放一个分子进来。' }))
      return dialog
    }
    box.appendChild(h('div', { class: 'card' }, propRows(data)))
    box.appendChild(h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '体检' }))
    box.appendChild(findingList(data.findings))
    if (data.names && (data.names.chinese || data.names.english || data.names.system)) {
      box.appendChild(h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '名字' }))
      const rows = []
      const names = data.names
      if (names.chinese) rows.push(h('dt', { text: '中文' }), h('dd', { text: Array.isArray(names.chinese) ? names.chinese.join('、') : names.chinese }))
      if (names.english) rows.push(h('dt', { text: '英文' }), h('dd', { text: Array.isArray(names.english) ? names.english.join(', ') : names.english }))
      if (names.system) rows.push(h('dt', { text: '系统名' }), h('dd', { class: 'mono', text: names.system }))
      box.appendChild(h('div', { class: 'card' }, h('dl', { class: 'kv' }, ...rows)))
    }
    box.appendChild(h('div', { class: 'hint', text: '点「发送到对话」，agent 就能用这些数字继续往下算。' }))
    return dialog
  }

  // ---------------------------------------------------------------- 导出
  function openExport() {
    const state = { widthMm: Number(localStorage.getItem('dsh-chem-width') || 85), dpi: 300, format: 'png' }
    const preview = h('div', { class: 'empty-hint', text: '还没有出图。选好参数点「生成图片」。' })
    const meta = h('div', { class: 'hint' })

    const seg = (name, options, value, onChange) => {
      const box = h('div', { class: 'seg' })
      for (const option of options) {
        const button = h('button', {
          text: option.label, dataset: { active: option.value === value ? '1' : '0' },
          onclick: () => {
            for (const child of box.children) child.dataset.active = '0'
            button.dataset.active = '1'
            onChange(option.value)
          },
        })
        box.appendChild(button)
      }
      void name
      return box
    }

    const body = h('div', {},
      h('div', { class: 'sec-title', text: '图片（矢量出图，投稿可用）' }),
      h('div', { class: 'card' },
        h('div', { class: 'row' },
          h('span', { class: 'row-label', text: '宽度' }),
          seg('width', [60, 85, 120, 170].map((w) => ({ label: w + ' mm', value: w })), state.widthMm, (value) => {
            state.widthMm = value
            localStorage.setItem('dsh-chem-width', String(value))
          })),
        h('div', { class: 'row' },
          h('span', { class: 'row-label', text: '分辨率' }),
          seg('dpi', [300, 600, 1200].map((d) => ({ label: d, value: d })), state.dpi, (value) => { state.dpi = value })),
        h('div', { class: 'row' },
          h('span', { class: 'row-label', text: '格式' }),
          seg('format', [
            { label: 'PNG', value: 'png' }, { label: 'PDF', value: 'pdf' },
            { label: 'SVG', value: 'svg' }, { label: 'TIFF', value: 'tif' },
          ], state.format, (value) => { state.format = value })),
        h('div', { class: 'row', style: { borderBottom: '0', paddingTop: '8px' } },
          h('button', {
            class: 'btn btn-primary', html: icon('export') + '<span>生成图片</span>',
            onclick: async (event) => {
              event.target.closest('button').disabled = true
              preview.textContent = '正在出图…'
              const result = await app.exportImage({ widthMm: state.widthMm, dpi: state.dpi, format: state.format })
              event.target.closest('button').disabled = false
              if (!result) { preview.textContent = '出图失败，看下面的错误提示。'; return }
              preview.innerHTML = ''
              if (result.url) {
                preview.appendChild(h('div', { class: 'card', style: { padding: '6px', textAlign: 'center' } },
                  h('img', { src: result.url, alt: '预览', style: { maxWidth: '100%', maxHeight: '220px', display: 'block', margin: '0 auto', background: '#fff' } })))
              }
              meta.textContent = result.note || ''
              if (result.bytes) {
                preview.appendChild(h('div', { class: 'chip-row', style: { marginTop: '8px' } },
                  h('button', {
                    class: 'btn btn-primary', html: icon('download') + '<span>保存到…</span>',
                    onclick: () => app.saveRendered(),
                  }),
                  h('button', {
                    class: 'btn', html: icon('send') + '<span>发送到对话</span>',
                    onclick: () => app.send(),
                  })))
              }
            },
          })),
        meta, preview),
      h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '文件' }),
      h('div', { class: 'card' },
        h('div', { class: 'grid3' },
          ...[['mol', '.mol'], ['cdxml', '.cdxml'], ['sdf', '.sdf'], ['smiles', '.smi'], ['inchi', '.inchi']].map(([ext, label]) =>
            h('button', { class: 'btn', text: label, onclick: () => app.exportFile(ext) }))),
        h('div', { class: 'hint', text: '.mol / .cdxml 能再拖回来继续改；.cdxml 是 ChemDraw 通用交换格式。' })),
      h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '复制' }),
      h('div', { class: 'card' },
        h('div', { class: 'grid2' },
          h('button', { class: 'btn', text: 'SMILES', onclick: () => app.copy('smiles') }),
          h('button', { class: 'btn', text: 'molblock', onclick: () => app.copy('mol') }),
          h('button', { class: 'btn', text: 'InChIKey', onclick: () => app.copy('inchikey') }),
          h('button', { class: 'btn', text: '分子式', onclick: () => app.copy('formula') }))))
    return sheet({ title: '导出', sub: '图片按物理宽度出图，文件是标准格式', body })
  }

  // ---------------------------------------------------------------- 功能地图
  function openAll() {
    const list = h('div', {})
    const search = h('input', { class: 'input fn-search', placeholder: '找功能：命名 / 3D / 历史 / 体检…' })
    const items = app.featureList()
    const render = (query) => {
      list.innerHTML = ''
      const q = (query || '').trim().toLowerCase()
      const groups = new Map()
      for (const item of items) {
        if (q && !(item.name + ' ' + item.desc + ' ' + (item.keys || []).join(' ')).toLowerCase().includes(q)) continue
        if (!groups.has(item.group)) groups.set(item.group, [])
        groups.get(item.group).push(item)
      }
      if (!groups.size) {
        list.appendChild(h('div', { class: 'empty-hint', text: '没有匹配的功能。' }))
        return
      }
      for (const [group, groupItems] of groups) {
        const box = h('div', { class: 'sheet-group' }, h('h3', { text: group }))
        for (const item of groupItems) {
          box.appendChild(h('button', {
            class: 'fn-item',
            onclick: () => { closeSheet(); item.run() },
          },
            h('span', { class: 'fn-ico', html: icon(item.icon) }),
            h('span', { class: 'fn-text' },
              h('span', { class: 'fn-name', text: item.name }),
              h('span', { class: 'fn-desc', text: item.desc })),
            item.key ? h('span', { class: 'fn-key', text: item.key }) : null))
        }
        list.appendChild(box)
      }
    }
    search.addEventListener('input', () => render(search.value))
    render('')
    return sheet({
      title: '所有功能',
      sub: '按中文名找，Ctrl+K 随时打开',
      body: h('div', {}, search, list),
      autofocus: true,
    })
  }

  // ---------------------------------------------------------------- 编辑历史
  // 时间轴：一条线列出每一步，点哪一步就跳到哪一步。
  // 和下面 openHistory（服务端 autosave 版本）是两回事：这里只有当前这一轮编辑。
  function openTimeline() {
    const body = h('div', {})

    const relTime = (ts) => {
      const delta = Math.max(0, Date.now() - (Number(ts) || 0))
      if (delta < 5000) return '刚刚'
      if (delta < 60000) return Math.round(delta / 1000) + ' 秒前'
      if (delta < 3600000) return Math.round(delta / 60000) + ' 分钟前'
      return Math.round(delta / 3600000) + ' 小时前'
    }

    const render = () => {
      const info = app.timelineInfo()
      body.innerHTML = ''
      body.appendChild(h('div', { class: 'tl-head' },
        h('span', { class: 'tl-count', text: '第 ' + (info.cursor + 1) + ' / ' + info.length + ' 步' }),
        h('span', { class: 'tl-hint', text: '点任意一步直接跳过去' })))

      const list = h('div', { class: 'tl-list' })
      // 最新在上：打开就看到刚才那几步，跟大多数编辑器的 undo 列表一致。
      for (let i = info.steps.length - 1; i >= 0; i -= 1) {
        const step = info.steps[i]
        list.appendChild(h('button', {
          class: 'tl-step',
          dataset: { current: step.current ? '1' : '0', future: step.future ? '1' : '0' },
          title: step.future ? '这一步在「未来」，点了等于重做回去' : '点一下跳到这一步',
          onclick: () => { app.jumpTo(step.index); render() },
        },
          h('span', { class: 'tl-dot' }),
          h('span', { class: 'tl-label', text: step.label }),
          h('span', { class: 'tl-time', text: relTime(step.at) })))
      }
      body.appendChild(list)

      const nav = h('div', { class: 'tl-nav' })
      nav.appendChild(h('button', {
        class: 'btn btn-sm', text: '◀ 上一步', disabled: info.cursor <= 0,
        onclick: () => { app.undo(); render() },
      }))
      nav.appendChild(h('button', {
        class: 'btn btn-sm', text: '下一步 ▶', disabled: info.cursor >= info.length - 1,
        onclick: () => { app.redo(); render() },
      }))
      nav.appendChild(h('button', {
        class: 'btn btn-sm', text: '回到最新', disabled: info.cursor >= info.length - 1,
        onclick: () => { app.jumpTo(info.length - 1); render() },
      }))
      body.appendChild(nav)
    }

    render()
    sheet({
      title: '编辑历史',
      sub: '快进快退：不该做的退回去，退多了再往下走',
      body,
      footer: [{ label: '完成', primary: true, onClick: (close) => close() }],
    })
  }

  // ---------------------------------------------------------------- 历史
  async function openHistory() {
    const body = h('div', {}, h('div', { class: 'empty-hint', text: '正在读历史…' }))
    sheet({ title: '历史版本', sub: '每一版都存着，可以整版退回去', body })
    const items = await app.loadHistory()
    body.innerHTML = ''
    if (!items.length) {
      body.appendChild(h('div', { class: 'empty-hint', text: '还没有历史版本。画几步之后再来看。' }))
      return
    }
    for (const item of items) {
      body.appendChild(h('div', { class: 'row' },
        h('span', { class: 'row-label' },
          '第 ' + item.rev + ' 版',
          h('small', { text: (item.archivedAt || '').replace('T', ' ').slice(0, 19) + ' · ' + item.molecules + ' 个结构 / ' + item.atoms + ' 原子' })),
        h('button', { class: 'btn btn-sm', text: '恢复', onclick: () => app.restoreHistory(item.rev) })))
    }
  }

  // ---------------------------------------------------------------- 产物墙
  async function openArtifacts() {
    const grid = h('div', { class: 'gallery' }, h('div', { class: 'empty-hint', text: '正在读产物…' }))
    const body = h('div', {}, grid, h('div', { class: 'hint', text: 'agent 画完的图会自动出现在这里；点一张可以识别回结构。' }))
    sheet({ title: '产物', sub: 'agent 与面板共用一个产物目录', body })
    const listed = await app.loadArtifacts()
    grid.innerHTML = ''
    if (!listed.length) {
      grid.appendChild(h('div', { class: 'empty-hint', text: '还没有产物。让 agent 画一张，或者自己导出一张图。' }))
      return
    }
    for (const item of listed) {
      const isImage = /\.(png|jpe?g|svg)$/i.test(item.name)
      grid.appendChild(h('button', {
        class: 'shot',
        title: item.task + ' / ' + item.name,
        onclick: () => { closeSheet(); app.useArtifact(item) },
      }, isImage
        ? h('img', { src: app.artifactURL(item), alt: item.name })
        : h('div', { class: 'shot-file', text: item.name })))
    }
  }

  // ---------------------------------------------------------------- 计算
  function openCompute() {
    const base = app.bridgeBase()
    const box = h('div', { style: { height: '58vh', minHeight: '320px' } })
    if (!S.capabilities || !S.capabilities.qchem) {
      box.appendChild(h('div', { class: 'empty-hint', text: '这台机器上没有找到能量计算服务（qchem）。安装插件时它会被复制到 %LOCALAPPDATA%\\dsh-chem\\qchem-root。' }))
    } else if (!base) {
      box.appendChild(h('div', { class: 'empty-hint', text: '本地服务没响应，先看「诊断」。' }))
    } else {
      box.appendChild(h('iframe', {
        src: base + '/qchem/?embed=1',
        style: { width: '100%', height: '100%', border: '0', borderRadius: '10px', background: '#fff' },
        title: '能量计算',
      }))
    }
    return sheet({ title: '能量计算', sub: '独立的 Python 服务，首次打开要等 1–2 秒', body: box })
  }

  // ---------------------------------------------------------------- 3D
  // 面板没有 WebGL，也不需要：正交投影 + 拖拽旋转已经够看清构象。
  function open3D(data) {
    const poses = (data.conformers && data.conformers.length)
      ? data.conformers.map((item) => item.atoms)
      : [data.atoms || []]
    let poseIndex = 0
    let atoms = (poses[0] || []).map((a) => ({ ...a }))
    if (!atoms.length) { toast('没拿到 3D 坐标', 'err'); return null }

    const bonds = data.bonds || []
    const view = { rx: -0.38, ry: 0.62 }
    const canvas = h('canvas', {
      width: 660, height: 480,
      style: { width: '100%', height: '300px', display: 'block', borderRadius: '10px', background: '#0b0d10' },
    })
    const ctx = canvas.getContext('2d')

    let center = { x: 0, y: 0, z: 0 }
    let radius = 1
    function computeCenter() {
      center = atoms.reduce((acc, a) => ({ x: acc.x + a.x, y: acc.y + a.y, z: acc.z + a.z }), { x: 0, y: 0, z: 0 })
      center = { x: center.x / atoms.length, y: center.y / atoms.length, z: center.z / atoms.length }
      radius = Math.max(1, ...atoms.map((a) => Math.hypot(a.x - center.x, a.y - center.y, a.z - center.z)))
    }
    computeCenter()

    function project(atom) {
      const cosX = Math.cos(view.rx); const sinX = Math.sin(view.rx)
      const cosY = Math.cos(view.ry); const sinY = Math.sin(view.ry)
      const x = atom.x - center.x
      const y = atom.y - center.y
      const z = atom.z - center.z
      const x1 = x * cosY + z * sinY
      const z1 = -x * sinY + z * cosY
      const y1 = y * cosX - z1 * sinX
      const z2 = y * sinX + z1 * cosX
      const scale = (Math.min(canvas.width, canvas.height) * 0.4) / radius
      return { x: x1 * scale + canvas.width / 2, y: y1 * scale + canvas.height / 2, z: z2 }
    }

    const COLORS = { C: '#cfd3d6', N: '#6fb2ff', O: '#f25a5a', S: '#f0b429', P: '#f59e0b',
      F: '#4ed17e', Cl: '#4ed17e', Br: '#4ed17e', I: '#4ed17e', B: '#e79ac0' }

    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      const points = atoms.map(project)
      const order = bonds.map((b) => ({ b, z: (points[b.a].z + points[b.b].z) / 2 }))
        .sort((m, n) => m.z - n.z)
      for (const item of order) {
        const p1 = points[item.b.a]; const p2 = points[item.b.b]
        if (!p1 || !p2) continue
        const depth = (p1.z + p2.z) / 2
        const alpha = 0.35 + 0.65 * ((depth / radius) + 1) / 2
        ctx.strokeStyle = 'rgba(207,211,214,' + Math.min(1, Math.max(0.18, alpha)).toFixed(3) + ')'
        ctx.lineWidth = item.b.order === 2 ? 3.2 : 2.2
        ctx.beginPath()
        ctx.moveTo(p1.x, p1.y)
        ctx.lineTo(p2.x, p2.y)
        ctx.stroke()
      }
      const atomOrder = atoms.map((a, index) => ({ a, index, p: points[index] }))
        .sort((m, n) => n.p.z - m.p.z)
      for (const item of atomOrder) {
        const alpha = 0.5 + 0.5 * ((item.p.z / radius) + 1) / 2
        const color = COLORS[item.a.el] || '#b0a8ff'
        ctx.globalAlpha = Math.min(1, Math.max(0.35, alpha))
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.arc(item.p.x, item.p.y, item.a.el === 'H' ? 5.5 : 8.5, 0, Math.PI * 2)
        ctx.fill()
        ctx.globalAlpha = 1
        if (item.a.el !== 'C' && item.a.el !== 'H') {
          ctx.fillStyle = '#0b0d10'
          ctx.font = '600 10px "Segoe UI", sans-serif'
          ctx.textAlign = 'center'
          ctx.textBaseline = 'middle'
          ctx.fillText(item.a.el, item.p.x, item.p.y)
        }
      }
    }

    let dragging = null
    canvas.addEventListener('pointerdown', (event) => {
      dragging = { x: event.clientX, y: event.clientY, rx: view.rx, ry: view.ry }
      canvas.setPointerCapture(event.pointerId)
    })
    canvas.addEventListener('pointermove', (event) => {
      if (!dragging) return
      view.ry = dragging.ry + (event.clientX - dragging.x) * 0.012
      view.rx = dragging.rx + (event.clientY - dragging.y) * 0.012
      draw()
    })
    canvas.addEventListener('pointerup', (event) => {
      dragging = null
      try { canvas.releasePointerCapture(event.pointerId) } catch (error) { /* 已释放 */ }
    })

    const energy = data.energy
    const poseRows = h('div', {})
    function renderPoses() {
      poseRows.innerHTML = ''
      const list = data.conformers || []
      if (list.length <= 1) return
      for (const item of list) {
        const active = item.rank - 1 === poseIndex
        poseRows.appendChild(h('button', {
          class: 'row', style: { width: '100%', textAlign: 'left', background: 'transparent', borderBottom: '.5px solid var(--line)' },
          onclick: () => {
            poseIndex = item.rank - 1
            atoms = (poses[poseIndex] || []).map((a) => ({ ...a }))
            computeCenter()
            draw()
            renderPoses()
          },
        },
          h('span', { class: 'row-label', text: '构象 ' + item.rank + (active ? ' · 正在看' : '') }),
          h('span', { class: 'row-value', text: item.energy === null || item.energy === undefined ? '—' : item.energy.toFixed(2) + ' kcal/mol' })))
      }
    }
    renderPoses()
    requestAnimationFrame(draw)

    const body = h('div', {},
      h('div', { class: 'card', style: { padding: '6px' } }, canvas),
      h('div', { class: 'hint', text: '拖动画布旋转。构象由 ETKDGv3 生成、MMFF94 优化' + (energy === null || energy === undefined ? '' : '，最低能量 ' + energy.toFixed(2) + ' kcal/mol') + '。' }),
      poseRows,
      h('div', { class: 'chip-row', style: { marginTop: '12px' } },
        h('button', {
          class: 'btn', html: icon('download') + '<span>存 .xyz</span>',
          onclick: () => saveAs('conformer.xyz', 'chemical/x-xyz', data.xyz || ''),
        }),
        h('button', {
          class: 'btn', html: icon('download') + '<span>存 .mol</span>',
          onclick: () => saveAs('conformer.mol', 'chemical/x-mdl-molfile', data.mol || ''),
        })),
      h('div', { class: 'hint', text: '要把它放进对话里继续算，用「发送到对话」即可；3D 坐标不写回二维画布。' }))
    return sheet({ title: '3D 构象', sub: (data.count || atoms.length) + ' 个原子 · 可旋转查看', body })
  }

  async function saveAs(name, mime, text) {
    if (!text) { toast('没有内容可存', 'err'); return }
    const { saveBytes } = await import('./api.js')
    const bytes = new TextEncoder().encode(text)
    const result = await saveBytes(name, mime, bytes)
    if (result && result.ok) toast(result.fallback ? '已下载到「下载」文件夹' : '已保存：' + result.name, 'ok')
    else if (result && result.cancelled) toast('已取消', 'info')
  }

  // ---------------------------------------------------------------- 关于
  function openAbout() {
    const body = h('div', {},
      h('div', { class: 'card' },
        h('dl', { class: 'kv' },
          h('dt', { text: '引擎' }), h('dd', { text: S.engineOk ? '就绪' : '不可用' }),
          h('dt', { text: 'RDKit' }), h('dd', { text: (S.packages && S.packages.rdkit) || '—' }),
          h('dt', { text: 'OCR' }), h('dd', { text: S.capabilities ? ({ full: '就绪', partial: '部分可用', none: '没有安装' }[S.capabilities.ocr] || '—') : '—' }),
          h('dt', { text: '桥' }), h('dd', { class: 'mono', text: app.bridgeBase() || '没连上' }))),
      h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '快捷键' }),
      h('div', { class: 'card' }, h('dl', { class: 'kv' },
        ...SHORTCUTS.flatMap(([key, desc]) => [h('dt', { text: desc }), h('dd', { class: 'mono', text: key })]))),
      h('div', { class: 'hint', text: '面板与对话共用同一个引擎和同一张画布：这里画的，agent 用 chem_workspace 能直接读到。' }))
    return sheet({ title: '关于', sub: 'dsh-chem · 化学面板', body })
  }

  // ---------------------------------------------------------------- 菜单
  function openMenu(anchor) {
    const entry = (name, desc, iconName, run) => h('button', {
      class: 'fn-item',
      onclick: () => { closePopover(); run() },
    }, h('span', { class: 'fn-ico', html: icon(iconName) }),
    h('span', { class: 'fn-text' },
      h('span', { class: 'fn-name', text: name }),
      h('span', { class: 'fn-desc', text: desc })))
    const content = h('div', { style: { width: '216px' } },
      entry('全屏打开', '整块屏幕作图，窄栏里放不下的都在', 'fit', () => app.popout()),
      entry('编辑历史', '快进快退，可跳到任意一步', 'history', openTimeline),
      entry('历史版本', 'autosave 存下来的版本', 'refresh', openHistory),
      entry('产物', 'agent 画的图与文件', 'image', openArtifacts),
      entry('能量计算', '构象与单点能（qchem）', 'compute', openCompute),
      entry('帮助与快捷键', '看一眼就会用', 'help', openAbout),
      h('div', { style: { height: '.5px', background: 'var(--line)', margin: '4px 2px' } }),
      entry('清空画布', '连同标签一起清掉（可撤销）', 'trash', () => app.clearAll()),
      entry('刷新连接', '重连本地服务并重读画布', 'refresh', () => app.reconnect()))
    popover(anchor, content)
  }

  // ---------------------------------------------------------------- 原子编辑器
  // 双击原子（或右键）打开。这里是"这个原子到底是什么"的完整答案：元素、电荷、
  // 显式氢、成键数、价。改元素是网格点选，不跳页、不关窗，改完接着改下一个。
  function openAtomEditor(atomId) {
    try {
      buildAtomEditor(atomId)
    } catch (error) {
      // 面板打不开时不能什么都不发生 —— 那是这一版最该消灭的失败模式。
      console.error('[dsh-chem] 原子面板', error)
      toast('原子面板打不开：' + ((error && error.message) || error), 'err')
    }
  }

  function buildAtomEditor(atomId) {
    const info = () => app.atomInfo(atomId)
    if (!info()) { toast('这个原子已经没了', 'warn'); return }

    const head = h('div', { class: 'atom-head' })
    const facts = h('div', { class: 'atom-facts' })
    const quick = h('div', { class: 'el-tiles' })
    const tiles = h('div', { class: 'el-groups' })
    const search = h('input', {
      class: 'input', autocomplete: 'off', spellcheck: 'false',
      placeholder: '找元素：N、氮、7',
    })
    const chargeRow = h('div', { class: 'seg' })
    const hRow = h('div', { class: 'seg' })

    let current = info().atom.el

    const redraw = () => {
      const next = info()
      if (!next) return
      const { atom } = next
      current = atom.el

      head.innerHTML = ''
      head.appendChild(h('div', {
        class: 'atom-badge',
        style: { '--el-c': elColor(atom.el, S.theme !== 'light') },
      },
      h('span', { class: 'atom-badge-sym', text: atom.el }),
      elLabel(atom.el) !== atom.el ? h('span', { class: 'atom-badge-zh', text: elLabel(atom.el) }) : null))

      facts.innerHTML = ''
      const fact = (label, value) => facts.appendChild(h('div', { class: 'atom-fact' },
        h('span', { class: 'atom-fact-k', text: label }),
        h('span', { class: 'atom-fact-v', text: value })))
      fact('成键', next.degree + ' 根' + (next.order !== next.degree ? '（键级和 ' + next.order + '）' : ''))
      fact('价', next.valence || '—')
      fact('隐式 H', atom.h === null || atom.h === undefined ? String(next.h) + ' · 自动' : String(next.h) + ' · 已定')
      fact('电荷', atom.charge ? (atom.charge > 0 ? '+' : '') + atom.charge : '0')
      if (atom.isotope) fact('同位素', String(atom.isotope))

      for (const tile of quick.querySelectorAll('.el-tile')) {
        tile.dataset.active = tile.dataset.sym === current ? '1' : '0'
      }
      for (const tile of tiles.querySelectorAll('.el-tile')) {
        tile.dataset.active = tile.dataset.sym === current ? '1' : '0'
      }

      chargeRow.innerHTML = ''
      for (const value of [-2, -1, 0, 1, 2]) {
        chargeRow.appendChild(h('button', {
          text: value > 0 ? '+' + value : String(value),
          dataset: { active: (atom.charge || 0) === value ? '1' : '0' },
          onclick: () => { app.setAtomCharge(atomId, value); redraw() },
        }))
      }
      hRow.innerHTML = ''
      for (const value of [null, 0, 1, 2, 3, 4]) {
        hRow.appendChild(h('button', {
          text: value === null ? '自动' : String(value),
          dataset: { active: (atom.h === null || atom.h === undefined)
            ? (value === null ? '1' : '0')
            : (atom.h === value ? '1' : '0') },
          onclick: () => { app.setAtomH(atomId, value); redraw() },
        }))
      }
    }

    const pick = (sym) => { app.setAtomElement(atomId, sym); redraw() }

    for (const sym of COMMON_ELEMENTS) {
      const element = EL_BY_SYM.get(sym)
      if (element) quick.appendChild(elTile(element, pick, current))
    }

    const build = (groups) => {
      tiles.innerHTML = ''
      let shown = 0
      for (const group of groups) {
        const box = h('div', { class: 'el-tiles' })
        for (const sym of group.syms) {
          const element = EL_BY_SYM.get(sym)
          if (!element) continue
          shown += 1
          box.appendChild(elTile(element, pick, current))
        }
        if (!box.childElementCount) continue
        tiles.appendChild(h('div', { class: 'el-group-title', text: group.label }))
        tiles.appendChild(box)
      }
      if (!shown) tiles.appendChild(h('div', { class: 'empty-hint', text: '没有匹配的元素' }))
    }
    build(ELEMENT_GROUPS)

    search.addEventListener('input', () => {
      const query = search.value.trim()
      if (!query) { build(ELEMENT_GROUPS); redraw(); return }
      const hits = findElements(query)
      build([{ id: 'hit', label: hits.length ? '匹配 ' + hits.length + ' 个' : '没找到', syms: hits.map((e) => e.sym) }])
      redraw()
    })
    search.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return
      const hit = findElements(search.value)[0]
      if (hit) { pick(hit.sym); search.value = ''; build(ELEMENT_GROUPS) }
    })

    redraw()

    sheet({
      title: '原子',
      sub: '改哪一项都立刻生效；连续点可以一路改下去',
      body: h('div', {},
        head,
        facts,
        h('div', { class: 'atom-sec', text: '常用元素' }),
        quick,
        h('div', { class: 'atom-sec', text: '电荷' }),
        chargeRow,
        h('div', { class: 'atom-sec', text: '氢原子数（不写就是自动）' }),
        hRow,
        // 118 个元素的完整网格默认收起：常用那 12 个已经覆盖了绝大多数场合，
        // 全部摊开会把面板顶到需要滚两屏。
        h('details', { class: 'atom-more' },
          h('summary', { text: '换成别的元素（共 118 个）' }),
          h('div', { class: 'el-search', style: { marginTop: '8px' } }, search),
          tiles)),
      footer: [
        {
          label: '删除这个原子',
          danger: true,
          onClick: (close) => { app.deleteAtom(atomId); close() },
        },
        { label: '完成', primary: true, onClick: (close) => close() },
      ],
    })
  }

  // ---------------------------------------------------------------- 选中摘要
  // 这张卡片以前每次选中都浮在画布底部 —— 在 381 px 的面板里直接压掉四分之一
  // 画布，用户的原话是「有用但是很碍事」。现在选中只在顶栏那行副标题里说明
  // （由 main.js 的 summary 写入），要编辑就点那一行、双击原子、或者右键。
  function syncAtomCard() {
    const card = el('atom-card')
    if (card && !card.hidden) { card.hidden = true; card.innerHTML = '' }
  }

  function openBondPopover(bondId, anchor) {
    const bond = S.doc.bonds.find((b) => b.id === bondId)
    if (!bond) return
    const choices = [
      { label: '单键', order: 1, stereo: 0 },
      { label: '双键', order: 2, stereo: 0 },
      { label: '三键', order: 3, stereo: 0 },
      { label: '楔形', order: 1, stereo: 1 },
      { label: '虚线', order: 1, stereo: 6 },
    ]
    const box = h('div', { class: 'chip-row', style: { maxWidth: '220px' } })
    for (const choice of choices) {
      const active = bond.order === choice.order && (bond.stereo || 0) === choice.stereo
      box.appendChild(h('button', {
        class: 'btn btn-sm', text: choice.label,
        style: active ? { borderColor: 'var(--accent)', color: 'var(--accent)' } : {},
        onclick: () => { app.setBond(choice); closePopover() },
      }))
    }
    popover(anchor, h('div', {},
      h('div', { class: 'pop-title', text: '键型' }),
      box,
      h('div', { class: 'pop-row' },
        h('button', {
          class: 'btn btn-sm btn-danger', text: '删除这根键',
          onclick: () => { app.deleteBond(bondId); closePopover() },
        }))))
  }

  // ---------------------------------------------------------------- 文字气泡
  function editText(id, worldPoint, onDone) {
    const existing = id ? (S.doc.texts || []).find((t) => t.id === id) : null
    const input = h('input', { class: 'input', value: existing ? existing.text : '', placeholder: '标签文字' })
    const anchor = { x: worldPoint.x * S.view.k + S.view.x, y: worldPoint.y * S.view.k + S.view.y }
    popover(anchor, h('div', {},
      h('div', { class: 'pop-title', text: existing ? '改标签' : '新标签' }),
      input,
      h('div', { class: 'pop-row' },
        h('button', {
          class: 'btn btn-sm btn-primary', text: '确定',
          onclick: () => { app.commitText(id, input.value, worldPoint); closePopover() },
        }),
        existing ? h('button', {
          class: 'btn btn-sm btn-danger', text: '删除',
          onclick: () => { app.deleteText(id); closePopover() },
        }) : null)))
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') { app.commitText(id, input.value, worldPoint); closePopover() }
      if (event.key === 'Escape') closePopover()
    })
    setTimeout(() => input.focus(), 20)
    void onDone
  }

  // ---------------------------------------------------------------- 检查器列
  function renderInspector(data) {
    const box = el('inspector')
    box.innerHTML = ''
    const title = h('div', { class: 'sec-title', text: '结构信息' })
    box.appendChild(title)
    if (!data) {
      box.appendChild(h('div', { class: 'empty-hint', text: '还没放结构。' }))
      return
    }
    box.appendChild(h('div', { class: 'card' }, propRows(data)))
    if (data.findings && data.findings.length) {
      box.appendChild(h('div', { class: 'sec-title', style: { marginTop: '12px' }, text: '需要注意' }))
      box.appendChild(findingList(data.findings.slice(0, 4)))
    }
    const actions = h('div', { class: 'chip-row', style: { marginTop: '12px' } })
    actions.appendChild(h('button', { class: 'btn', text: '复制 SMILES', onclick: () => app.copy('smiles') }))
    actions.appendChild(h('button', { class: 'btn', text: '重新体检', onclick: () => app.refreshAnalysis(true) }))
    box.appendChild(actions)
  }

  // ---------------------------------------------------------------- 键盘
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (openPop) { closePopover(); return }
      if (openSheet) { closeSheet(); return }
      if (S.sel.size || S.selBonds.size) { S.sel.clear(); S.selBonds.clear(); app.selection() }
    }
  })

  function confirm(text) {
    return new Promise((resolve) => {
      const dialog = sheet({
        title: '确认',
        body: h('div', { class: 'hint', text }),
        footer: [
          { label: '取消', onClick: (close) => { close(); resolve(false) } },
          { label: '确定', primary: true, onClick: (close) => { close(); resolve(true) } },
        ],
      })
      void dialog
    })
  }

  return {
    toast, sheet, closeSheet, popover, closePopover, confirm,
    mountChrome, setSummary, setActiveTool, setToolOptions, openAction,
    busy, idle, banner, clearBanner, setEmpty,
    openImport, openAnalyze, openExport, openAll, openHistory, openTimeline, openArtifacts,
    openCompute, openAbout, openMenu, open3D,
    openAtomEditor, syncAtomCard, openElementSheet, openBondPopover, editText,
    renderInspector, propRows, findingList,
    copyText,
  }
}

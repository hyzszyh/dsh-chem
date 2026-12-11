// 面板控制器：状态、生命周期、动作。
// 界面在 ui.js，交互在 tools.js，化学在宿主那半；这里只做连接。

import {
  api, discover, reasonOf, saveBytes, base64ToBytes, copyText, fallbackDownload, BridgeError,
} from './api.js'
import * as M from './model.js'
import { render, figureSVG, fitView, buildPaint, toScreen } from './render.js'
import { initTools } from './tools.js'
import { createUI } from './ui.js'
import { RINGS, ringGeometry, elLabel } from './data.js'

const S = {
  doc: M.emptyDoc(),
  view: { x: 0, y: 0, k: 40 },
  sel: new Set(),
  selBonds: new Set(),
  hover: null,
  ghost: null,
  tool: 'select',
  element: 'C',
  ring: 'benzene',
  rev: 0,
  labels: [],
  dirty: false,
  analysis: null,
  analysisSig: '',
  engineOk: false,
  packages: null,
  capabilities: null,
  theme: document.documentElement.dataset.theme || 'dark',
  paint: null,
  canvas: document.getElementById('canvas'),
  lastRender: null,
  schemaOk: false,
}

let UI = null
let tools = null
// 编辑历史是一条**时间轴**，不是"过去栈 + 未来栈"：只有一条线才能支持
// "跳到任意一步"。每个点存该步**完成之后**的文档，cursor 指向当前停在哪一步。
// 两个栈要跳转只能靠连续 pop/push 模拟，中间态还会污染提示文案。
const TIMELINE_LIMIT = 120
let timeline = [] // [{ doc, label, at }]
let cursor = 0
let editing = false
let saveTimer = null
let saving = false
let analyzeTimer = null
let analyzeSeq = 0
let pollTimer = null
let devSig = null
const featureCache = []

const app = { S, UI: () => UI }

// ---------------------------------------------------------------- 渲染
function paint() {
  render(S.canvas, {
    doc: S.doc,
    view: S.view,
    paint: S.paint,
    selAtoms: S.sel,
    selBonds: S.selBonds,
    hover: S.hover,
    ghost: S.ghost,
    issueAtoms: issueAtomSet(),
    multiFrag: M.fragments(S.doc).length > 1,
  })
  const zoom = document.getElementById('zoom')
  if (zoom) zoom.textContent = Math.round((S.view.k / 40) * 100) + '%'
}

function issueAtomSet() {
  const set = new Set()
  const data = S.analysis
  if (data && Array.isArray(data.findings)) {
    for (const finding of data.findings) {
      if (finding.severity === 'error' || finding.severity === 'warn') {
        for (const id of finding.atoms || []) set.add(id)
      }
    }
  }
  for (const issue of M.localIssues(S.doc)) for (const id of issue.atoms) set.add(id)
  return set
}

function summary() {
  if (M.isEmpty(S.doc)) {
    // 引导只在「选择」工具下出现。切到键/环/元素却还盖着这一层，用户会以为
    // 画布点不动 —— 「从这个界面怎么进入画布」就是这么来的。
    const guide = S.tool === 'select'
    UI.setSummary('空画布', guide ? '还没放结构' : '在画布上点一下或拖一根键')
    UI.setEmpty(guide)
    return
  }
  UI.setEmpty(false)
  const parts = M.fragments(S.doc)
  const data = S.analysis
  const formula = (data && data.formula) || M.formulaOf(S.doc) || '结构'
  const names = (data && data.names) || {}
  const pick = (value) => (Array.isArray(value) ? value[0] : value) || ''
  const name = pick(names.chinese) || pick(names.english) || pick(names.trivial) || ''
  const issues = countIssues()
  const bits = []
  if (parts.length > 1) bits.push(parts.length + ' 个结构')
  else bits.push(S.doc.atoms.length + ' 原子')
  if (data && data.mw) bits.push('MW ' + data.mw)
  if (issues.total) bits.push('<span class="' + (issues.errors ? 'bad' : '') + '">' + issues.total + ' 处提示</span>')
  else bits.push('<span class="ok">没问题</span>')
  // 有选中原子时，副标题让位给"这个原子是什么"——它比结构摘要更即时，
  // 而且不占画布（卡片以前会压掉四分之一画布）。
  const hint = selectionHint()
  const sub = document.getElementById('ab-sub')
  if (hint && sub) {
    sub.dataset.pick = '1'
    sub.title = '点这里打开这个原子的完整选项'
    UI.setSummary(name ? name + ' · ' + formula : formula, hint)
    return
  }
  if (sub) {
    sub.dataset.pick = '0'
    sub.title = '点这里选结构信息'
  }
  UI.setSummary(name ? name + ' · ' + formula : formula, bits.join(' · '))
}

// 选中原子的单行摘要：符号 + 中文名、成键、价、隐式氢，有电荷才写电荷。
function selectionHint() {
  const ids = Array.from(S.sel)
  if (!ids.length || S.selBonds.size) return ''
  const atoms = ids.map((id) => S.doc.atoms.find((a) => a.id === id)).filter(Boolean)
  if (!atoms.length) return ''
  if (atoms.length > 1) return atoms.length + ' 个原子选中'
  const atom = atoms[0]
  const info = atomInfo(atom.id)
  if (!info) return ''
  const bits = [elLabel(atom.el) + ' ' + atom.el, info.degree + ' 键', '价 ' + (info.valence || '—'),
    'H ' + info.h]
  if (atom.charge) bits.push('电荷 ' + (atom.charge > 0 ? '+' : '') + atom.charge)
  return bits.join(' · ')
}

function countIssues() {
  const findings = (S.analysis && S.analysis.findings) || []
  let errors = 0
  let warns = 0
  for (const finding of findings) {
    if (finding.severity === 'error') errors += 1
    else if (finding.severity === 'warn') warns += 1
  }
  for (const issue of M.localIssues(S.doc)) errors += 1
  return { errors, warns, total: errors + warns }
}

// ---------------------------------------------------------------- 编辑事务
// timeline 为空时先放一个"起点"，否则第一次编辑没有可比较的基线。
function resetTimeline(label = '起点') {
  timeline = [{ doc: JSON.stringify(S.doc), label, at: Date.now() }]
  cursor = 0
  editing = false
  syncHistoryButtons()
}

// 撤销/重做按钮在时间轴两端置灰，不用点一下再被 toast 告知"到头了"。
function syncHistoryButtons() {
  const undoBtn = document.getElementById('undo')
  const redoBtn = document.getElementById('redo')
  if (undoBtn) undoBtn.dataset.off = cursor <= 0 ? '1' : '0'
  if (redoBtn) redoBtn.dataset.off = cursor >= timeline.length - 1 ? '1' : '0'
}

function begin() {
  if (!timeline.length) resetTimeline()
  editing = true
}

function end(label) {
  if (!editing) return
  editing = false
  const current = JSON.stringify(S.doc)
  const previous = timeline.length ? timeline[cursor].doc : current
  if (previous === current) { paint(); return }
  // 停在中间某步又继续编辑：后面的分支作废，新的接着当前游标往下长。
  if (cursor < timeline.length - 1) timeline = timeline.slice(0, cursor + 1)
  timeline.push({ doc: current, label: label || '编辑', at: Date.now() })
  if (timeline.length > TIMELINE_LIMIT) timeline.shift()
  cursor = timeline.length - 1
  afterEdit()
}

function afterEdit() {
  S.dirty = true
  paint()
  summary()
  if (UI) UI.syncAtomCard(true)
  syncHistoryButtons()
  scheduleSave()
  scheduleAnalyze()
}

// 把 cursor 指的那一步落到画布上。不写新历史，只翻页。
function applyCursor() {
  S.doc = M.normalize(JSON.parse(timeline[cursor].doc))
  S.sel.clear(); S.selBonds.clear()
  afterEdit()
}

function undo() {
  if (cursor <= 0) { UI.toast('已经是最早的一步', 'info'); return }
  cursor -= 1
  applyCursor()
  UI.toast('撤销 · ' + timeline[cursor].label, 'info')
}

function redo() {
  if (cursor >= timeline.length - 1) { UI.toast('已经是最新的一步', 'info'); return }
  cursor += 1
  applyCursor()
  UI.toast('重做 · ' + timeline[cursor].label, 'info')
}

// 跳到时间轴上的任意一步。越界的 index 直接忽略。
function jumpTo(index) {
  const target = Math.round(Number(index))
  if (!Number.isFinite(target)) return
  if (target < 0 || target >= timeline.length || target === cursor) return
  cursor = target
  applyCursor()
}

function timelineInfo() {
  return {
    cursor,
    length: timeline.length,
    steps: timeline.map((entry, index) => ({
      index,
      label: entry.label,
      at: entry.at,
      current: index === cursor,
      future: index > cursor,
    })),
  }
}

// ---------------------------------------------------------------- 保存
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => { void flushSave() }, 420)
}

async function flushSave() {
  if (saving || !S.dirty) return
  saving = true
  const attempt = async (rev, knownRev) => {
    const envelope = await api.canvasPut(S.doc, rev, { source: 'panel', labels: S.labels })
    if (envelope && envelope.ok) return { ok: true, rev: envelope.rev }
    if (envelope && envelope.conflict) return { ok: false, conflict: true, rev: envelope.rev }
    void knownRev
    return { ok: false, message: reasonOf(envelope) }
  }
  try {
    let result = await attempt(S.rev)
    if (!result.ok && result.conflict) {
      // 别人（agent）刚写过：读回最新 rev，再用"本地版本"覆盖一次。
      // 只重试一次，避免和 agent 的推送互相踩踏；仍然失败就停下并说明。
      const remote = await api.canvasGet()
      const remoteRev = (remote && remote.ok && remote.rev) || result.rev || S.rev
      if (remote && remote.ok && Array.isArray(remote.labels) && remote.labels.length) {
        S.labels = remote.labels
      }
      result = await attempt(remoteRev)
      if (result.ok) UI.toast('画布刚被更新过，已按你正在编辑的版本保存', 'warn')
    }
    if (result.ok) {
      S.rev = result.rev
      S.dirty = false
    } else if (result.message) {
      UI.banner('保存没成功：' + result.message)
    }
  } catch (error) {
    // 离线或桥断开：保持 dirty，下一次编辑再补存；不要弹一堆红条。
    S.schemaOk = false
  } finally {
    saving = false
  }
}

// ---------------------------------------------------------------- 分析
function scheduleAnalyze() {
  clearTimeout(analyzeTimer)
  analyzeTimer = setTimeout(() => { void refreshAnalysis(false) }, 700)
}

async function refreshAnalysis(force = false) {
  if (M.isEmpty(S.doc)) {
    S.analysis = null
    S.analysisSig = ''
    summary()
    UI.renderInspector(null)
    return null
  }
  const signature = M.docSignature(S.doc) + ':' + S.doc.atoms.length + ':' + S.doc.bonds.length
  if (!force && S.analysis && S.analysisSig === signature) return S.analysis
  const seq = ++analyzeSeq
  try {
    const envelope = await api.analyze(M.molblockOf(S.doc))
    if (seq !== analyzeSeq) return S.analysis
    if (envelope && envelope.ok && envelope.data) {
      S.analysis = envelope.data
      S.analysisSig = signature
      summary()
      UI.renderInspector(S.analysis)
      return S.analysis
    }
    if (envelope && !envelope.ok) {
      S.analysis = null
      S.analysisSig = signature
      const reason = reasonOf(envelope)
      if (reason) UI.banner('引擎读不出这个结构：' + reason, 'warn')
      summary()
    }
  } catch (error) {
    if (error instanceof BridgeError) UI.banner(error.message)
  }
  return S.analysis
}

async function analyzeNow() {
  if (M.isEmpty(S.doc)) return null
  const data = await refreshAnalysis(true)
  return data
}

// ---------------------------------------------------------------- 动作
async function importSource(source, kind) {
  const text = String(source || '').trim()
  if (!text) return
  UI.busy('正在解析并排版…')
  try {
    const envelope = await api.importSource(text, kind)
    if (!envelope || !envelope.ok) {
      UI.banner('没认出这个输入：' + reasonOf(envelope))
      return
    }
    const data = envelope.data || {}
    const parsed = M.parseMolblock(data.mol || '')
    if (!parsed.ok) { UI.banner('结构解析失败：' + parsed.error); return }
    M.scaleToUnitBond(parsed.doc)
    begin()
    const parts = M.fragments(parsed.doc)
    M.arrange(S.doc, parts, parts.length > 1 ? 2 : 0)
    end('导入')
    if (M.fragments(S.doc).length === 1) fitToView()
    if (Array.isArray(envelope.warnings) && envelope.warnings.length) {
      UI.toast(envelope.warnings.join('；'), 'warn')
    } else {
      const formula = data.smiles ? data.smiles : ''
      UI.toast('已加入画布' + (formula ? ' · ' + formula : ''), 'ok')
    }
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  } finally {
    UI.idle()
    paint()
    summary()
  }
}

function fitToView() {
  const rect = S.canvas.getBoundingClientRect()
  S.view = fitView(S.doc, rect.width || 360, rect.height || 300)
  paint()
}

function zoomBy(factor) {
  const rect = S.canvas.getBoundingClientRect()
  const cx = (rect.width || 360) / 2
  const cy = (rect.height || 300) / 2
  const world = { x: (cx - S.view.x) / S.view.k, y: (cy - S.view.y) / S.view.k }
  const k = Math.max(12, Math.min(180, S.view.k * factor))
  S.view = { k, x: cx - world.x * k, y: cy - world.y * k }
  paint()
}

async function openFile() {
  const input = document.getElementById('file-input')
  input.value = ''
  input.onchange = async () => {
    const file = input.files && input.files[0]
    if (file) await ingestFile(file)
  }
  input.click()
}

async function pickImage() {
  const input = document.getElementById('file-input')
  input.value = ''
  input.accept = 'image/*'
  input.onchange = async () => {
    const file = input.files && input.files[0]
    if (file) await ingestFile(file)
    input.accept = '.mol,.sdf,.cdxml,.smi,.smiles,.txt,.inchi,.png,.jpg,.jpeg,.webp,.bmp,.tif,.tiff,.json'
  }
  input.click()
}

async function ingestFile(file) {
  const name = file.name || 'file'
  const isImage = /^image\//.test(file.type || '') || /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(name)
  if (isImage) {
    const buffer = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < buffer.length; i += chunk) {
      binary += String.fromCharCode.apply(null, buffer.subarray(i, i + chunk))
    }
    await recognizeBase64(btoa(binary), name.slice(name.lastIndexOf('.')), name)
    return
  }
  const text = await file.text()
  await importSource(text, '')
}

async function recognizeBase64(base64, suffix, label) {
  UI.busy('正在识别图片（本地双引擎，约 10–60 秒）…')
  try {
    const envelope = await api.recognize({ image: base64, suffix: suffix || '.png' })
    if (!envelope || !envelope.ok) {
      UI.banner('识别失败：' + reasonOf(envelope))
      return
    }
    const data = envelope.data || {}
    const best = data.best || (Array.isArray(data.candidates) ? data.candidates[0] : null)
    if (!best || !best.smiles) {
      UI.banner('这张图没认出结构。换一张更清楚的，或者直接粘 SMILES。')
      return
    }
    const agree = best.agreement === undefined ? '' : ' · 一致度 ' + best.agreement
    UI.toast('识别到 ' + best.smiles + agree, 'ok')
    await importSource(best.smiles, 'smiles')
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  } finally {
    UI.idle()
    void label
  }
}

async function cleanLayout() {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的', 'info'); return }
  UI.busy('正在用 RDKit 重新排版…')
  try {
    const envelope = await api.layout(M.molblockOf(S.doc))
    if (!envelope || !envelope.ok) { UI.banner('排版失败：' + reasonOf(envelope)); return }
    const block = envelope.data && envelope.data.mol
    begin()
    if (!M.applyCoords(S.doc, block)) {
      const parsed = M.parseMolblock(block || '')
      if (parsed.ok) { M.scaleToUnitBond(parsed.doc); S.doc = parsed.doc } else { UI.banner('排版结果读不回画布'); return }
    }
    end('整理布局')
    fitToView()
    UI.toast('已按 RDKit 重排', 'ok')
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  } finally {
    UI.idle()
  }
}

// 侧栏 iframe 的地址可能带 ?session=，带了桥就知道该投给哪个会话；没有也不影响
// 落盘，桥会退让到「唯一 live agent」。
function sessionHint() {
  try { return String(new URLSearchParams(location.search).get('session') || '') } catch (error) { return '' }
}

// 投递失败的原因要说人话：面板上只有一行 toast，没有地方展开堆栈。
function deliveryReason(delivery) {
  const reason = String((delivery && delivery.reason) || 'unknown')
  if (reason === 'no-agent-service') return '宿主没有暴露会话服务'
  if (reason === 'no-live-agent') return '当前没有打开的会话'
  if (reason === 'ambiguous') return '同时开着 ' + (Number(delivery.total) || 0) + ' 个会话，不知道该发给哪个'
  if (reason === 'inject-failed') return String((delivery && delivery.message) || '宿主拒绝了这次同步')
  return reason
}

async function send() {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的，先放一个结构进来', 'warn'); return }
  try {
    await flushSave()
    const parts = M.fragments(S.doc)
    const envelope = await api.handoff(S.doc, S.rev, S.labels, '', sessionHint())
    if (!envelope || !envelope.ok) {
      UI.banner('发送失败：' + reasonOf(envelope))
      return
    }
    const total = parts.length
    const delivery = envelope.delivery || {}
    const copyAction = { label: '复制 SMILES', onClick: () => { void copy('smiles') } }
    if (delivery.delivered) {
      // inject 语义：内容进上下文，但不唤醒 agent。文案不能说「正在回复」，
      // 也不能说「agent 现在能读到」——读到的时机是下一次有人说话。
      UI.toast('已同步 ' + total + ' 个结构到对话上下文，下次提问时会带上', 'ok', copyAction)
      return
    }
    // 没送达就不许说「已发送」—— 这个按钮以前正是这样骗人的。
    UI.toast('画布已保存，但没有同步进对话：' + deliveryReason(delivery), 'warn', copyAction)
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  }
}

async function copy(kind) {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的', 'info'); return }
  try {
    if (kind === 'mol') {
      const ok = await copyText(M.molblockOf(S.doc))
      UI.toast(ok ? 'molblock 已复制' : '复制失败（浏览器不给剪贴板权限）', ok ? 'ok' : 'err')
      return
    }
    if (kind === 'formula') {
      const formula = (S.analysis && S.analysis.formula) || M.formulaOf(S.doc)
      const ok = await copyText(formula)
      UI.toast(ok ? '分子式已复制：' + formula : '复制失败', ok ? 'ok' : 'err')
      return
    }
    const envelope = await api.exportText(M.molblockOf(S.doc), kind === 'inchikey' ? 'inchikey' : kind, 'structure')
    if (!envelope || !envelope.ok) { UI.banner('导出失败：' + reasonOf(envelope)); return }
    const text = envelope.data && envelope.data.text
    const ok = await copyText(text || '')
    UI.toast(ok ? (kind === 'smiles' ? 'SMILES 已复制' : '已复制') : '复制失败', ok ? 'ok' : 'err')
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  }
}

const MIME = {
  png: 'image/png', pdf: 'application/pdf', svg: 'image/svg+xml', tif: 'image/tiff',
  mol: 'chemical/x-mdl-molfile', sdf: 'chemical/x-mdl-sdfile', cdxml: 'application/xml',
  smi: 'text/plain', smiles: 'text/plain', inchi: 'text/plain', txt: 'text/plain', xyz: 'chemical/x-xyz',
}

async function exportImage(options) {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的', 'info'); return null }
  try {
    const svg = figureSVG(S.doc, { scale: 64 })
    if (!svg) { UI.toast('画不出图：画布是空的', 'warn'); return null }
    const envelope = await api.renderFigure({
      svg,
      widthMm: options.widthMm,
      dpi: options.dpi,
      format: options.format,
      name: 'structure',
    })
    if (!envelope || !envelope.ok) { UI.banner('出图失败：' + reasonOf(envelope)); return null }
    const data = envelope.data || {}
    const bytes = base64ToBytes(data.base64 || '')
    const ext = data.ext || options.format
    const blob = new Blob([bytes], { type: MIME[ext] || 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    S.lastRender = { bytes, ext, name: 'structure.' + ext, mime: MIME[ext] }
    const px = data.px || {}
    const note = [
      (data.width_mm || options.widthMm) + ' mm × ' + (data.height_mm || '?') + ' mm',
      (data.dpi || options.dpi) + ' dpi',
      px.w && px.h ? px.w + ' × ' + px.h + ' px' : '',
      Math.max(1, Math.round((data.bytes || bytes.length) / 1024)) + ' KB',
    ].filter(Boolean).join(' · ')
    return { url, note, bytes: data.bytes || bytes.length }
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
    return null
  }
}

async function saveRendered() {
  if (!S.lastRender) { UI.toast('先生成一张图片', 'info'); return }
  const result = await saveBytes(S.lastRender.name, S.lastRender.mime, S.lastRender.bytes)
  if (result && result.ok) UI.toast(result.fallback ? '已下载到「下载」文件夹' : '已保存：' + result.name, 'ok')
  else if (result && result.cancelled) UI.toast('已取消', 'info')
  else UI.toast('保存没成功', 'err')
}

async function exportFile(ext) {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的', 'info'); return }
  try {
    let text = ''
    let realExt = ext
    if (ext === 'mol') {
      text = M.molblockOf(S.doc)
    } else if (ext === 'cdxml') {
      const result = await callEdit('cdxml', { mol: M.molblockOf(S.doc), name: 'structure' })
      if (!result || !result.ok) { UI.banner('导出 CDXML 失败：' + reasonOf(result)); return }
      text = (result.data && (result.data.text || result.data.cdxml)) || ''
      if (!text) { UI.banner('CDXML 没有文本内容'); return }
    } else {
      const format = ext === 'smiles' ? 'smiles' : ext === 'inchi' ? 'inchi' : ext === 'sdf' ? 'sdf' : ext
      const envelope = await api.exportText(M.molblockOf(S.doc), format, 'structure')
      if (!envelope || !envelope.ok) { UI.banner('导出失败：' + reasonOf(envelope)); return }
      text = (envelope.data && envelope.data.text) || ''
      realExt = (envelope.data && envelope.data.ext) || ext
    }
    const encoder = new TextEncoder()
    const result = await saveBytes('structure.' + realExt, MIME[realExt] || 'text/plain', encoder.encode(text))
    if (result && result.ok) UI.toast(result.fallback ? '已下载到「下载」文件夹' : '已保存：' + result.name, 'ok')
    else if (result && result.cancelled) UI.toast('已取消', 'info')
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
  }
}

async function callEdit(action, payload) {
  const { edit } = await import('./api.js')
  return edit(action, payload)
}

// ---------------------------------------------------------------- 3D
async function threeDNow() {
  if (M.isEmpty(S.doc)) { UI.toast('画布是空的', 'info'); return null }
  UI.busy('正在生成 3D 构象（ETKDG + MMFF）…')
  try {
    const envelope = await api.threeD(M.molblockOf(S.doc), { conformers: 3 })
    if (!envelope || !envelope.ok) { UI.banner('3D 失败：' + reasonOf(envelope)); return null }
    return envelope.data
  } catch (error) {
    UI.banner(error instanceof BridgeError ? error.message : String(error && error.message || error))
    return null
  } finally {
    UI.idle()
  }
}

// ---------------------------------------------------------------- 画布同步
function adopt(remote) {
  if (!remote || !remote.ok) return false
  const incoming = M.normalize(remote.doc || M.emptyDoc())
  const same = JSON.stringify(incoming) === JSON.stringify(S.doc)
  S.rev = Number(remote.rev) || 0
  if (Array.isArray(remote.labels)) S.labels = remote.labels
  if (same) return false
  S.doc = incoming
  S.sel.clear(); S.selBonds.clear()
  S.analysisSig = ''
  // 外部（agent 或其他窗口）改了画布：历史从这里重新起算，
  // 否则撤销会跳回一个用户没见过、也不属于这条时间线的状态。
  resetTimeline('同步')
  if (M.fragments(S.doc).length) {
    // 只在当前视图为空或明显不含内容时才重新适应，避免打断用户
    if (!Number.isFinite(S.view.k) || S.view.k <= 0) fitToView()
  }
  paint(); summary(); scheduleAnalyze()
  return true
}

async function loadCanvas(first = false) {
  try {
    const remote = await api.canvasGet()
    const changed = adopt(remote)
    if (first) {
      if (M.isEmpty(S.doc)) fitToView()
      else fitToView()
      if (changed) paint()
    }
  } catch (error) {
    if (first) UI.banner(error instanceof BridgeError
      ? '连不上本地服务：' + error.message
      : String(error && error.message || error))
  }
}

function startPolling() {
  clearInterval(pollTimer)
  pollTimer = setInterval(async () => {
    if (S.dirty || saving) return
    try {
      const remote = await api.canvasGet()
      if (remote && remote.ok && Number(remote.rev) !== S.rev) {
        if (adopt(remote)) paint()
      }
    } catch (error) { /* 离线时下一轮再试 */ }
  }, 2500)
}

// ---------------------------------------------------------------- 面板功能清单
function featureList() {
  if (featureCache.length) return featureCache
  const add = (group, name, desc, icon, run, keys = [], key = '') => featureCache.push({ group, name, desc, icon, run, keys, key })
  add('结构', '整理布局', '用 RDKit 重新排布，画歪了按这个', 'clean', () => cleanLayout(), ['清洁', '排版', 'layout'], 'Ctrl+L')
  add('结构', '撤销 / 重做', '每一步都能退回去', 'refresh', () => undo(), ['undo', 'redo'], 'Ctrl+Z')
  add('结构', '编辑历史', '快进快退，可跳到任意一步', 'history', () => UI.openTimeline(), ['history', 'timeline', '版本', '回退', '快进', '快退'], 'Ctrl+H')
  add('结构', '清空画布', '连同标签一起清掉，可撤销', 'trash', () => clearAll(), ['删除', 'clear'])
  add('导入', '粘贴结构', 'SMILES / 名字 / InChI / molfile', 'import', () => UI.openImport(), ['smiles', '名字', 'cas'])
  add('导入', '打开文件', '.mol / .sdf / .cdxml / .smi', 'file', () => openFile(), ['mol', 'sdf'])
  add('导入', '识别图片', '把截图里的结构读回来（本地 OCR）', 'image', () => pickImage(), ['ocr', '截图'])
  add('导入', '历史版本', '退回之前的任一版', 'history', () => UI.openHistory())
  add('查看', '性质与体检', '分子式、MW、logP、TPSA、问题清单', 'analyze', () => UI.openAnalyze())
  add('查看', '3D 构象', 'ETKDG + MMFF，可旋转查看', 'compute', () => open3D(), ['三维', '构象', 'conformer'])
  add('查看', '产物墙', 'agent 画过的图与文件', 'image', () => UI.openArtifacts())
  add('导出', '出图（PNG/PDF/SVG/TIFF）', '按 60/85/120/170 mm 物理宽度出图', 'export', () => UI.openExport(), ['图', 'figure', '投稿'])
  add('导出', '存 .mol / .sdf', '能再拖回来继续改', 'file', () => exportFile('mol'))
  add('导出', '存 .cdxml', 'ChemDraw 通用交换格式', 'file', () => exportFile('cdxml'), ['chemdraw'])
  add('导出', '复制 SMILES', '粘到对话或别的软件里', 'copy', () => copy('smiles'))
  add('导出', '复制 InChIKey', '数据库检索用', 'copy', () => copy('inchikey'), ['inchikey', '检索'])
  add('协作', '发送到对话', '把画布交给 agent 继续算', 'send', () => send(), ['handoff', '上下文', '发给ai'], 'Ctrl+Enter')
  add('协作', '能量计算', '构象与单点能（qchem 服务）', 'compute', () => UI.openCompute(), ['qchem', '量化'])
  add('帮助', '快捷键', '全部键位与面板说明', 'help', () => UI.openAbout(), ['help', '帮助'])
  add('帮助', '刷新连接', '重连本地服务并重读画布', 'refresh', () => reconnect())
  return featureCache
}

// ---------------------------------------------------------------- 其它动作
async function clearAll() {
  if (M.isEmpty(S.doc)) { UI.toast('画布已经是空的', 'info'); return }
  const ok = await UI.confirm('清空整张画布？这一步可以撤销。')
  if (!ok) return
  begin()
  S.doc = M.emptyDoc()
  S.labels = []
  S.sel.clear(); S.selBonds.clear()
  end('清空')
  S.analysis = null
  S.analysisSig = ''
  summary()
  UI.renderInspector(null)
}

function popout() {
  try {
    const url = location.href.replace(/[?&]embed=1/, '')
    const win = window.open(url, '_blank', 'width=1200,height=900')
    if (!win) UI.toast('浏览器拦了弹窗；请用右栏右上角的全屏按钮', 'warn')
  } catch (error) {
    UI.toast('打不开新窗口：' + String(error && error.message || error), 'err')
  }
}

async function reconnect() {
  await discover(true)
  await loadEngine()
  await loadCanvas(true)
  UI.toast('已重连', 'ok')
}

function loadEngine() {
  return api.state().then((envelope) => {
    if (!envelope) return
    S.engineOk = Boolean(envelope.runtime && envelope.runtime.ok)
    S.packages = (envelope.runtime && envelope.runtime.packages) || null
    S.capabilities = envelope.capabilities || null
    app.refreshButtons()
  }).catch(() => { S.engineOk = false; app.refreshButtons() })
}

function refreshButtons() {
  const send = document.getElementById('send')
  if (send) send.disabled = !S.engineOk
  if (!S.engineOk) {
    UI.banner('引擎不可用：python 运行时没找到。点 ⋯ → 刷新连接 重试，或看插件文档。')
  }
}

// 3D 视图：正交投影 + 拖拽旋转，够看清构象，不引 WebGL。
function open3D() {
  void threeDNow().then((data) => { if (data) UI.open3D(data) })
}

async function loadHistory() {
  try {
    const envelope = await api.canvasHistory()
    return (envelope && envelope.ok && envelope.items) || []
  } catch (error) { return [] }
}

async function restoreHistory(rev) {
  try {
    const envelope = await api.canvasRollback(rev)
    if (!envelope || !envelope.ok) { UI.toast('恢复失败：' + reasonOf(envelope), 'err'); return }
    UI.closeSheet()
    await loadCanvas(false)
    fitToView()
    UI.toast('已恢复到第 ' + rev + ' 版', 'ok')
  } catch (error) {
    UI.toast(error instanceof BridgeError ? error.message : String(error && error.message || error), 'err')
  }
}

async function loadArtifacts() {
  try {
    const envelope = await api.artifacts(18)
    return (envelope && envelope.ok && envelope.items) || []
  } catch (error) { return [] }
}

function artifactURL(item) { return api.artifactURL(item) }

async function useArtifact(item) {
  if (!/\.(png|jpe?g)$/i.test(item.name)) {
    UI.toast('这个产物不是图片，换个 png 再识别', 'warn')
    return
  }
  UI.busy('正在识别产物里的结构…')
  try {
    const envelope = await api.recognize({ path: item.path })
    if (!envelope || !envelope.ok) { UI.banner('识别失败：' + reasonOf(envelope)); return }
    const best = (envelope.data && envelope.data.best) || null
    if (!best || !best.smiles) { UI.banner('没认出结构'); return }
    await importSource(best.smiles, 'smiles')
  } finally { UI.idle() }
}

// ---------------------------------------------------------------- 工具 / 选择
function setTool(id) {
  S.tool = id
  UI.setActiveTool(id)
  UI.setToolOptions(id)
  // 元素条的出现/收起会改变卡片该显示哪几排，切工具时重建一次。
  if (UI) UI.syncAtomCard(true)
  // 切到绘制工具要立刻收起空画布引导，否则遮罩挡着画布，点不动。
  summary()
  if (id !== 'ring' && S.ghost && S.ghost.kind === 'ring') { S.ghost = null; paint() }
}

function setElement(symbol) {
  S.element = symbol
  if (S.tool !== 'element') setTool('element')
  else {
    UI.setToolOptions('element')
    // 元素条换了，工具按钮角上的元素记号也要跟着换。
    UI.setActiveTool(S.tool)
  }
  // 不再弹「元素工具：点原子改成 X」—— 元素条上的高亮和工具按钮角标已经说明当前是哪个，
  // 气泡只是压住元素条本身（2026-12-11 反馈）。
}

function setRing(id) {
  S.ring = id
  UI.setToolOptions('ring')
}

function setAtomElement(atomId, symbol) {
  const atom = S.doc.atoms.find((a) => a.id === atomId)
  if (!atom) return
  begin()
  atom.el = symbol
  atom.charge = 0
  atom.label = ''
  end('改元素')
}

function cycleAtomH(atomId) {
  const atom = S.doc.atoms.find((a) => a.id === atomId)
  if (!atom) return
  begin()
  atom.h = atom.h === null || atom.h === undefined ? 0 : atom.h >= 3 ? null : atom.h + 1
  end('改氢数')
}

function setBond(choice) {
  const bond = S.doc.bonds.find((b) => S.selBonds.has(b.id))
  if (!bond) return
  begin()
  bond.order = choice.order
  bond.stereo = choice.stereo
  end('改键型')
}

function deleteBond(bondId) {
  begin()
  // 删 C–C 键时顺手清掉因此变成孤儿的碳：裸碳没有意义，留着还要再点两次。
  // 杂原子、带电或设过氢数的碳都不动（规则写在 model.removeBondAndOrphanCarbons）。
  const dropped = M.removeBondAndOrphanCarbons(S.doc, [bondId])
  for (const id of dropped) S.sel.delete(id)
  end('删键')
}

function commitText(id, text, worldPoint) {
  const value = String(text || '').trim()
  begin()
  if (!value) {
    if (id) S.doc.texts = (S.doc.texts || []).filter((t) => t.id !== id)
  } else if (id) {
    const target = (S.doc.texts || []).find((t) => t.id === id)
    if (target) target.text = value
  } else {
    const nextId = (S.doc.texts || []).reduce((max, t) => Math.max(max, t.id || 0), 0) + 1
    S.doc.texts = (S.doc.texts || []).concat([{ id: nextId, x: worldPoint.x, y: worldPoint.y, text: value }])
  }
  end('改文字')
}

function deleteText(id) {
  begin()
  S.doc.texts = (S.doc.texts || []).filter((t) => t.id !== id)
  end('删文字')
}

function selection() { paint(); summary(); UI.syncAtomCard() }

// 单个原子的完整描述：UI 只负责排版，数值全部来自 model。双击面板与原子卡片
// 都读这一份，避免两处各算一套"几根键"。
function atomInfo(atomId) {
  const atom = S.doc.atoms.find((a) => a.id === atomId)
  if (!atom) return null
  const bonds = M.bondsOf(S.doc, atomId)
  return {
    atom,
    degree: bonds.length,
    order: M.bondOrderSum(S.doc, atomId),
    h: M.implicitH(S.doc, atom),
    valence: M.targetValence(atom.el, atom.charge || 0),
  }
}

function setAtomCharge(atomId, charge) {
  const atom = S.doc.atoms.find((a) => a.id === atomId)
  if (!atom) return
  if ((atom.charge || 0) === charge) return
  begin()
  atom.charge = charge || 0
  end('改电荷')
}

function setAtomH(atomId, value) {
  const atom = S.doc.atoms.find((a) => a.id === atomId)
  if (!atom) return
  const current = atom.h === null || atom.h === undefined ? null : atom.h
  if (current === value) return
  begin()
  atom.h = value
  end('改氢数')
}

function deleteAtom(atomId) {
  begin()
  M.removeAtoms(S.doc, [atomId])
  S.sel.delete(atomId)
  end('删原子')
}

function lastPointerScreen() {
  const point = tools ? tools.lastPointer() : { x: 120, y: 120 }
  const rect = S.canvas.getBoundingClientRect()
  return { x: rect.left + point.x, y: rect.top + point.y }
}

// ---------------------------------------------------------------- 键盘
function onKeyDown(event) {
  const target = event.target
  const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
  const meta = event.ctrlKey || event.metaKey
  if (meta && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    UI.openAll()
    return
  }
  if (meta && event.key.toLowerCase() === 'h') {
    event.preventDefault()
    UI.openTimeline()
    return
  }
  if (meta && event.key === 'Enter') { event.preventDefault(); void send(); return }
  if (typing) return
  if (meta && event.key.toLowerCase() === 'z') {
    event.preventDefault()
    if (event.shiftKey) redo()
    else undo()
    return
  }
  if (meta && event.key.toLowerCase() === 'y') { event.preventDefault(); redo(); return }
  if (meta && event.key.toLowerCase() === 'a') {
    event.preventDefault()
    S.sel.clear(); S.selBonds.clear()
    for (const atom of S.doc.atoms) S.sel.add(atom.id)
    for (const bond of S.doc.bonds) if (S.sel.has(bond.a) && S.sel.has(bond.b)) S.selBonds.add(bond.id)
    selection()
    return
  }
  if (meta && event.key.toLowerCase() === 'c') { event.preventDefault(); void copy('smiles'); return }
  if (meta && event.key.toLowerCase() === 'v') {
    event.preventDefault()
    if (navigator.clipboard && navigator.clipboard.readText) {
      navigator.clipboard.readText().then((text) => {
        if (text && text.trim()) void importSource(text.trim(), '')
      }).catch(() => UI.toast('读不到剪贴板', 'warn'))
    }
    return
  }
  if (meta && event.key.toLowerCase() === 'l') { event.preventDefault(); void cleanLayout(); return }
  if (event.key === 'Delete' || event.key === 'Backspace') {
    if (S.sel.size || S.selBonds.size) { event.preventDefault(); tools.deleteSelection() }
    return
  }
  if (event.key === '+' || event.key === '=') { zoomBy(1.18); return }
  if (event.key === '-' || event.key === '_') { zoomBy(1 / 1.18); return }
  if (event.key === '0') { fitToView(); return }
  // 单字母改元素
  if (event.key.length === 1 && !meta && !event.altKey) {
    const upper = event.key.toUpperCase()
    if (S.sel.size && /^[CNOPSFIBH]$/.test(upper)) {
      for (const id of S.sel) setAtomElement(id, upper)
      UI.toast('已改成 ' + upper, 'ok')
    }
  }
}

// ---------------------------------------------------------------- 主题 / 壳层消息
function applyTheme(message) {
  const vars = message.vars || {}
  for (const [key, value] of Object.entries(vars)) {
    if (!key.startsWith('--')) continue
    document.documentElement.style.setProperty(key, value)
  }
  const theme = message.theme === 'light' ? 'light' : 'dark'
  document.documentElement.dataset.theme = theme
  S.theme = theme
  S.paint = buildPaint(theme)
  paint()
}

window.addEventListener('message', (event) => {
  const data = event && event.data
  if (!data || data.type !== 'dsh-chem:theme') return
  applyTheme(data)
})

// ---------------------------------------------------------------- 开发期自刷新
async function devWatch() {
  try {
    const info = await api.devWatch()
    if (!info || !info.enabled) return
    if (devSig && info.sig !== devSig) {
      location.reload()
      return
    }
    devSig = info.sig
  } catch (error) { /* 桥没起来时安静等待 */ }
}

// ---------------------------------------------------------------- 启动
async function boot() {
  const params = new URLSearchParams(location.search)
  const themeParam = params.get('t')
  if (themeParam) document.documentElement.dataset.theme = themeParam === 'light' ? 'light' : 'dark'
  S.theme = document.documentElement.dataset.theme || 'dark'
  S.paint = buildPaint(S.theme)

  UI = createUI(app)
  app.UI = () => UI
  UI.mountChrome()
  UI.setActiveTool(S.tool)
  UI.setToolOptions(S.tool)
  UI.renderInspector(null)

  tools = initTools(S, {
    begin,
    end,
    paint,
    beginEdit: begin,
    fit: fitToView,
    selection,
    zoomLabel: () => {},
    notify: (text, kind) => UI.toast(text, kind || 'warn'),
    openCanvasMenu: (point) => UI.openMenu(screenPointToPage(point)),
    editText: (id, world) => UI.editText(id, world),
    openAtomEditor: (atomId) => UI.openAtomEditor(atomId),
    openBondPopover: (bondId, point) => UI.openBondPopover(bondId, screenPointToPage(point)),
  })

  document.getElementById('send').addEventListener('click', () => void send())
  document.getElementById('menu').addEventListener('click', (event) => {
    const rect = event.currentTarget.getBoundingClientRect()
    UI.openMenu({ x: rect.left + rect.width / 2, y: rect.bottom - 4 })
  })
  document.getElementById('clean').addEventListener('click', () => void cleanLayout())
  document.getElementById('undo').addEventListener('click', () => undo())
  document.getElementById('redo').addEventListener('click', () => redo())
  document.getElementById('hist').addEventListener('click', () => UI.openTimeline())
  document.getElementById('banner-x').addEventListener('click', () => UI.clearBanner())
  // 顶栏副标题在有选中原子时变成原子摘要，点它打开完整选项 ——
  // 这是卡片取消后"想改电荷/氢"的主要入口，零遮挡。
  document.getElementById('ab-sub').addEventListener('click', () => {
    const ids = Array.from(S.sel)
    if (ids.length === 1) UI.openAtomEditor(ids[0])
  })
  for (const button of document.querySelectorAll('[data-zoom]')) {
    button.addEventListener('click', () => {
      const mode = button.dataset.zoom
      if (mode === 'in') zoomBy(1.18)
      else if (mode === 'out') zoomBy(1 / 1.18)
      else fitToView()
    })
  }
  for (const button of document.querySelectorAll('[data-act]')) {
    button.addEventListener('click', () => {
      const act = button.dataset.act
      if (act === 'paste') UI.openImport()
      else if (act === 'file') void openFile()
      else if (act === 'image') void pickImage()
    })
  }

  document.addEventListener('keydown', onKeyDown)
  window.addEventListener('resize', () => { if (M.isEmpty(S.doc)) fitToView(); else paint() })

  // 拖拽文件进画布
  const wrap = document.getElementById('canvas-wrap')
  const stop = (event) => { event.preventDefault(); event.stopPropagation() }
  wrap.addEventListener('dragover', (event) => { stop(event); wrap.style.outline = '2px dashed var(--accent)' })
  wrap.addEventListener('dragleave', () => { wrap.style.outline = '' })
  wrap.addEventListener('drop', async (event) => {
    stop(event)
    wrap.style.outline = ''
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0]
    if (file) await ingestFile(file)
    else {
      const text = event.dataTransfer && event.dataTransfer.getData('text')
      if (text && text.trim()) await importSource(text.trim(), '')
    }
  })

  await loadEngine()
  await loadCanvas(true)
  summary()
  startPolling()
  void refreshAnalysis(false)

  setInterval(() => { void devWatch() }, 1400)
  void devWatch()

  document.getElementById('app').dataset.ready = '1'
  paint()
  // 告诉壳层"我起来了"：壳层 6 秒收不到就显示重试入口，而不是留一块空白。
  try { window.parent.postMessage({ type: 'dsh-chem:ready' }, '*') } catch (error) { /* 独立打开时没有父页 */ }
}

function screenPointToPage(point) {
  const rect = S.canvas.getBoundingClientRect()
  return { x: rect.left + point.x, y: rect.top + (point.y || 0) }
}

// 暴露给 ui.js 的动作
Object.assign(app, {
  S,
  paint,
  refreshAnalysis,
  analyzeNow,
  importSource,
  openFile,
  pickImage,
  cleanLayout,
  send,
  copy,
  exportImage,
  saveRendered,
  exportFile,
  threeDNow,
  loadHistory,
  restoreHistory,
  loadArtifacts,
  artifactURL,
  useArtifact,
  setTool,
  setElement,
  setRing,
  setAtomElement,
  setAtomCharge,
  setAtomH,
  atomInfo,
  deleteAtom,
  cycleAtomH,
  setBond,
  deleteBond,
  commitText,
  deleteText,
  selection,
  lastPointerScreen,
  featureList,
  bridgeBase: () => baseURL() || '',
  popout,
  reconnect,
  clearAll,
  refreshButtons,
  fit: fitToView,
  zoomBy,
  undo,
  redo,
  jumpTo,
  timelineInfo,
  commitText2: commitText,
  callEdit,
})

// 桥的 base 用于 iframe（qchem）与产物 URL
import { baseURL } from './api.js'
app.bridgeBase = () => baseURL() || ''

void boot()

export default app

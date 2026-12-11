// 指针交互状态机。一个工具一段逻辑，全部走同一套 pointer 事件，
// 不在 DOM 上挂几百个监听（旧编辑器把事件绑在每个 SVG 节点上，缩放后对不齐）。

import {
  addAtom, addBond, addRing, canBond, cloneDoc, findAtomNear, placementAngle,
  removeAtoms, removeBondAndOrphanCarbons, snapDir, SNAP,
} from './model.js'
import { hitTest, toScreen, toWorld } from './render.js'
import { RINGS, ringGeometry } from './data.js'

const DRAG_THRESHOLD = 4

export function initTools(S, hooks) {
  const canvas = S.canvas
  let drag = null
  let spaceHeld = false
  let lastPointer = { x: 0, y: 0 }

  const view = () => S.view
  const doc = () => S.doc

  function localPoint(event) {
    const rect = canvas.getBoundingClientRect()
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  function pick(screenPoint) {
    return hitTest(doc(), view(), screenPoint.x, screenPoint.y)
  }

  // ---------------------------------------------------------------- 选择
  function selectAt(hit, additive) {
    if (!hit) {
      if (!additive) { S.sel.clear(); S.selBonds.clear() }
      return
    }
    if (hit.kind === 'atom') {
      if (additive) {
        if (S.sel.has(hit.id)) S.sel.delete(hit.id)
        else S.sel.add(hit.id)
      } else if (!S.sel.has(hit.id)) {
        S.sel.clear(); S.selBonds.clear(); S.sel.add(hit.id)
      }
      S.hover = hit
      return
    }
    if (hit.kind === 'bond') {
      if (additive) {
        if (S.selBonds.has(hit.id)) S.selBonds.delete(hit.id)
        else S.selBonds.add(hit.id)
      } else { S.sel.clear(); S.selBonds.clear(); S.selBonds.add(hit.id) }
    }
  }

  function marqueeSelect(a, b) {
    const x1 = Math.min(a.x, b.x); const y1 = Math.min(a.y, b.y)
    const x2 = Math.max(a.x, b.x); const y2 = Math.max(a.y, b.y)
    S.sel.clear(); S.selBonds.clear()
    for (const atom of doc().atoms) {
      const p = toScreen(view(), atom.x, atom.y)
      if (p.x >= x1 && p.x <= x2 && p.y >= y1 && p.y <= y2) S.sel.add(atom.id)
    }
    for (const bond of doc().bonds) {
      if (S.sel.has(bond.a) && S.sel.has(bond.b)) S.selBonds.add(bond.id)
    }
  }

  // ---------------------------------------------------------------- 编辑动作
  // fixed=true 时（按住 Shift）回退到标准键长；默认长度跟手走。
  function createBondFrom(atom, worldPoint, fixed) {
    const from = { x: atom.x, y: atom.y }
    const snapped = snapDir(from, worldPoint, SNAP, fixed)
    const near = findAtomNear(doc(), snapped, 0.34)
    // 先查价：满价的原子不允许再连（除非是连到同一个原子上的替换操作）。
    const sourceCheck = canBond(doc(), atom.id, 1)
    if (!sourceCheck.ok) { hooks.notify(sourceCheck.reason, 'warn'); return }
    if (near && near.id !== atom.id) {
      const targetCheck = canBond(doc(), near.id, 1)
      if (!targetCheck.ok) { hooks.notify(targetCheck.reason, 'warn'); return }
    }
    hooks.begin()
    if (near && near.id !== atom.id) {
      addBond(doc(), atom.id, near.id, 1)
      hooks.end('连键')
      return
    }
    const created = addAtom(doc(), { el: S.element || 'C', x: snapped.x, y: snapped.y })
    addBond(doc(), atom.id, created.id, 1)
    hooks.end('加原子')
    S.sel.clear(); S.sel.add(created.id)
  }

  function createBondFromEmpty(worldPoint, worldPoint2, fixed) {
    const first = addAtom(doc(), { el: S.element || 'C', x: worldPoint.x, y: worldPoint.y })
    const snapped = snapDir(worldPoint, worldPoint2, SNAP, fixed)
    const near = findAtomNear(doc(), snapped, 0.34)
    hooks.begin()
    if (near && near.id !== first.id) addBond(doc(), first.id, near.id, 1)
    else {
      const second = addAtom(doc(), { el: 'C', x: snapped.x, y: snapped.y })
      addBond(doc(), first.id, second.id, 1)
    }
    hooks.end('新建')
  }

  function insertRing(worldPoint, attachId) {
    if (attachId) {
      const check = canBond(doc(), attachId, 1)
      if (!check.ok) { hooks.notify(check.reason, 'warn'); return }
    }
    const tpl = ringGeometry(RINGS.find((r) => r.id === (S.ring || 'benzene')) || RINGS[0])
    hooks.begin()
    addRing(doc(), tpl, worldPoint, attachId || null)
    // 不选中刚插入的环。以前插完整个环被全选，底面立刻弹出「6 个原子」的卡片，
    // 下一步随手一拖就把整个环挪走 —— 这是「环一下来就选中所有」的来源。
    S.sel.clear()
    S.selBonds.clear()
    hooks.end(tpl.label)
  }

  function applyElement(atomId) {
    const atom = doc().atoms.find((a) => a.id === atomId)
    if (!atom) return
    if (atom.el === S.element && !atom.charge) return
    hooks.begin()
    atom.el = S.element || 'C'
    atom.charge = 0
    atom.label = ''
    hooks.end('改元素')
  }

  function deleteAt(hit) {
    if (!hit) return
    hooks.begin()
    if (hit.kind === 'atom') removeAtoms(doc(), [hit.id])
    else if (hit.kind === 'bond') removeBondAndOrphanCarbons(doc(), [hit.id])
    else if (hit.kind === 'text') doc().texts = doc().texts.filter((t) => t.id !== hit.id)
    hooks.end('删除')
  }

  function deleteSelection() {
    if (!S.sel.size && !S.selBonds.size) return false
    hooks.begin()
    removeAtoms(doc(), Array.from(S.sel))
    if (S.selBonds.size) removeBondAndOrphanCarbons(doc(), Array.from(S.selBonds))
    S.sel.clear(); S.selBonds.clear()
    hooks.end('删除')
    return true
  }

  // ---------------------------------------------------------------- 指针事件
  function onPointerDown(event) {
    if (event.button === 1 || spaceHeld || (event.button === 0 && event.altKey && event.shiftKey)) {
      drag = { mode: 'pan', start: { x: event.clientX, y: event.clientY }, view0: { ...view() } }
      canvas.setPointerCapture(event.pointerId)
      canvas.dataset.panning = '1'
      event.preventDefault()
      return
    }
    if (event.button !== 0) return
    canvas.focus({ preventScroll: true })
    const screenPoint = localPoint(event)
    lastPointer = screenPoint
    const world = toWorld(view(), screenPoint.x, screenPoint.y)
    const hit = pick(screenPoint)
    const tool = S.tool || 'select'

    if (tool === 'bond') {
      if (hit && hit.kind === 'atom') {
        const atom = doc().atoms.find((a) => a.id === hit.id)
        drag = { mode: 'bond', fromId: atom.id, from: { x: atom.x, y: atom.y }, start: screenPoint, moved: false }
      } else {
        drag = { mode: 'bond-new', start: screenPoint, world, moved: false }
      }
      canvas.setPointerCapture(event.pointerId)
      return
    }

    if (tool === 'ring') {
      insertRing(world, hit && hit.kind === 'atom' ? hit.id : null)
      return
    }

    if (tool === 'element') {
      if (hit && hit.kind === 'atom') {
        applyElement(hit.id)
        // 改完就选中它：元素工具最常见的下一步是"这个原子现在是什么样"，
        // 底部原子卡片直接给答案，不用再切回选择工具。
        S.sel.clear(); S.sel.add(hit.id)
        hooks.selection()
        drag = { mode: 'element-paint', start: screenPoint, moved: false }
        canvas.setPointerCapture(event.pointerId)
        return
      }
      // 空白处：把当前元素直接画成一个新原子。
      // 以前这里什么都不发生 —— 选了 N 到画布上点，一点反应都没有，
      // 「选了元素却画不出来」是最难受的一处。
      if (!hit) {
        hooks.begin()
        const created = addAtom(doc(), { el: S.element || 'C', x: world.x, y: world.y })
        hooks.end('加原子')
        S.sel.clear(); S.sel.add(created.id)
        hooks.selection()
      }
      return
    }

    if (tool === 'erase') {
      if (hit) deleteAt(hit)
      drag = { mode: 'erase', start: screenPoint, moved: false }
      canvas.setPointerCapture(event.pointerId)
      return
    }

    if (tool === 'text') {
      hooks.editText(null, world)
      return
    }

    // select
    if (hit && hit.kind === 'atom') {
      const already = S.sel.has(hit.id)
      selectAt(hit, event.shiftKey)
      hooks.selection()
      drag = {
        mode: 'move', start: screenPoint, moved: false,
        ids: Array.from(S.sel), baseDoc: already ? null : null, dx: 0, dy: 0,
      }
      canvas.setPointerCapture(event.pointerId)
      return
    }
    if (hit && hit.kind === 'bond') {
      selectAt(hit, event.shiftKey)
      hooks.selection()
      drag = { mode: 'bond-select', start: screenPoint, moved: false }
      return
    }
    if (hit && hit.kind === 'text') {
      hooks.editText(hit.id, { x: hit.text.x, y: hit.text.y })
      return
    }
    S.sel.clear(); S.selBonds.clear()
    hooks.selection()
    drag = { mode: 'marquee', start: screenPoint, moved: false }
    canvas.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event) {
    const screenPoint = localPoint(event)
    lastPointer = screenPoint
    if (!drag) {
      const hit = pick(screenPoint)
      const changed = JSON.stringify(hit && { k: hit.kind, i: hit.id }) !== JSON.stringify(S.hover && { k: S.hover.kind, i: S.hover.id })
      S.hover = hit
      if (changed) {
        // 光标形状直接告诉用户"这里点下去会发生什么"。清空后由 CSS 的
        // data-tool 规则接管（键/环工具是十字准星）。
        canvas.style.cursor = hit && (hit.kind === 'atom' || hit.kind === 'bond') ? 'pointer' : ''
        hooks.paint()
      }
      if (S.tool === 'ring') updateRingGhost(screenPoint, hit)
      else if (S.ghost && S.ghost.kind === 'ring') { S.ghost = null; hooks.paint() }
      return
    }

    if (drag.mode === 'pan') {
      const dx = event.clientX - drag.start.x
      const dy = event.clientY - drag.start.y
      S.view = { ...view(), x: drag.view0.x + dx, y: drag.view0.y + dy }
      hooks.paint()
      return
    }

    if (drag.mode === 'marquee') {
      if (Math.hypot(screenPoint.x - drag.start.x, screenPoint.y - drag.start.y) > DRAG_THRESHOLD) drag.moved = true
      S.ghost = { kind: 'marquee', x1: drag.start.x, y1: drag.start.y, x2: screenPoint.x, y2: screenPoint.y }
      hooks.paint()
      return
    }

    if (drag.mode === 'move') {
      const dx = screenPoint.x - drag.start.x
      const dy = screenPoint.y - drag.start.y
      if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
      if (!drag.moved) {
        drag.moved = true
        hooks.begin()
        drag.base = cloneDoc(doc())
        if (event.altKey) {
          // Alt：复制一份再移动
          const offset = 1.6
          const copy = cloneDoc(doc())
          const mapIds = new Map()
          for (const atom of drag.base.atoms) {
            if (!S.sel.has(atom.id)) continue
            const created = addAtom(doc(), { ...atom, x: atom.x + offset, y: atom.y + offset })
            mapIds.set(atom.id, created.id)
          }
          for (const bond of drag.base.bonds) {
            if (mapIds.has(bond.a) && mapIds.has(bond.b)) {
              addBond(doc(), mapIds.get(bond.a), mapIds.get(bond.b), bond.order, bond.stereo)
            }
          }
          S.sel.clear()
          for (const id of mapIds.values()) S.sel.add(id)
          drag.ids = Array.from(S.sel)
          void copy
        }
      }
      const k = view().k
      let wx = dx / k
      let wy = dy / k
      if (event.shiftKey) {
        if (Math.abs(wx) > Math.abs(wy)) wy = 0
        else wx = 0
      }
      // 始终从拖动开始时的快照重算，避免路径累积误差
      applyMove(drag, wx, wy)
      hooks.paint()
      return
    }

    if (drag.mode === 'bond') {
      const atom = doc().atoms.find((a) => a.id === drag.fromId)
      if (!atom) return
      const snapped = snapDir({ x: atom.x, y: atom.y },
        toWorld(view(), screenPoint.x, screenPoint.y), SNAP, event.shiftKey)
      drag.to = snapped
      S.ghost = { kind: 'bond', from: { x: atom.x, y: atom.y }, to: snapped }
      hooks.paint()
      return
    }

    if (drag.mode === 'bond-new') {
      const startWorld = toWorld(view(), drag.start.x, drag.start.y)
      const snapped = snapDir(startWorld,
        toWorld(view(), screenPoint.x, screenPoint.y), SNAP, event.shiftKey)
      drag.to = snapped
      S.ghost = { kind: 'bond', from: startWorld, to: snapped }
      hooks.paint()
      return
    }

    if (drag.mode === 'erase') {
      const hit = pick(screenPoint)
      if (hit) deleteAt(hit)
      return
    }

    if (drag.mode === 'element-paint') {
      const hit = pick(screenPoint)
      if (hit && hit.kind === 'atom') applyElement(hit.id)
    }
  }

  // 移动：始终从拖动开始时的快照重算，避免路径累积
  function applyMove(state, wx, wy) {
    if (!state.base) return
    const target = doc()
    const wanted = new Set(state.ids)
    for (const atom of target.atoms) {
      const origin = state.base.atoms.find((a) => a.id === atom.id)
      if (!origin) continue
      if (wanted.has(atom.id)) {
        atom.x = origin.x + wx
        atom.y = origin.y + wy
      } else {
        atom.x = origin.x
        atom.y = origin.y
      }
    }
  }

  function onPointerUp(event) {
    if (!drag) return
    const screenPoint = localPoint(event)
    const state = drag
    drag = null
    delete canvas.dataset.panning
    try { canvas.releasePointerCapture(event.pointerId) } catch (error) { /* 已经释放 */ }

    if (state.mode === 'pan') { hooks.paint(); return }

    if (state.mode === 'marquee') {
      if (state.moved) marqueeSelect(state.start, screenPoint)
      S.ghost = null
      hooks.selection()
      return
    }

    if (state.mode === 'move') {
      if (state.moved) {
        hooks.end('移动')
      } else {
        S.ghost = null
        hooks.selection()
      }
      return
    }

    if (state.mode === 'bond') {
      const atom = doc().atoms.find((a) => a.id === state.fromId)
      S.ghost = null
      if (atom && state.to) {
        const world = toWorld(view(), screenPoint.x, screenPoint.y)
        const from = { x: atom.x, y: atom.y }
        if (Math.hypot(world.x - from.x, world.y - from.y) > 0.25) {
          createBondFrom(atom, world, event.shiftKey)
        } else hooks.paint()
      } else hooks.paint()
      return
    }

    if (state.mode === 'bond-new') {
      S.ghost = null
      const world = toWorld(view(), screenPoint.x, screenPoint.y)
      const startWorld = toWorld(view(), state.start.x, state.start.y)
      if (Math.hypot(world.x - startWorld.x, world.y - startWorld.y) > 0.25) {
        createBondFromEmpty(startWorld, world, event.shiftKey)
      } else hooks.paint()
      return
    }

    if (state.mode === 'erase' || state.mode === 'element-paint') {
      hooks.paint()
      return
    }
    hooks.paint()
  }

  function updateRingGhost(screenPoint, hit) {
    const tpl = ringGeometry(RINGS.find((r) => r.id === (S.ring || 'benzene')) || RINGS[0])
    const world = toWorld(view(), screenPoint.x, screenPoint.y)
    let theta = 0
    let ox = world.x
    let oy = world.y
    if (hit && hit.kind === 'atom') {
      const anchor = doc().atoms.find((a) => a.id === hit.id)
      if (anchor) {
        theta = placementAngle(doc(), anchor.id) - Math.atan2(tpl.points[0].dy, tpl.points[0].dx)
        const r0x = tpl.points[0].dx * Math.cos(theta) - tpl.points[0].dy * Math.sin(theta)
        const r0y = tpl.points[0].dx * Math.sin(theta) + tpl.points[0].dy * Math.cos(theta)
        ox = anchor.x - r0x
        oy = anchor.y - r0y
      }
    }
    const points = tpl.points.map((p) => ({
      x: ox + p.dx * Math.cos(theta) - p.dy * Math.sin(theta),
      y: oy + p.dx * Math.sin(theta) + p.dy * Math.cos(theta),
    }))
    S.ghost = { kind: 'ring', points }
    hooks.paint()
  }

  function onDoubleClick(event) {
    const screenPoint = localPoint(event)
    const hit = pick(screenPoint)
    if (hit && hit.kind === 'atom') {
      hooks.openAtomEditor(hit.id)
      return
    }
    if (hit && hit.kind === 'bond') {
      hooks.openBondPopover(hit.id, screenPoint)
      return
    }
    if (hit && hit.kind === 'text') {
      const t = doc().texts.find((x) => x.id === hit.id)
      if (t) hooks.editText(t.id, { x: t.x, y: t.y })
      return
    }
    hooks.fit()
  }

  function onWheel(event) {
    if (event.ctrlKey || !event.shiftKey) {
      event.preventDefault()
      const screenPoint = localPoint(event)
      const world = toWorld(view(), screenPoint.x, screenPoint.y)
      const factor = Math.exp(-event.deltaY * 0.0018)
      const k = Math.max(12, Math.min(180, view().k * factor))
      S.view = { k, x: screenPoint.x - world.x * k, y: screenPoint.y - world.y * k }
      hooks.paint()
      hooks.zoomLabel()
      return
    }
    // Shift+滚轮 = 横向平移
    event.preventDefault()
    S.view = { ...view(), x: view().x - event.deltaY }
    hooks.paint()
  }

  // 右键：化学编辑器里最通用的一个手势。原子→改元素，键→改键型，空白→面板菜单。
  function onContextMenu(event) {
    event.preventDefault()
    const screenPoint = localPoint(event)
    const hit = pick(screenPoint)
    if (hit && hit.kind === 'atom') { hooks.openAtomEditor(hit.id); return }
    if (hit && hit.kind === 'bond') { hooks.openBondPopover(hit.id, screenPoint); return }
    if (hit && hit.kind === 'text') {
      const text = doc().texts.find((t) => t.id === hit.id)
      if (text) hooks.editText(text.id, { x: text.x, y: text.y })
      return
    }
    hooks.openCanvasMenu(screenPoint)
  }

  canvas.addEventListener('pointerdown', onPointerDown)
  canvas.addEventListener('pointermove', onPointerMove)
  canvas.addEventListener('pointerup', onPointerUp)
  canvas.addEventListener('pointercancel', onPointerUp)
  canvas.addEventListener('pointerleave', () => {
    canvas.style.cursor = ''
    if (S.hover) { S.hover = null; hooks.paint() }
  })
  canvas.addEventListener('dblclick', onDoubleClick)
  canvas.addEventListener('wheel', onWheel, { passive: false })
  canvas.addEventListener('contextmenu', onContextMenu)

  // 空格平移：只在指针在画布上时认，避免抢输入框的空格
  window.addEventListener('keydown', (event) => {
    if (event.code === 'Space' && event.target === document.body) { spaceHeld = true }
  })
  window.addEventListener('keyup', (event) => {
    if (event.code === 'Space') spaceHeld = false
  })

  return {
    deleteSelection,
    pick,
    lastPointer: () => lastPointer,
    insertRing,
    setSpace(value) { spaceHeld = value },
  }
}

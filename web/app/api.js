// 本地桥客户端。所有化学计算都在宿主那半（Python），这里只做 HTTP。
//
// 约定：每个方法都返回引擎信封 { ok, data, failure }，只有"连不上桥"才抛
// BridgeError —— 那种情况下界面要显示的是"服务没响应"，而不是某个化学错误。

const PLUGIN = 'dsh-chem'
const PORTS = [37373, 37374, 37375, 37376]
const DEFAULT_TIMEOUT = 30000

let cachedBase = null

export class BridgeError extends Error {
  constructor(message, code = 'E_BRIDGE') {
    super(message)
    this.name = 'BridgeError'
    this.code = code
  }
}

// 插件重挂时同进程里可能同时有多个桥在工作，认 caps 挑最新的那个。
export async function discover(force = false) {
  if (cachedBase && !force) return cachedBase
  let fallback = null
  for (const port of PORTS) {
    const base = 'http://127.0.0.1:' + port
    try {
      const response = await fetch(base + '/health', { signal: AbortSignal.timeout(1200) })
      if (!response.ok) continue
      const body = await response.json()
      if (!body || body.plugin !== PLUGIN) continue
      const caps = Array.isArray(body.caps) ? body.caps : []
      if (caps.includes('qchem-cors')) { cachedBase = base; return base }
      if (!fallback) fallback = base
    } catch (error) { /* 这个端口不是我们的 */ }
  }
  cachedBase = fallback
  return fallback
}

export function baseURL() { return cachedBase }

async function request(path, options = {}) {
  const base = await discover()
  if (!base) throw new BridgeError('本地服务没有响应（宿主插件可能没加载）', 'E_NO_BRIDGE')
  const timeout = options.timeoutMs || DEFAULT_TIMEOUT
  let response
  try {
    response = await fetch(base + path, {
      method: options.method || 'GET',
      headers: { 'content-type': 'application/json' },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    if (String(error && error.name) === 'TimeoutError') {
      throw new BridgeError('等了 ' + Math.round(timeout / 1000) + ' 秒还没回应', 'E_TIMEOUT')
    }
    throw new BridgeError('本地服务没有响应（宿主插件可能没加载）', 'E_NO_BRIDGE')
  }
  const text = await response.text()
  let payload = null
  try { payload = JSON.parse(text) } catch (error) { payload = null }
  if (!payload) throw new BridgeError('服务返回了非 JSON 内容：' + text.slice(0, 120), 'E_BAD_JSON')
  if (!response.ok && payload.ok !== false) {
    payload = { ok: false, failure: { code: 'http-' + response.status, message: text.slice(0, 200) } }
  }
  return payload
}

// ---------------------------------------------------------------- 编辑器通道
export function edit(action, payload = {}, timeoutMs) {
  return request('/edit', {
    method: 'POST',
    body: { action, ...payload },
    timeoutMs: timeoutMs || 240000,
  })
}

export const api = {
  state: () => request('/state', { timeoutMs: 8000 }),
  diag: () => request('/diag', { timeoutMs: 20000 }),
  selfcheck: () => request('/selfcheck', { timeoutMs: 20000 }),

  analyze: (mol) => edit('analyze', { mol }),
  layout: (mol) => edit('layout', { mol }),
  importSource: (source, kind) => edit('import', { source, kind: kind || '' }),
  recognize: (payload) => edit('recognize', payload, 120000),
  name: (mol) => edit('name', { mol }),
  threeD: (mol, payload = {}) => edit('three_d', { mol, ...payload }, 120000),
  exportText: (mol, format, name) => edit('export', { mol, format, name }),
  renderFigure: (payload) => edit('render', { inline: true, ...payload }, 120000),
  storeText: (payload) => edit('store', { inline: true, ...payload }),
  mcsMap: (payload) => edit('mcs_map', payload, 60000),

  canvasGet: () => request('/canvas'),
  canvasPut: (doc, rev, options = {}) => request('/canvas', {
    method: 'POST',
    body: { doc, rev, source: options.source || 'panel', labels: options.labels || [] },
  }),
  canvasHistory: () => request('/canvas/history'),
  canvasRollback: (rev) => request('/canvas/rollback', { method: 'POST', body: { rev } }),
  // session 只在侧栏 iframe 的地址带了 ?session= 时才非空；桥拿它决定投给哪个
  // 会话，拿不到就退让到「唯一 live agent」。不带这个字段不影响落盘。
  handoff: (doc, rev, labels, note, session) => request('/handoff', {
    method: 'POST',
    body: { doc, rev, labels: labels || [], note: note || '', session: session || '' },
  }),

  artifacts: (limit = 12) => request('/artifacts?limit=' + limit, { timeoutMs: 10000 }),
  artifactURL: (item) => {
    const base = cachedBase || ''
    return base + '/artifact?task=' + encodeURIComponent(item.task)
      + '&name=' + encodeURIComponent(item.name) + '&v=' + Math.round(item.mtime || 0)
  },
  files: () => request('/files', { timeoutMs: 15000 }),
  readFile: (path) => request('/read', { method: 'POST', body: { path }, timeoutMs: 20000 }),
  callTool: (tool, args) => request('/call', { method: 'POST', body: { tool, args }, timeoutMs: 180000 }),
  devWatch: () => request('/dev/watch', { timeoutMs: 4000 }),
  qchemOpen: () => request('/qchem/open?dry=1', { timeoutMs: 20000 }),
}

// ---------------------------------------------------------------- 信封工具
export function reasonOf(envelope) {
  if (!envelope) return '没有返回结果'
  if (envelope.ok) return ''
  const failure = envelope.failure || {}
  const parts = [failure.message || envelope.error || '未知原因']
  if (failure.hint) parts.push(failure.hint)
  return parts.filter(Boolean).join('｜')
}

export function dataOf(envelope) {
  return (envelope && envelope.ok && envelope.data) || null
}

// 保存字节：先请宿主弹真正的"另存为"，拿不到就退回浏览器下载。
// 跨源 iframe 里 showSaveFilePicker 被 Chrome 硬禁，所以必须借父页。
let saveSeq = 0
export function saveBytes(name, mime, bytes) {
  return new Promise((resolve) => {
    const id = 'save-' + (++saveSeq)
    let settled = false
    const done = (result) => { if (!settled) { settled = true; resolve(result) } }
    const onMessage = (event) => {
      const data = event && event.data
      if (!data || data.type !== 'dsh-chem:save-result' || data.id !== id) return
      window.removeEventListener('message', onMessage)
      if (data.ok) done({ ok: true, name: data.name })
      else if (data.cancelled) done({ ok: false, cancelled: true })
      else { fallbackDownload(name, mime, bytes); done({ ok: true, fallback: true }) }
    }
    window.addEventListener('message', onMessage)
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
    }
    try {
      if (window.parent && window.parent !== window) {
        window.parent.postMessage({ type: 'dsh-chem:save', id, name, mime, base64: btoa(binary) }, '*')
      } else {
        fallbackDownload(name, mime, bytes)
        done({ ok: true, fallback: true })
        return
      }
    } catch (error) {
      fallbackDownload(name, mime, bytes)
      done({ ok: true, fallback: true })
      return
    }
    // 父页 1.2 秒没回话就当它不支持，直接下载，别让按钮一直转。
    setTimeout(() => {
      if (settled) return
      window.removeEventListener('message', onMessage)
      fallbackDownload(name, mime, bytes)
      done({ ok: true, fallback: true })
    }, 1200)
  })
}

export function fallbackDownload(name, mime, bytes) {
  try {
    const blob = new Blob([bytes], { type: mime || 'application/octet-stream' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = name
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  } catch (error) { /* 下载不了就只能靠宿主钩子 */ }
}

export function base64ToBytes(text) {
  const binary = atob(text)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
  return bytes
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch (error) {
    try {
      const area = document.createElement('textarea')
      area.value = text
      area.style.position = 'fixed'
      area.style.opacity = '0'
      document.body.appendChild(area)
      area.select()
      const ok = document.execCommand('copy')
      area.remove()
      return ok
    } catch (inner) { return false }
  }
}

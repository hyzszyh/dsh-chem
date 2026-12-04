// dsh-chem — 面板与宿主之间的回环桥。
//
// 面板跑在浏览器里：它不能 spawn Python，也不该假装能。宿主半开一条只绑
// 127.0.0.1 的 HTTP 桥，面板 POST 到这里，宿主用和工具调用完全相同的
// engine.call() 去跑 bin/chem.py —— 面板里看到的结果，就是 agent 拿到的那份。
//
// 不鉴权是刻意的：能连上这个回环端口的进程，本来就能直接调用 CLI。
// 桥只转发 15 个已注册工具名，不提供 shell，不浏览文件系统。

import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { fragToMolblock, fragments, listHistory, readCanvas, rollbackCanvas, writeCanvas, writeHandoff } from './canvas.js'
import { call, status } from './engine.js'
// 分子式/分子量是纯函数（无 DOM 依赖），桥直接复用前端那套，避免两份实现漂移。
// SMILES 需要真实化学引擎，另行调 call('edit', …)。
import { formulaOf, massOf } from '../web/app/model.js'

export const PLUGIN_ID = 'dsh-chem'
const PORTS = [37373, 37374, 37375, 37376]

// 桥起不来时以前只有一行 ctx.logger.warn，宿主日志里翻不到，面板只显示「引擎不可用」。
// 这里把启动过程落到 %LOCALAPPDATA%\dsh-chem\bridge-boot.log，出事能直接看。
function bootLog(message) {
  try {
    const base = process.env.LOCALAPPDATA || process.env.TEMP || '.'
    const dir = join(base, 'dsh-chem')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'bridge-boot.log')
    try { if (statSync(file).size > 200000) writeFileSync(file, '') } catch (error) { /* 首次写 */ }
    appendFileSync(file, new Date().toISOString() + ' ' + message + '\n')
  } catch (error) { /* 记日志本身不许影响启动 */ }
}
// 能量计算服务（qchem/ui/server.py）用的端口段，和本桥错开。
const QCOLM_PORTS = [8766, 8767, 8768, 8769]

// 独立窗口优先用 Chromium 的 app 模式：
//   - 没有地址栏和标签页，看起来就是个计算程序，不像"浏览器里开了个网页"；
//   - 用独立 profile（%LOCALAPPDATA%\qchem\browser），不跟用户自己的浏览会话抢窗口。
// 找不到 Chromium 系浏览器时才退回系统默认浏览器（会多一个标签页）。
const BROWSER_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
]

function openBrowserWindow(target, base) {
  let browser = null
  for (const candidate of BROWSER_CANDIDATES) {
    try { if (existsSync(candidate)) { browser = candidate; break } } catch (error) { /* 下一个 */ }
  }
  try {
    let child
    if (browser) {
      const profile = join(process.env.LOCALAPPDATA || process.env.TEMP || '.', 'qchem', 'browser')
      child = spawn(browser, [
        '--app=' + target,
        '--window-size=1040,900',
        '--user-data-dir=' + profile,
        '--no-first-run',
        '--no-default-browser-check',
      ], { detached: true, stdio: 'ignore', windowsHide: false })
    } else {
      // 这里不能带 detached：Node 在 Windows 上给 detached 子进程新建控制台，
      // 会把下面的 windowsHide 直接抵消掉 —— 表现就是"开个网页先闪一下黑框"。
      // `cmd /c start` 自己立刻返回，并不需要 detached 才能脱离父进程。
      child = spawn('cmd', ['/c', 'start', '', target], { stdio: 'ignore', windowsHide: true })
    }
    child.on('error', () => { /* 退化成让用户复制地址 */ })
    if (child.unref) child.unref()
    return { opened: true, app: !!browser, browser: browser || 'system-default' }
  } catch (error) {
    return { opened: false, app: false, error: String((error && error.message) || error) }
  }
}

// 面板用隐藏 iframe 打 /qchem/open，跨源读不到响应体，所以回一页 HTML 让它把结果
// postMessage 给父页；直接访问这个地址的人也能看到一行人话。
function openPage(result) {
  const escape = (value) => String(value).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))
  const payload = JSON.stringify({ source: 'dsh-chem-open', ...result }).replace(/</g, '\\u003c')
  const label = result.ok
    ? (result.opened ? '已在新窗口打开：' + result.url : '浏览器没响应，手动打开：' + result.url)
    : '没能打开：' + (result.message || '未知原因')
  return '<!doctype html><meta charset="utf-8"><title>打开计算窗口</title>'
    + '<body style="font:14px/1.6 system-ui;padding:18px;color:#1a202c">' + escape(label) + ''
    + '<script>try{parent.postMessage(' + payload + ',"*")}catch(e){}</script></body>'
}

// 编辑器页面由桥自己供：面板里是一个 iframe，改完刷新即生效，不必重开宿主。
const WEB_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'web')

// ---------------------------------------------------------------- 前端热重载
//
// web/ 是桥自己 readFileSync 供的静态文件，宿主的两个 HMR 都看不到它们：
// 改一个 .css 要手动刷新 iframe。开发期在 web/ 下放一个 `.dev-on` 空文件，
// 前端就开始轮询这个端点，指纹一变自己 reload；交付前删掉那个文件即关闭。
// 指纹取 (相对路径, 字节数, mtime) 的 FNV-1a，够用且不用引 crypto。
function webWalk(dir, base, out) {
  let entries = []
  try { entries = readdirSync(dir, { withFileTypes: true }) } catch (error) { return out }
  for (const entry of entries) {
    const rel = base ? base + '/' + entry.name : entry.name
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
      webWalk(join(dir, entry.name), rel, out)
      continue
    }
    if (!/\.(js|mjs|css|html|json|svg)$/i.test(entry.name)) continue
    let stat = null
    try { stat = statSync(join(dir, entry.name)) } catch (error) { continue }
    out.push(rel + ':' + stat.size + ':' + Math.round(stat.mtimeMs))
  }
  return out
}

function webSignature() {
  const list = webWalk(WEB_DIR, '', []).sort()
  const text = list.join('|')
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return { sig: (hash >>> 0).toString(16), files: list.length, enabled: existsSync(join(WEB_DIR, '.dev-on')) }
}
// 产物墙可能出现的每一种格式：MIME 只按扩展名查表，不接受调用方指定。
const ARTIFACT_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf', '.mol': 'chemical/x-mdl-molfile', '.sdf': 'chemical/x-mdl-sdfile',
  '.xyz': 'chemical/x-xyz', '.csv': 'text/csv', '.cdxml': 'application/xml',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
}

const WEB_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
}
// 编辑器只能发这几类请求给引擎：没有 shell、没有任意子命令、没有文件系统浏览。
const EDIT_ACTIONS = new Set(['analyze', 'layout', 'import', 'render', 'store', 'cdxml',
                              'recognize', 'export', 'merge', 'split', 'name', 'three_d', 'mcs_map'])

// The whitelist is the tool table, not a second invention: if a name is not a
// registered chem_* tool, the bridge has no business forwarding it.
export const TOOLS = new Set([
  'chem_parse', 'chem_clean', 'chem_draw', 'chem_props', 'chem_calc',
  'chem_compare', 'chem_table', 'chem_db', 'chem_ml', 'chem_enum',
  'chem_retro', 'chem_spectra', 'chem_exam', 'chem_office', 'chem_vendor',
])

function artifactRoot() {
  const base = process.env.LOCALAPPDATA || ''
  if (!base) return null
  return join(base, 'dsh-chem', 'artifacts')
}

function newestPng(folder) {
  if (!folder || !existsSync(folder)) return null
  let best = null
  let bestTime = 0
  const walk = (dir, depth) => {
    if (depth > 3) return
    let entries = []
    try { entries = readdirSync(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) { walk(full, depth + 1); continue }
      if (!/\.(png|jpe?g)$/i.test(entry.name)) continue
      let stat = null
      try { stat = statSync(full) } catch { continue }
      if (stat.mtimeMs > bestTime) { bestTime = stat.mtimeMs; best = full }
    }
  }
  walk(folder, 0)
  return best
}

function readBody(request) {
  return new Promise((resolve) => {
    let raw = ''
    request.on('data', (chunk) => {
      raw += chunk
      if (raw.length > 2_000_000) request.destroy()
    })
    request.on('end', () => resolve(raw))
    request.on('error', () => resolve(raw))
  })
}

// ---------------------------------------------------------------- qchem 项目根
//
// 能量计算界面是 qchem/ui/server.py（Python 标准库实现），它把 <root>/qchem/qm.py
// 交给 WSL 跑 PySCF。原先只认源码工作区（D:\成果存放—学术\chem-draw-tool），
// 工作区一删，面板就报「没找到 qchem 项目目录」。现在安装时把 qchem/ 复制到
// %LOCALAPPDATA%\dsh-chem\qchem-root\qchem（机器级运行时，和 venv 同一个地方，
// 删源码、重装插件都不影响），所以那一份排在源码路径之前。
// 想换位置仍然可以用 QCOLM_HOME 覆盖，它永远第一优先。
function localAppData() {
  return process.env.LOCALAPPDATA || join(process.env.USERPROFILE || '.', 'AppData', 'Local')
}

export function qchemCandidates() {
  const list = []
  if (process.env.QCOLM_HOME) list.push(process.env.QCOLM_HOME)
  list.push(join(localAppData(), 'dsh-chem', 'qchem-root'))
  if (process.env.USERPROFILE) list.push(join(process.env.USERPROFILE, 'chem-draw-tool'))
  list.push('D:\\成果存放—学术\\chem-draw-tool')
  return list
}

export function qchemRoot() {
  for (const root of qchemCandidates()) {
    if (!root) continue
    try { if (existsSync(join(root, 'qchem', 'ui', 'server.py'))) return root } catch (error) { /* 试下一个 */ }
  }
  return null
}

export function startBridge(ctx) {
  let clientMountedAt = 0
  let clientReport = null

  const answer = (response, statusCode, body, type = 'application/json') => {
    response.writeHead(statusCode, {
      'content-type': type,
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'cache-control': 'no-store',
    })
    response.end(body)
  }

  // 路由体单独放一个 async 函数里，外面统一接住 rejection。
  // 之前是把 async 函数直接交给 createServer：Node 15 起未处理的 rejection 默认
  // 会终止进程，于是面板里一次畸形请求（或客户端中途断开）就能把整个 DSH 带走。
  // -------------------------------------------------------------- qchem 进程代管
  //
  // 能量计算界面是独立的 Python 服务。这里只做三件事：
  //   1) 找到项目根（环境变量 QCOLM_HOME 优先，其次常见位置）；
  //   2) 端口上已经有活人就复用，没有就 spawn 一个并等它就绪；
  //   3) 失败时把「为什么」写成人话交给路由层，不要在面板里抛堆栈。
  let qchemChild = null
  let qchemBase = null
  let qchemPending = null

  // qchemRoot()/qchemCandidates() 在模块顶部定义：安装副本优先，源码目录只兜底。

  const qchemAlive = async (base) => {
    try {
      const probe = await fetch(base + '/api/state', { signal: AbortSignal.timeout(900) })
      return probe.ok
    } catch (error) { return false }
  }

  const ensureQchem = async () => {
    if (qchemBase && await qchemAlive(qchemBase)) return qchemBase
    if (qchemPending) return qchemPending
    qchemPending = (async () => {
      const root = qchemRoot()
      if (!root) {
        throw new Error('没找到 qchem 项目目录（找过：' + qchemCandidates().filter(Boolean).join(' ; ') + '）。安装副本应在 ' + join(localAppData(), 'dsh-chem', 'qchem-root') + '；要换位置就设环境变量 QCOLM_HOME 指到含 qchem/ui/server.py 的目录')
      }
      for (const port of QCOLM_PORTS) {
        const base = 'http://127.0.0.1:' + port
        if (await qchemAlive(base)) { qchemBase = base; return base }
      }
      let python = process.env.QCOLM_PY
      if (!python) {
        try { python = status().python } catch (error) { python = null }
      }
      if (!python) python = 'python'
      const script = join(root, 'qchem', 'ui', 'server.py')
      qchemChild = spawn(python, [script, '--port', String(QCOLM_PORTS[0]), '--no-open'], {
        cwd: root,
        windowsHide: true,
        stdio: 'ignore',
        env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', QCOLM_PY: python },
      })
      qchemChild.on('error', () => { qchemChild = null })
      qchemChild.on('exit', () => { qchemChild = null })
      if (qchemChild.unref) qchemChild.unref()
      for (let i = 0; i < 50; i += 1) {
        await new Promise((done) => setTimeout(done, 400))
        if (await qchemAlive('http://127.0.0.1:' + QCOLM_PORTS[0])) {
          qchemBase = 'http://127.0.0.1:' + QCOLM_PORTS[0]
          return qchemBase
        }
      }
      throw new Error('服务起来后 20 秒内没响应（python = ' + python + '）')
    })()
    try { return await qchemPending } finally { qchemPending = null }
  }

  // -------------------------------------------------------------- 投递到会话
  //
  // 这个按钮以前只把画布写进 handoff.json，然后 toast「已发送 N 个结构到对话」。
  // 对话里其实什么都不会发生：agent 不主动调 chem_workspace(handoff) 就永远看不到，
  // 而它没有理由主动调。按钮名字承诺的是「发过去」，落盘只是「放到那儿」。
  //
  // DSH 的 Agent handle 提供 followup()：把一条 user-role 消息排进 durable inbox
  // 并唤醒 driver（README 原话：queues an ordinary next-turn prompt and wakes the
  // driver）。这才是投递。inject() 不唤醒，所以不用它。
  //
  // 难点是「投给哪个会话」：侧栏是跨源 iframe，Panel 也不接收 props，拿不到
  // session id。于是按 请求带的 session → 唯一 live agent 依次退让；有多个又没
  // 指名时不猜，如实报 ambiguous 让前端把话说清楚。
  const agentRegistry = () => {
    try { if (ctx && typeof ctx.get === 'function') { const found = ctx.get('agents'); if (found) return found } } catch (error) { /* 服务未挂载 */ }
    try { return (ctx && ctx.agents) || null } catch (error) { return null }
  }

  const sessionIdOf = (agent) => {
    try { return String((agent && agent.session && agent.session.id) || '') } catch (error) { return '' }
  }

  const pickAgent = (wanted) => {
    const registry = agentRegistry()
    if (!registry || typeof registry.list !== 'function') return { agent: null, reason: 'no-agent-service' }
    let list = []
    try { list = registry.list() || [] } catch (error) { list = [] }
    if (wanted && typeof registry.get === 'function') {
      try { const exact = registry.get(wanted); if (exact) return { agent: exact, reason: 'requested', total: list.length } } catch (error) { /* 继续退让 */ }
    }
    if (!list.length) return { agent: null, reason: 'no-live-agent' }
    if (list.length === 1) return { agent: list[0], reason: 'only-one', total: 1 }
    return {
      agent: null, reason: 'ambiguous', total: list.length,
      sessions: list.map(sessionIdOf).filter(Boolean),
    }
  }

  // 一条投递该长什么样：结构性事实，而不是「用户点了个按钮」。桥不生产化学，但画布
  // doc 里已经有原子、氢和键，所以分子式与分子量用 model.js 的纯函数直接算；SMILES
  // 只能问引擎，按片段逐个导，导不出来就把那一段降级成原子/键数。
  const exportSmiles = async (frag, name) => {
    try {
      const res = await call('edit', { action: 'export', mol: fragToMolblock(frag, name), format: 'smiles' })
      return (res && res.ok && res.data && res.data.text) ? String(res.data.text).trim() : ''
    } catch (error) { return '' }
  }

  const deliver = async (payload) => {
    const wanted = String(payload.session || payload.sessionId || '').trim()
    const picked = pickAgent(wanted)
    if (!picked.agent) {
      return { delivered: false, reason: picked.reason, total: picked.total || 0, sessions: picked.sessions || [] }
    }
    const doc = payload.doc || {}
    const parts = fragments(doc)
    const labels = Array.isArray(payload.labels) ? payload.labels.map((x) => String(x || '').trim()) : []
    const LIMIT = 6
    const rows = []
    for (let i = 0; i < Math.min(parts.length, LIMIT); i += 1) {
      const frag = parts[i]
      const shape = { atoms: frag.atoms, bonds: frag.bonds }
      let formula = ''
      let mass = 0
      try { formula = formulaOf(shape); mass = massOf(shape) } catch (error) { formula = ''; mass = 0 }
      rows.push({
        index: i + 1,
        label: labels[i] || '',
        formula,
        mass,
        smiles: await exportSmiles(frag, 'handoff-' + (i + 1)),
        atoms: frag.atoms.length,
        bonds: frag.bonds.length,
      })
    }
    const lines = ['【画布快照】rev ' + (Number(payload.rev) || 0) + ' · ' + parts.length + ' 个结构']
    for (const row of rows) {
      const bits = []
      if (row.label) bits.push(row.label)
      if (row.formula) bits.push(row.formula)
      if (row.mass > 0) bits.push(row.mass.toFixed(2) + ' g/mol')
      if (row.smiles) bits.push('SMILES ' + row.smiles)
      else bits.push(row.atoms + ' 原子 / ' + row.bonds + ' 键（结构式未导出）')
      lines.push((rows.length > 1 ? row.index + '. ' : '') + bits.join(' · '))
    }
    if (parts.length > rows.length) lines.push('另有 ' + (parts.length - rows.length) + ' 个结构未列出')
    if (payload.note) lines.push('备注：' + String(payload.note).slice(0, 300))
    lines.push('—— 右侧化学面板同步的画布上下文，供后续对话参考；本条不需要回应。')
    // inject 而不是 followup：followup 会唤醒 driver 立刻开一轮，用户点一下按钮就要等
    // 一次完整推理。inject 只把内容放进 inbox，下一次真有提问时它自然被带上。
    //
    // role 必须显式给 'user'：DSH 运行时收消息不校验，落盘也是原样写进
    // user/message 事件；但下次读取历史时加载器按 MESSAGE_ROLE_BY_TYPE 要求
    // data.role === 'user'，缺了这条整条会话被判 corrupt、历史直接打不开
    // （2026-12-04 本机实测：4 条缺 role 的快照事件废掉了一个会话）。
    try {
      picked.agent.inject({
        role: 'user',
        content: [{ type: 'text', text: lines.join('\n') }],
        source: { kind: 'user' },
      })
    } catch (error) {
      return { delivered: false, reason: 'inject-failed', message: String((error && error.message) || error) }
    }
    return { delivered: true, session: sessionIdOf(picked.agent), via: picked.reason, structures: parts.length, listed: rows.length }
  }

  const handle = async (request, response) => {
    if (request.method === 'OPTIONS') { answer(response, 204, ''); return }
    const url = new URL(request.url || '/', 'http://127.0.0.1')

    if (url.pathname === '/health') {
      // caps 是给客户端探测用的：插件重挂时旧桥未必立刻释放（同一进程里
      // 可能同时有 2–3 个实例在听），客户端据此优先选带 CORS 反代的新实例。
      answer(response, 200, JSON.stringify({ ok: true, plugin: PLUGIN_ID, caps: ['qchem-cors'] }))
      return
    }
    if (url.pathname === '/state') {
      const info = status()
      const latest = newestPng(artifactRoot())
      // 能力探测：面板据此决定「识别图片」是可用、降级、还是直接说明原因。
      // 以前这些判断散在前端 try/catch 里，失败只表现为一个转圈。
      const engines = join(localAppData(), 'chem-draw-tool', 'engines')
      const has = (name) => { try { return existsSync(join(engines, name)) } catch (error) { return false } }
      const ocr = has('decimer') && has('molvec') ? 'full'
        : (has('decimer') || has('molvec') || has('molscribe') ? 'partial' : 'none')
      answer(response, 200, JSON.stringify({
        plugin: PLUGIN_ID,
        runtime: { ok: info.ready, python: info.python, packages: info.packages },
        tools: Array.from(TOOLS),
        artifacts: latest ? 1 : 0,
        latest: latest ? basename(latest) : null,
        client_mounted: clientMountedAt ? new Date(clientMountedAt).toISOString() : null,
        client_report: clientReport,
        capabilities: {
          ocr,
          opsin: has('opsin'),
          qchem: Boolean(qchemRoot()),
          imageFormats: ['png', 'svg', 'pdf', 'tif', 'eps'],
          fileFormats: ['mol', 'cdxml', 'sdf', 'smiles', 'inchi'],
        },
        // 「发送到对话」能不能真送达，取决于这里。面板和排查都靠它：
        // available=false 说明宿主没暴露 agent 服务，live=0 说明当前没有打开的会话。
        conversation: (() => {
          const registry = agentRegistry()
          if (!registry || typeof registry.list !== 'function') return { available: false, reason: 'no-agent-service' }
          let list = []
          try { list = registry.list() || [] } catch (error) { list = [] }
          return { available: true, live: list.length, sessions: list.map(sessionIdOf).filter(Boolean) }
        })(),
      }))
      return
    }
    if (url.pathname === '/client-mounted') {
      clientMountedAt = Date.now()
      const steps = url.searchParams.get('steps')
      if (steps) {
        clientReport = { at: new Date(clientMountedAt).toISOString(), steps: steps.slice(0, 4000) }
        try {
          const dir = join(process.env.LOCALAPPDATA || '', 'dsh-chem', 'logs')
          mkdirSync(dir, { recursive: true })
          appendFileSync(join(dir, 'panel.log'),
                         new Date(clientMountedAt).toISOString() + ' ' + steps + '\n')
        } catch (error) { /* 日志写不进不该影响面板 */ }
      }
      answer(response, 200, JSON.stringify({ ok: true, at: clientMountedAt }))
      return
    }
    if (url.pathname === '/latest.png' || url.pathname === '/artifact') {
      let target = null
      if (url.pathname === '/latest.png') {
        target = newestPng(artifactRoot())
      } else {
        const root = artifactRoot()
        const task = String(url.searchParams.get('task') || '')
        const name = String(url.searchParams.get('name') || '')
        if (!root || task.includes('..') || name.includes('..')
            || !/^[\w.\-]+$/.test(task) || !ARTIFACT_TYPES[extname(name).toLowerCase()]) {
          answer(response, 400, 'bad artifact name', 'text/plain')
          return
        }
        target = join(root, task, name)
      }
      if (!target) { answer(response, 404, 'no artifact yet', 'text/plain'); return }
      try {
        // 以前这里写死 image/png：产物墙上的 svg/mol/docx 一律被当图片发出去，浏览器只能当裂图。
        const type = url.pathname === '/latest.png'
          ? 'image/png'
          : (ARTIFACT_TYPES[extname(target).toLowerCase()] || 'application/octet-stream')
        answer(response, 200, readFileSync(target), type)
      } catch (error) {
        answer(response, 404, 'no such artifact', 'text/plain')
      }
      return
    }
    if (url.pathname === '/artifacts') {
      const root = artifactRoot()
      const limit = Math.min(40, Number(url.searchParams.get('limit')) || 12)
      const rows = []
      if (root && existsSync(root)) {
        for (const task of readdirSync(root)) {
          let stat
          try { stat = statSync(join(root, task)) } catch (error) { continue }
          if (!stat.isDirectory()) continue
          for (const name of readdirSync(join(root, task))) {
            if (!/\.(png|jpe?g|svg|docx|pptx|xlsx|pdf|cdxml|sdf|mol|xyz|csv)$/i.test(name)) continue
            const full = join(root, task, name)
            let info
            try { info = statSync(full) } catch (error) { continue }
            rows.push({ task, name, path: full, bytes: info.size, mtime: info.mtimeMs })
          }
        }
      }
      rows.sort((a, b) => b.mtime - a.mtime)
      answer(response, 200, JSON.stringify({ ok: true, total: rows.length, items: rows.slice(0, limit) }))
      return
    }
    // Workspace files for the panel's file list. Only chemistry-ish suffixes, only
    // three levels deep, skipping the trees that would make this slow.
    if (url.pathname === '/files') {
      const workdir = String((ctx && ctx.cwd) || process.cwd())
      const allowed = new Set(['.mol', '.sdf', '.cdxml', '.cdx', '.smi', '.smiles', '.inchi',
        '.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'])
      const skip = new Set(['node_modules', '.git', '.history', 'dist', 'build', '__pycache__'])
      const rows = []
      const walk = (dir, depth) => {
        if (depth > 3 || rows.length >= 400) return
        let entries
        try { entries = readdirSync(dir, { withFileTypes: true }) } catch (error) { return }
        for (const entry of entries) {
          if (rows.length >= 400) return
          if (entry.name.startsWith('.') || skip.has(entry.name)) continue
          const full = join(dir, entry.name)
          if (entry.isDirectory()) { walk(full, depth + 1); continue }
          if (!allowed.has(extname(entry.name).toLowerCase())) continue
          let info
          try { info = statSync(full) } catch (error) { continue }
          rows.push({ name: entry.name, path: full, rel: relative(workdir, full),
            bytes: info.size, mtime: info.mtimeMs })
        }
      }
      walk(workdir, 0)
      rows.sort((a, b) => b.mtime - a.mtime)
      answer(response, 200, JSON.stringify({ ok: true, workdir, total: rows.length, items: rows }))
      return
    }
    // Read one workspace file for the panel. Text comes back as text, images as
    // base64, and the path must stay inside the workspace.
    if (url.pathname === '/read' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const workdir = resolve(String((ctx && ctx.cwd) || process.cwd()))
      const full = resolve(workdir, String(payload.path || ''))
      if (full !== workdir && !full.startsWith(workdir + sep)) {
        answer(response, 400, JSON.stringify({ ok: false, error: 'path-outside-workspace' }))
        return
      }
      if (!existsSync(full)) {
        answer(response, 404, JSON.stringify({ ok: false, error: 'no-such-file' }))
        return
      }
      const ext = extname(full).toLowerCase()
      const isImage = ['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.tif', '.tiff'].includes(ext)
      try {
        const body = isImage
          ? { ok: true, kind: 'image', ext, base64: readFileSync(full).toString('base64') }
          : { ok: true, kind: 'text', ext, text: readFileSync(full, 'utf8') }
        answer(response, 200, JSON.stringify(body))
      } catch (error) {
        answer(response, 500, JSON.stringify({ ok: false, error: String((error && error.message) || error) }))
      }
      return
    }
    if (url.pathname === '/call' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const tool = String(payload.tool || payload.verb || '')
      const args = (payload.args && typeof payload.args === 'object') ? payload.args : {}
      const name = tool.startsWith('chem_') ? tool : 'chem_' + tool
      if (!TOOLS.has(name)) {
        answer(response, 400, JSON.stringify({ ok: false, failure: {
          code: 'E01', message: '面板只能调用已注册的 chem_* 工具', tool,
          known: Array.from(TOOLS) } }))
        return
      }
      const started = Date.now()
      // bin/chem.py takes the bare subcommand ("props"), while the tool surface is
      // "chem_props"; forwarding the prefixed name returned "unknown subcommand".
      const verb = name.replace(/^chem_/, '')
      const result = await call(verb, args, { timeoutMs: Number(payload.timeoutMs) || 180000 })
      answer(response, 200, JSON.stringify({ ...result, tool: name, elapsed_ms: Date.now() - started }))
      return
    }
    // 自检通道：和 CLI 同一条路，只多了 HTTP 外壳。/probe 报运行时能不能跑，
    // /selfcheck 跑全套断言。面板的「自检」按钮打这里。
    if (url.pathname === '/probe' || url.pathname === '/selfcheck') {
      const verb = url.pathname === '/probe' ? 'probe' : 'selfcheck'
      const started = Date.now()
      try {
        const result = await call(verb, {}, { timeoutMs: 120000 })
        answer(response, 200, JSON.stringify({ ...result, verb, elapsed_ms: Date.now() - started }))
      } catch (error) {
        answer(response, 200, JSON.stringify({ ok: false, verb,
          error: String((error && error.message) || error), elapsed_ms: Date.now() - started }))
      }
      return
    }
    // 诊断：一眼看出坏在哪一环（桥 / 引擎 / 画布 / qchem / 产物墙），不翻日志。
    if (url.pathname === '/diag') {
      const info = status()
      let canvas = null
      try {
        const doc = readCanvas()
        canvas = { rev: doc.rev, atoms: (doc.doc.atoms || []).length, bonds: (doc.doc.bonds || []).length }
      } catch (error) { canvas = { error: String((error && error.message) || error) } }
      let qchem = null
      try {
        const root = qchemRoot()
        const server = [join(root, 'ui', 'server.py'), join(root, 'qchem', 'ui', 'server.py')]
          .filter((candidate) => existsSync(candidate))
        qchem = { root, server: server[0] || null }
      } catch (error) { qchem = { error: String((error && error.message) || error) } }
      const products = artifactRoot()
      answer(response, 200, JSON.stringify({
        ok: true,
        plugin: PLUGIN_ID,
        ports: PORTS,
        bridge: { pid: process.pid, uptime_s: Math.round(process.uptime()) },
        engine: { ok: info.ready, python: info.python, packages: info.packages },
        canvas,
        qchem,
        artifacts: { root: products, exists: !!(products && existsSync(products)) },
        client: {
          mounted_at: clientMountedAt ? new Date(clientMountedAt).toISOString() : null,
          report: clientReport,
        },
        tools: Array.from(TOOLS),
      }))
      return
    }
    // 文档直插：把结构按版面宽度写进 docx/pptx，落在产物目录 artifacts/office/ 下。
    // 说明：写进去的是按 85 mm / 600 dpi 渲染的位图，不是 OLE 对象——
    // python-docx/pptx 没有 OLE 能力，这一层要真「双击可编辑」得走 Word COM。
    if (url.pathname === '/office' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const kind = String(payload.kind || 'docx').toLowerCase() === 'pptx' ? 'pptx' : 'docx'
      const smiles = String(payload.smiles || '').trim()
      if (!smiles) {
        answer(response, 400, JSON.stringify({ ok: false, failure: { code: 'no-structure', message: '没有可写入的结构' } }))
        return
      }
      const root = artifactRoot()
      const dir = root ? join(root, 'office') : null
      if (!dir) {
        answer(response, 500, JSON.stringify({ ok: false, failure: { code: 'no-localappdata', message: '拿不到产物目录' } }))
        return
      }
      try { mkdirSync(dir, { recursive: true }) } catch (error) { /* 已存在 */ }
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
      const out = join(dir, kind + '-' + stamp + '.' + kind)
      const result = await call('office', {
        action: kind, out, path: out, file: out, smiles,
        title: String(payload.title || '结构式'), caption: String(payload.caption || ''),
        widthMm: Number(payload.widthMm) || 85, dpi: Number(payload.dpi) || 600,
      }, { timeoutMs: 180000 })
      let size = null
      try { size = statSync(out).size } catch (error) { size = null }
      answer(response, 200, JSON.stringify({ ...result, kind, path: out, bytes: size }))
      return
    }
    if (url.pathname === '/dev/watch') {
      answer(response, 200, JSON.stringify({ ok: true, ...webSignature() }))
      return
    }
    if (url.pathname === '/editor' || url.pathname === '/') {
      // iframe 地址里带不带 session，决定「发送到对话」能不能指名投递（同时开着
      // 多个会话时不带就只能报 ambiguous）。面板投错会话或没反应时，这一行是唯一
      // 能分清「Panel 没拿到 sessionId」和「拿到了但用户还没点过按钮」的证据。
      try { bootLog('editor session=' + (url.searchParams.get('session') || '-')) } catch (error) { /* 记日志不许影响供页 */ }
      try {
        const body = readFileSync(join(WEB_DIR, 'editor.html'))
        answer(response, 200, body, WEB_TYPES['.html'])
      } catch (error) {
        answer(response, 500, 'editor.html 不在插件里：' + String(error.message), 'text/plain')
      }
      return
    }
    if (url.pathname.startsWith('/web/')) {
      const name = url.pathname.slice('/web/'.length)
      // 允许一级以上的子目录（前端是 ES Module 分层的），但不允许跳出 WEB_DIR。
      if (!/^[A-Za-z0-9._\-/]+$/.test(name) || name.includes('..') || name.startsWith('/')) {
        answer(response, 400, 'bad asset name', 'text/plain')
        return
      }
      const ext = name.slice(name.lastIndexOf('.'))
      const type = WEB_TYPES[ext]
      if (!type) { answer(response, 404, 'unsupported asset type', 'text/plain'); return }
      const target = resolve(join(WEB_DIR, name))
      if (!target.startsWith(resolve(WEB_DIR) + sep)) {
        answer(response, 400, 'bad asset path', 'text/plain')
        return
      }
      try {
        answer(response, 200, readFileSync(target), type)
      } catch (error) {
        answer(response, 404, 'no such asset: ' + name, 'text/plain')
      }
      return
    }
    // ---------------------------------------------------------- 多分子工作区
    //
    // 画布的真身在 canvas.json（编解码见 lib/canvas.js）。面板每 1.5 s 读一次，
    // agent 用 chem_workspace 工具读写同一份，所以两边看到的是同一张画布。
    if (url.pathname === '/canvas' && request.method === 'GET') {
      const state = readCanvas()
      answer(response, 200, JSON.stringify({
        ok: true, rev: state.rev, doc: state.doc,
        updatedAt: state.updatedAt, source: state.source, labels: state.labels,
      }))
      return
    }
    if (url.pathname === '/canvas' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const result = writeCanvas(payload.doc, {
        expectedRev: payload.rev, source: payload.source || 'panel', labels: payload.labels,
      })
      answer(response, result.ok ? 200 : 409, JSON.stringify(result))
      return
    }
    // 画布历史：只看和回退两条。回退也走 writeCanvas，所以「退回去」本身
    // 又是一版新 rev，能再退回来，不会把人卡死。
    if (url.pathname === '/canvas/history' && request.method === 'GET') {
      answer(response, 200, JSON.stringify({ ok: true, items: listHistory(20) }))
      return
    }
    if (url.pathname === '/canvas/rollback' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      answer(response, 200, JSON.stringify(rollbackCanvas(Number(payload.rev))))
      return
    }
    if (url.pathname === '/handoff' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const result = writeHandoff(payload.doc, { rev: payload.rev, labels: payload.labels, note: payload.note })
      // 先落盘再投递：投递失败时 agent 仍能用 chem_workspace(handoff) 拿到这份数据，
      // 所以两个结果分开报，前端才知道该说「已发送」还是「存了但没送进对话」。
      const delivery = result.ok ? await deliver(payload) : null
      answer(response, 200, JSON.stringify({ ...result, delivery }))
      return
    }
    if (url.pathname === '/edit' && request.method === 'POST') {
      const raw = await readBody(request)
      let payload = {}
      try { payload = JSON.parse(raw) } catch { payload = {} }
      const action = String(payload.action || '')
      if (!EDIT_ACTIONS.has(action)) {
        answer(response, 400, JSON.stringify({ ok: false, failure: {
          code: 'E01', message: '面板编辑器只能发这几种 action', action,
          known: Array.from(EDIT_ACTIONS) } }))
        return
      }
      const started = Date.now()
      const result = await call('edit', payload, { timeoutMs: Number(payload.timeoutMs) || 240000 })
      answer(response, 200, JSON.stringify({ ...result, action, elapsed_ms: Date.now() - started }))
      return
    }
    // ------------------------------------------------------------ qchem 面板
    //
    // 能量计算界面是另一个进程（Python 标准库 HTTP 服务）。右栏 iframe 既不能跨源
    // 直连它，也没法自己拉起进程，所以由桥代管：按需 spawn，再把 /qchem/* 原样转发。
    // 面板因此只认一个地址（桥的端口），端口漂移 / CORS / 进程没起都在这一层兜住。
    // 一键叫起独立窗口：面板跑在浏览器沙箱里，起不了进程，只能请宿主代劳。
    // 先确保服务在（不在就顺带 spawn），再用系统默认浏览器打开它的独立布局。
    // 注意：这条必须排在下面的 /qchem/ 反代之前，否则会被当成静态路径转给 Python。
    if (url.pathname === '/qchem/open') {
      // ui=1：来自面板的隐藏 iframe，回 HTML 并用 postMessage 报结果；
      //        不带就回 JSON，给测试和命令行用。
      // dry=1：只算地址不开窗。自动化测试用，免得每次跑测试都弹窗。
      const wantUi = url.searchParams.get('ui') === '1'
      const dry = url.searchParams.get('dry') === '1'
      // 面板点了没反应时，这行日志是唯一能分清「请求没到」还是「开窗失败」的证据。
      const trace = (payload) => {
        try {
          const dir = join(process.env.LOCALAPPDATA || '', 'dsh-chem', 'logs')
          mkdirSync(dir, { recursive: true })
          appendFileSync(join(dir, 'panel.log'), new Date().toISOString() + ' [qchem-open] ' + payload + '\n')
        } catch (error) { /* 日志写不进不该影响开窗 */ }
      }
      let qbase
      try {
        qbase = await ensureQchem()
      } catch (error) {
        const message = String((error && error.message) || error)
        trace(JSON.stringify({ ok: false, ui: wantUi, dry, error: message }))
        if (wantUi) { answer(response, 503, openPage({ ok: false, message }), 'text/html; charset=utf-8'); return }
        answer(response, 503, JSON.stringify({ ok: false, message }))
        return
      }
      const target = qbase + '/'
      if (dry) {
        trace(JSON.stringify({ ok: true, ui: wantUi, dry, url: target }))
        if (wantUi) { answer(response, 200, openPage({ ok: true, url: target, opened: false, dry: true }), 'text/html; charset=utf-8'); return }
        answer(response, 200, JSON.stringify({ ok: true, url: target, opened: false, dry: true }))
        return
      }
      const launched = openBrowserWindow(target, qbase)
      const result = { ok: true, url: target, ...launched }
      trace(JSON.stringify(result))
      if (wantUi) { answer(response, 200, openPage(result), 'text/html; charset=utf-8'); return }
      answer(response, 200, JSON.stringify(result))
      return
    }
    if (url.pathname === '/qchem') {
      // 少一个斜杠，相对路径就会解析到 /api/state 而不是 /qchem/api/state。
      response.writeHead(302, { location: '/qchem/' + (url.search || '') })
      response.end()
      return
    }
    if (url.pathname.startsWith('/qchem/')) {
      // 预检：面板跑在 dsh-app://app，跨源 POST 会先问 OPTIONS。
      if (request.method === 'OPTIONS') {
        response.writeHead(204, {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
        })
        response.end()
        return
      }
      let qbase
      try {
        qbase = await ensureQchem()
      } catch (error) {
        const why = String((error && error.message) || error)
        answer(response, 503,
          '<!doctype html><meta charset="utf-8"><body style="font:14px/1.6 system-ui;padding:22px;color:#1a202c">'
          + '<b>能量计算服务没能启动</b><p style="color:#c53030">' + why.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c])) + '</p>'
          + '<p style="color:#64748b">安装副本应在 <code>%LOCALAPPDATA%\\dsh-chem\\qchem-root</code>（随插件安装；删源码目录不影响）。'
          + '手动启动：在那个目录运行 <code>python qchem\\ui\\server.py --no-open</code>；要换位置就设环境变量 QCOLM_HOME。</p></body>',
          'text/html; charset=utf-8')
        return
      }
      const rest = url.pathname.slice('/qchem'.length) + (url.search || '')
      const init = { method: request.method }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        init.body = await readBody(request)
        init.headers = { 'content-type': String(request.headers['content-type'] || 'application/json') }
      }
      const upstream = await fetch(qbase + rest, init)
      const bytes = Buffer.from(await upstream.arrayBuffer())
      response.writeHead(upstream.status, {
        'content-type': upstream.headers.get('content-type') || 'application/octet-stream',
        'cache-control': 'no-store',
        // 面板在 dsh-app://app 源下读这个反代；没有 ACAO 时浏览器会拦掉响应，
        // 于是能量页永远判「服务没能启动」（2026-11-22 实测：/state 有 *, /qchem/* 没有）。
        'access-control-allow-origin': '*',
      })
      response.end(bytes)
      return
    }
    answer(response, 404, JSON.stringify({ ok: false, message: 'not found' }))
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      try {
        answer(response, 500, JSON.stringify({ ok: false, message: String((error && error.message) || error) }))
      } catch (nested) {
        // 连 500 都发不出去（连接已断），只能丢掉这个请求；绝不能让它冒到进程级。
      }
    })
  })

  // An explicit port lets a test (or a second profile) own its bridge instead of
  // discovering whichever host happens to be holding 37373: the first version of
  // w11 talked to the already-running DSH host and "failed" against old code.
  // port: 0 asks the OS for a free one, which is what a test should use.
  // Reading ctx.port directly throws on a live cordis context ("cannot get
  // property \"port\" without inject"), and that throw escaped before listen()
  // ran -- the whole bridge died on a property probe, so the panel never had a
  // host to talk to. The port is an optional test-only override; never let the
  // probe itself throw.
  let fixed = null
  if (ctx) {
    let raw
    try { raw = (typeof ctx.get === 'function') ? ctx.get('port') : undefined } catch { raw = undefined }
    if (raw === undefined || raw === null) {
      try { raw = ctx.port } catch { raw = undefined }
    }
    // 只认真正的端口号。以前直接 Number(raw)：宿主里 ctx.get('port') 若返回的是某个服务对象，
    // Number(obj) 得 NaN，server.listen(NaN) 同步抛 RangeError，这个 throw 越过了 listen 的 try，
    // 桥直接没起来，面板上一句「引擎不可用」，日志里什么都没有（2026-11-20 实测）。
    if (typeof raw === 'number' || (typeof raw === 'string' && /^\\d+$/.test(raw))) {
      const parsed = Number(raw)
      if (Number.isInteger(parsed) && parsed > 0 && parsed < 65536) fixed = parsed
    }
  }
  const ports = (fixed === null) ? PORTS : [fixed]
  bootLog('start: pid=' + process.pid + ' ports=' + ports.join(',') + ' fixed=' + (fixed === null ? 'no' : fixed))
  let attempt = 0
  let boundPort = null
  const listen = () => {
    if (attempt >= ports.length) {
      bootLog('give-up: all ports busy [' + ports.join(',') + ']')
      ctx?.logger?.warn?.('[dsh-chem] the panel bridge could not bind any port')
      return
    }
    const port = ports[attempt]
    server.once('error', (error) => {
      bootLog('bind-failed ' + port + ' ' + String((error && error.code) || error))
      attempt += 1
      listen()
    })
    server.listen(port, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') boundPort = address.port
      bootLog('bound ' + boundPort)
      ctx?.logger?.info?.('[dsh-chem] panel bridge on ' + boundPort)
    })
  }
  listen()
  return { close: () => server.close(), port: () => (boundPort === null ? ports[attempt] : boundPort) }
}

;(() => {
// dsh-chem — 右栏「化学绘图」面板（壳层）。
//
// 这一层刻意做薄：注册入口 + 一个 iframe + 把宿主主题转发进去 + 替 iframe 弹
// 「另存为」。所有界面都在 iframe 里（桥供的 /web/app），因为：
//   · 跨源 iframe 读不到宿主的 CSS 变量，也读不到父页 DOM，只有 postMessage；
//   · 面板重挂比改 iframe 里的代码贵 —— 界面放里面，改一行刷新就见效。
//
// 上一版把工具栏、产物墙、诊断全都写在这一层，结果一个三元运算符的 bug 就要
// 重启宿主才能验，而且窄栏里三套界面互相挤。现在这里只有 200 行。

const PLUGIN_ID = 'dsh-chem'
const PORTS = [37373, 37374, 37375, 37376]

let cachedBase = null

async function discover() {
  if (cachedBase) return cachedBase
  let fallback = null
  for (const port of PORTS) {
    const base = 'http://127.0.0.1:' + port
    try {
      const response = await fetch(base + '/health', { signal: AbortSignal.timeout(1200) })
      if (!response.ok) continue
      const body = await response.json()
      if (!body || body.plugin !== PLUGIN_ID) continue
      const caps = Array.isArray(body.caps) ? body.caps : []
      if (caps.indexOf('qchem-cors') >= 0) { cachedBase = base; return base }
      if (!fallback) fallback = base
    } catch (error) { /* 这个端口不是我们的 */ }
  }
  if (fallback) { cachedBase = fallback; return fallback }
  return null
}

// 装没装上不该靠猜：模块执行报一次、apply 走完报一次，桥把步骤写进
// logs/panel.log，面板不出现时能分清"客户端没加载 / 服务拿不到 / 坐席被拒"。
async function report(steps) {
  try {
    const base = await discover()
    if (!base) return false
    await fetch(base + '/client-mounted?steps=' + encodeURIComponent(JSON.stringify(steps)), { method: 'POST' })
    return true
  } catch (error) { return false }
}

const message = (error) => String((error && error.message) || error)

// ---------------------------------------------------------------- 主题转发
// 宿主把 --dsw-* 定义在 documentElement 上；iframe 是另一个源，读不到。
// 于是把当前**解析后**的变量整包转发过去：换深浅色、换品牌色、改缩放都不用改插件。
const KNOWN_TOKENS = [
  '--dsw-alias-bg-base', '--dsw-alias-bg-layer-1', '--dsw-alias-bg-layer-2',
  '--dsw-alias-bg-layer-3', '--dsw-alias-bg-overlay', '--dsw-specific-sidebar-fill',
  '--dsw-specific-menu', '--dsw-alias-border-l1', '--dsw-alias-border-l2',
  '--dsw-alias-border-l3', '--dsw-alias-border-l4', '--dsw-alias-label-primary',
  '--dsw-alias-label-secondary', '--dsw-alias-label-tertiary', '--dsw-alias-label-caption',
  '--dsw-alias-label-primary-inverted', '--dsw-alias-brand-primary',
  '--dsw-alias-state-business-primary', '--dsw-alias-state-success-primary',
  '--dsw-alias-state-warn-primary', '--dsw-alias-state-error-primary',
  '--dsw-alias-state-idle-primary', '--dsw-alias-interactive-bg-hover',
  '--dsw-alias-interactive-bg-hover-solid', '--dsw-alias-interactive-bg-hover-accent',
  '--dsw-alias-button-info-fill', '--dsw-alias-button-ghost-active-fill',
  '--dsw-font-family', '--dsw-radius-xs', '--dsw-radius-sm', '--dsw-radius-md',
  '--dsw-radius-lg', '--dsw-radius-xl', '--dsw-focus-ring-color',
]

function parseColor(value) {
  const text = String(value || '').trim()
  let match = /^#([0-9a-f]{3,8})$/i.exec(text)
  if (match) {
    let hex = match[1]
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('')
    const int = parseInt(hex.slice(0, 6), 16)
    return { r: (int >> 16) & 255, g: (int >> 8) & 255, b: int & 255 }
  }
  match = /^rgba?\(([^)]+)\)$/i.exec(text)
  if (match) {
    const parts = match[1].split(/[\s,/]+/).filter(Boolean).map(Number)
    if (parts.length >= 3 && parts.every((n) => Number.isFinite(n))) {
      return { r: parts[0], g: parts[1], b: parts[2] }
    }
  }
  return null
}

function luminance(color) {
  const rgb = parseColor(color)
  if (!rgb) return 0.1
  const channel = (value) => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

function collectTheme() {
  const style = getComputedStyle(document.documentElement)
  const vars = {}
  for (const token of KNOWN_TOKENS) {
    const value = style.getPropertyValue(token).trim()
    if (value) vars[token] = value
  }
  // 有些版本会把整包变量都暴露在 computed style 上，能枚举就一并带上。
  try {
    for (let i = 0; i < style.length; i += 1) {
      const key = style[i]
      if (key && key.startsWith('--') && !(key in vars)) {
        const value = style.getPropertyValue(key).trim()
        if (value) vars[key] = value
      }
    }
  } catch (error) { /* 枚举不到就算了，KNOWN_TOKENS 已经够用 */ }
  const bg = vars['--dsw-alias-bg-base'] || '#151517'
  return { type: 'dsh-chem:theme', vars, theme: luminance(bg) > 0.45 ? 'light' : 'dark' }
}

// 宿主没有暴露 width，只能从面板元素量。窄栏的判定留给 iframe 自己（media query）。
function panelWidth(element) {
  try { return Math.round(element.getBoundingClientRect().width) } catch (error) { return 0 }
}

window.__ModuleLoader__.load({
  id: PLUGIN_ID,
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    // better-sidebar 的槽位用 `inject: (sessionId) => ({...})` 注入会话标识，所以
    // 面板能知道自己挂在哪个会话下。「发送到对话」要投给对的会话——同时开 4 个
    // 会话时没有这个就只能报 ambiguous——靠的就是它。设置页那份没有 sessionId，
    // 于是不带参数，桥会退让到「唯一 live agent」。
    function Panel(props) {
      // better-sidebar 的 inject 交给组件的通常是 sessionId 字符串；换版本也可能包
      // 一层对象。两种都认，认不出来就当没有——那是桥报 ambiguous 的正常路径，
      // 不是崩溃路径，所以这里不抛。
      const rawSession = props && (props.sessionId || (props.session && props.session.id))
      const sessionId = typeof rawSession === 'string'
        ? rawSession
        : String((rawSession && (rawSession.sessionId || rawSession.id)) || '')
      const [base, setBase] = React.useState(cachedBase || '')
      const [nonce, setNonce] = React.useState(0)
      const [failed, setFailed] = React.useState(false)
      const frameRef = React.useRef(null)
      const readyRef = React.useRef(false)
      // 首帧的主题只能同步算：iframe 的 src 里要带 t=，否则浅色主题会先闪一下深色。
      // 注意这里必须在任何 return 之前调用（hook 顺序不能随 base 变化而改变）。
      const [theme] = React.useState(() => {
        try { return collectTheme().theme } catch (error) { return 'dark' }
      })

      // 1) 找桥：找到才有 iframe 的地址
      React.useEffect(() => {
        let alive = true
        discover().then((found) => { if (alive) setBase(found || '') })
        return () => { alive = false }
      }, [])

      // 2) 主题：进页面时、宿主属性变化时、媒体查询变化时各发一次
      const pushTheme = React.useCallback(() => {
        const frame = frameRef.current
        if (!frame || !frame.contentWindow) return
        try { frame.contentWindow.postMessage(collectTheme(), '*') } catch (error) { /* 还没加载完 */ }
      }, [])

      React.useEffect(() => {
        if (!base) return undefined
        const observer = new MutationObserver(pushTheme)
        try {
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-color-scheme', 'class', 'style'] })
        } catch (error) { /* 观察不到就靠下面的定时器 */ }
        const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
        if (media && media.addEventListener) media.addEventListener('change', pushTheme)
        const timer = setInterval(pushTheme, 2500)
        return () => {
          observer.disconnect()
          if (media && media.removeEventListener) media.removeEventListener('change', pushTheme)
          clearInterval(timer)
        }
      }, [base, pushTheme])

      // 3) 加载失败兜底：6 秒内没有 ready 消息就给一个重试入口，
      //    而不是留一块点不动的空白。
      React.useEffect(() => {
        if (!base) return undefined
        readyRef.current = false
        setFailed(false)
        const timer = setTimeout(() => { if (!readyRef.current) setFailed(true) }, 6000)
        const onMessage = (event) => {
          const data = event && event.data
          if (!data) return
          if (data.type === 'dsh-chem:ready') { readyRef.current = true; setFailed(false) }
          if (data.type === 'dsh-chem:reload') setNonce((value) => value + 1)
        }
        window.addEventListener('message', onMessage)
        return () => { clearTimeout(timer); window.removeEventListener('message', onMessage) }
      }, [base, nonce])

      if (!base) {
        return h('div', { style: { padding: '14px 16px', fontSize: 13, lineHeight: 1.7, color: 'var(--dsw-alias-label-tertiary)' } },
          '本地服务没有响应。',
          h('br'),
          '插件可能没加载完，或者端口被占用。',
          h('br'),
          h('button', {
            style: { marginTop: 10, padding: '5px 12px', borderRadius: 8, cursor: 'pointer', color: 'inherit', background: 'transparent', border: '.5px solid currentColor' },
            onClick: () => { cachedBase = null; discover().then((found) => setBase(found || '')) },
          }, '重试'))
      }

      const src = base + '/editor?embed=1&v=' + nonce + '&t=' + theme
        + (sessionId ? '&session=' + encodeURIComponent(sessionId) : '')
      return h('div', { style: { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, position: 'relative' } },
        h('iframe', {
          ref: frameRef,
          title: '化学面板',
          src,
          onLoad: () => { pushTheme(); setTimeout(pushTheme, 240) },
          style: {
            flex: '1 1 auto', width: '100%', minHeight: 0, border: 'none', display: 'block',
            background: 'var(--dsw-alias-bg-base)', colorScheme: 'normal',
          },
        }),
        failed
          ? h('div', {
              style: {
                position: 'absolute', left: 12, right: 12, bottom: 12, padding: '10px 12px',
                borderRadius: 10, fontSize: 12, lineHeight: 1.6,
                background: 'var(--dsw-alias-bg-layer-2)',
                border: '.5px solid var(--dsw-alias-border-l2)',
                color: 'var(--dsw-alias-label-primary)',
              },
            },
              '面板 6 秒内没有报告就绪。可能是前端文件没供上（看 /web/app/main.js）或脚本报错。',
              h('div', { style: { marginTop: 8, display: 'flex', gap: 8 } },
                h('button', {
                  style: { padding: '4px 10px', borderRadius: 7, cursor: 'pointer', color: 'inherit', background: 'transparent', border: '.5px solid currentColor' },
                  onClick: () => setNonce((value) => value + 1),
                }, '重新加载')))
          : null)
    }

    const plugin = {
      name: PLUGIN_ID,
      inject: ['slots'],
      apply(ctx) {
        const steps = []
        const note = (step) => { steps.push(step); void report(steps) }
        const TAB_ID = PLUGIN_ID + '/panel'
        const TAB_KIND = 'chem'

        const declare = (scope) => {
          try {
            scope.effect(() => scope.sidebarRightTabs.register({
              id: TAB_ID,
              kind: TAB_KIND,
              priority: 'builtin',
              title: () => '化学绘图',
              guide: [{
                id: 'panel',
                order: 25,
                title: () => '化学绘图',
                description: () => '画结构、看产物、把结构送进对话',
              }],
            }))
            note('type:ok')
          } catch (error) {
            note('type:err:' + message(error))
          }
          // 正文槽位必须用插件自己的 ctx.slots 注册：注入作用域里没有 slots。
          // key 同时试 type id 与 kind（槽位派发两种写法都出现过）。
          try {
            for (const slotKey of [TAB_ID, TAB_KIND]) {
              ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
                {
                  name: 'sidebar.right.pane.tab',
                  key: slotKey,
                  // better-sidebar 是用 `inject: (sessionId) => ({...})` 把会话标识交给
                  // 组件的（同目录的 NativeTabBody 就这么拿）。不声明它，面板就不知道
                  // 自己挂在哪个会话下，「发送到对话」在多个会话同时开着时只能报
                  // ambiguous —— 那是这个按钮看起来"没用"的另一半原因。
                  inject: (sessionId) => ({ sessionId }),
                },
                Panel,
              ))
            }
            note('pane:ok')
          } catch (error) {
            note('pane:err:' + message(error))
          }
        }

        if (typeof ctx.inject === 'function') {
          try {
            ctx.inject(['sidebarRightTabs'], declare)
            note('inject:queued')
          } catch (error) {
            note('inject:err:' + message(error))
          }
        } else {
          note('inject:missing')
        }

        // 兜底入口：设置页也能打开同一块面板。
        try {
          ctx.slots.inject('settings.section', () => ctx.slots.register(
            { name: 'settings.section', id: PLUGIN_ID, order: 46, label: () => '化学绘图' },
            Panel,
          ))
          note('settings:ok')
        } catch (error) {
          note('settings:err:' + message(error))
        }
      },
    }
    return plugin
  },
})

void report(['module'])

// ---------------------------------------------------------------- 保存对话框代弹
//
// iframe 是跨源的（宿主 38471 / 桥 37373），Chrome 硬禁子框架弹保存对话框：
//   SecurityError: Cross origin sub frames aren't allowed to show a file picker.
// 所以 iframe 把字节 postMessage 过来，这里弹真正的系统另存为，再把结果回过去。
if (typeof window !== 'undefined' && !window.__dshChemSaveHook) {
  window.__dshChemSaveHook = true
  window.addEventListener('message', async (event) => {
    const data = event.data
    if (!data || data.type !== 'dsh-chem:save' || typeof data.base64 !== 'string') return
    const origin = String(event.origin || '')
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)) return
    const reply = (payload) => {
      try {
        if (event.source) event.source.postMessage(
          Object.assign({ type: 'dsh-chem:save-result', id: data.id }, payload), '*')
      } catch (error) { /* 对面已经走了 */ }
    }
    if (typeof window.showSaveFilePicker !== 'function') { reply({ ok: false, reason: 'no-api' }); return }
    try {
      const binary = atob(data.base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
      const name = String(data.name || 'structure')
      const mime = String(data.mime || 'application/octet-stream')
      const ext = '.' + (name.split('.').pop() || 'bin')
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: ext.slice(1).toUpperCase(), accept: { [mime]: [ext] } }],
      })
      const writable = await handle.createWritable()
      await writable.write(new Blob([bytes], { type: mime }))
      await writable.close()
      reply({ ok: true, name: handle.name })
    } catch (error) {
      if (error && error.name === 'AbortError') { reply({ ok: false, cancelled: true }); return }
      reply({ ok: false, reason: message(error) })
    }
  })
}
})()
// 注意：以上全部包在 IIFE 里。宿主把多个插件的 client.js 拼成一段脚本，
// 顶层 const 会和别的插件撞名并让整段脚本不执行。新加任何东西都放里面。

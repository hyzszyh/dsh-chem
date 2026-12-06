// 按需可见的闸门。纯函数 + 一个 Set，不 import 任何宿主包，能脱离 DSH 直接跑测试。
//
// 由来（2026-12-06 实测）：16 个工具的 schema 序列化后 9,667 字符（约 3.4k token），
// 随每个请求注入工具面，与本次会话是否涉及化学无关。多数会话不碰化学，这份固定
// 成本就白付。闸门把它改成按需：会话里先调一次 chem_tools(action='enable')，
// 其余 16 个工具才在下一个模型 step 出现（`register(definition, { when })` 每个
// step 求值一次，false 时整段 schema 不进请求，不只是调用被拒）。
//
// 三条设计约束，改动时先读：
// 1) 只开不关。工具面是请求前缀，关回去会让 KV cache 从第一个变动的 schema 起失效，
//    重算整段（约 29k token）比省下的还贵。所以没有 disable()。
// 2) 拿不到会话标识就放行 —— 宁可多花 token，也不能让工具凭空消失。
// 3) 记住会话失败时用 latched 兜底 —— 否则闸门永远打不开，用户只能看到 UNKNOWN_TOOL。

/** 环境变量：设为 always 时退回“全部工具常驻”的旧行为（排障用）。 */
export const ENABLE_ENV = 'DSH_CHEM_TOOLS'

export function createGate(options = {}) {
  const env = options.env || ENABLE_ENV
  const alwaysOn = String(process.env[env] || '').toLowerCase() === 'always'
  const maxSessions = Number(options.maxSessions || 200)
  const sessions = new Set()
  let latched = false

  /** 会话标识。Agent 的会话 id；拿不到就返回空串，由调用方按“放行”处理。 */
  function keyOf(agent) {
    try {
      const session = agent && agent.session
      return String((session && session.id) || (agent && agent.sessionId) || '')
    } catch (error) {
      return ''
    }
  }

  /** 本会话的工具是否可见。`when` 每步调一次，必须便宜、不能有副作用。 */
  function enabled(agent) {
    if (alwaysOn || latched) return true
    const key = keyOf(agent)
    if (!key) return true
    return sessions.has(key)
  }

  /** 打开本会话的闸门。返回记录了哪个会话；key 为空时退化为全局 latched。 */
  function enable(agent) {
    const key = keyOf(agent)
    if (!key) {
      latched = true
      return { session: '', latched: true }
    }
    // 重新插入到末尾，让 Set 的插入顺序当作 LRU 用。
    sessions.delete(key)
    sessions.add(key)
    while (sessions.size > maxSessions) {
      const oldest = sessions.values().next().value
      sessions.delete(oldest)
    }
    return { session: key, latched: false }
  }

  // 诊断用：记下最近一次 `when` 看到的东西。宿主里 `when` 与 execute 拿到的 agent
  // 不是同一种对象（2026-12-06 实测），出问题时只有这一份现场能分清是「没会话标识」
  // 还是「会话标识对但没开闸」。chem_tools(action="list") 会把它原样吐出来。
  let lastWhen = null

  return {
    enabled,
    enable,
    keyOf,
    alwaysOn,
    latched: () => latched,
    size: () => sessions.size,
    noteWhen(agent, on) {
      lastWhen = { session: keyOf(agent), on, at: Date.now() }
      return on
    },
    lastWhen: () => lastWhen,
  }
}

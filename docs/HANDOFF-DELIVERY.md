# 「发送到对话」为什么没用，以及现在怎么用

## 现象

在右侧化学面板点「发送到对话」，toast 弹出「已发送 3 个结构到对话 —— agent 现在能读到它们」，
然后**对话里什么都没有**。agent 不会回应，也不会提起画布。

## 根因：落盘不是投递

改动前 `web/app/main.js` 的 `send()` 只做一件事：

```js
const envelope = await api.handoff(S.doc, S.rev, S.labels, '')   // POST /handoff
```

桥收到后调 `writeHandoff()` 把画布写进 `%LOCALAPPDATA%\dsh-chem\editor\handoff.json`，
返回 `{ok:true}`，前端就 toast「已发送」。

`handoff.json` 只是一个**暂存区**：agent 只有主动调 `chem_workspace(action="handoff")`
才能读到它。而它没有任何理由主动调 —— 用户没说话，一轮对话根本没开始。

按钮叫「发送到对话」，实际做的是「放到某个文件夹里等人来取」。这个差距就是全部问题。

## 修法：用 Agent 的 followup()

`@deepseek-ai/dsh-agent` 的 `Agent` handle 提供三档输入（README 原话）：

| 方法 | 行为 |
|---|---|
| `followup({content, source})` | 排队一条普通下一轮 prompt，**并唤醒 driver** |
| `steer({content, source})` | 提交下一步输入，并唤醒 |
| `inject(content)` | 只加模型可见上下文，**不唤醒** |

投递用的是 `inject`，不是 `followup`。

区别在**要不要开一轮**：`followup` 会唤醒 driver 立刻开始一轮，用户点一下按钮就得
等一次完整的模型推理；`inject` 只把内容放进 durable inbox，**不唤醒**。`steer` 也
唤醒，同样不合适。

```js
agent.inject({
  content: [{ type: 'text', text: '【画布快照】…' }],
  source: { kind: 'user' },
})
```

`inject` 的时序：driver 正在跑时在**下一个 step 边界**被 claim，不额外开轮；idle 时
一直 pending，等到下一次 `followup` / `steer` 唤醒才生效。所以它既不打扰用户，也不丢。

## 消息长什么样

```
【画布快照】rev 4 · 1 个结构
乙醇 · C2H6O · 46.07 g/mol · SMILES CCO
备注：最终格式确认
—— 右侧化学面板同步的画布上下文，供后续对话参考；本条不需要回应。
```

每行一个结构，列「标签 · 分子式 · 分子量 · SMILES」；多结构带序号，最多列 6 个。

- **分子式与分子量**：`web/app/model.js` 的 `formulaOf` / `massOf` 是无 DOM 依赖的纯
  函数，桥直接 import 复用——零成本，且不会和前端口算出两套数。
- **SMILES**：只能问引擎，按片段 `fragToMolblock` → `call('edit', {action:'export'})`，
  实测 260 ms（venv 已热）。导不出来就降级成「N 原子 / M 键（结构式未导出）」，不编不猜。

早期版本发的是「用户刚在右侧化学面板点了…，要 SMILES 请调 chem_workspace」——那是
一条描述**动作**的消息，没有化学内容，难怪看着像废话。

## 投给哪个会话

桥是 profile 级单例，agent 是会话级的，而侧栏是跨源 iframe。三层退让：

1. **请求里的 `session`** —— 侧栏 iframe 的地址带 `?session=<id>`，前端
   `sessionHint()` 从 `location.search` 读出来塞进 POST body。
2. **唯一 live agent** —— `ctx.get('agents').list()` 只有一个时才用它。
3. **否则报 `ambiguous`** —— 同时开着多个会话时不猜。

session 从哪来：better-sidebar 的槽位用 `inject: (sessionId) => ({...})` 把会话标识交给
组件（它自己的 `NativeTabBody` 就这么拿）。所以 `lib/client.js` 注册
`sidebar.right.pane.tab` 时声明：

```js
inject: (sessionId) => ({ sessionId })
```

`Panel(props)` 读出它，拼进 iframe 的 src：`/editor?embed=1&v=…&t=…&session=…`。

## 失败要说话

`/handoff` 的响应现在带 `delivery`，前端按真实结果分叉：

| delivery | toast |
|---|---|
| `{delivered:true}` | 已发送 N 个结构到对话 |
| `reason:'ambiguous'` | 画布已保存，但没有送进对话：同时开着 4 个会话，不知道该发给哪个 |
| `reason:'no-live-agent'` | 画布已保存，但没有送进对话：当前没有打开的会话 |
| `reason:'no-agent-service'` | 画布已保存，但没有送进对话：宿主没有暴露会话服务 |
| `reason:'followup-failed'` | 画布已保存，但没有送进对话：<宿主给的原因> |

**落盘和投递分开报**：投递失败时数据仍在 `handoff.json` 里，agent 之后调
`chem_workspace(handoff)` 照样拿得到。所以「存了」和「送进对话了」是两件事，
文案不许混为一谈。

## 排查入口

`GET /state` 多了一段：

```json
"conversation": { "available": true, "live": 4, "sessions": ["session-…", "…"] }
```

- `available:false` → 宿主没暴露 `agents` 服务，投递不可能成功
- `live:0` → 当前没有打开的会话
- `live>1` 且面板没带 session → 必然报 `ambiguous`

桥在每次供 `/editor` 时把 session 记进 `%LOCALAPPDATA%\dsh-chem\bridge-boot.log`
（`editor session=…` 或 `editor session=-`），这是区分「Panel 没拿到 sessionId」和
「拿到了但用户还没点过按钮」的唯一证据。

## 已验证

| 项 | 命令 | 结果 |
|---|---|---|
| 无 session 时不乱投 | `POST /handoff`（无 session） | `delivered:false, reason:ambiguous, total:4` + 4 个 session |
| 指定 session 时投递 | `POST /handoff session=session-2881752b-…` | `delivered:true, via:requested` |
| **从面板点按钮，端到端** | 用户在「化学绘图」面板点「发送到对话」 | 画布 rev 78 的投递到达对话（用户实测确认） |
| **inject 真的进上下文** | 数字 id 的乙醇 doc | 模型上下文里出现「【画布快照】rev 4 · 乙醇 · C2H6O · 46.07 g/mol · SMILES CCO」 |
| **SMILES 与分子式** | `fragToMolblock` + `edit:export` | `CCO` / `C2H6O` / 46.07，全链路 261 ms |
| 宿主服务可用 | `GET /state → conversation` | `available:true, live:4` |

其中两条是硬证据：**面板点击**证明 slot 的 `inject(sessionId)` 真的送到了 iframe；
**inject 后消息出现在模型上下文**证明不是「返回 ok 但什么都没发生」。

## 消息的来源标识

`source` 用的是 `{ kind: 'user' }`，所以这条消息在会话里以**用户消息**的形式出现。

试过改成 `{ kind: 'dsh-chem' }` 让它更诚实，查过类型后放弃：

- `UserMessage.source` 声明为 `ModelMessageSource`，而 `MessageSourceMap` 只有
  `model` / `tool` / `system-prompt` 三项；`'user'` 本来也不在枚举里，是运行时被
  接受、按注释“switch on `kind` and fall through unknowns”处理的。
- 换成一个同样不在枚举里的 `'dsh-chem'`，风险对等而收益不明确：一旦 UI 对未知
  kind 的渲染不同于用户消息，用户会看到一条更奇怪的东西。

真正防误读的是**正文第一句**：「【化学面板投递】用户刚在右侧化学面板点了「发送到对话」。」
它把来源写在内容里，不依赖任何元数据字段，fork、replay、导出都跟着走。

**代价要认**：会话日志里会出现一句用户没亲手打过的话。这是「按钮代用户说话」的必然
结果，只能靠正文标注来消解，不能靠改元数据假装没发生。

## 已知边界

- `Panel` 收到 `sessionId` 已由一次真实点击证实，但**只在前台会话验证过**。多个会话
  同时开着、面板挂在后台会话上时没测；若 slot 给错了 sessionId 就会投错，`delivery.session`
  会如实回报投给了谁。
- **`inject` 在 idle 时是 pending 的**：点完按钮，对话里不会立刻出现任何东西，要等用户
  下一次说话才带上。这不是失败，是设计。前端 toast 已改成「下次提问时会带上」。
- 投递消息在日志里是**用户消息**（`source.kind = 'user'`），见上一节。

## 三条不变量

1. 按钮说「发送」，就必须真的到达对话；到不了就明说，不许 toast 说成功。
2. 投给哪个会话必须能指名，不许多会话时靠猜。
3. 桥不生成化学数据，只搬运和说明；结构永远由引擎或 `chem_workspace` 提供。

# 协议与动作表

桥接层说的是游戏自己的客户端协议。这份文档说明帧的形状、动作表在哪里、以及怎么加一个新动作。

---

## 1. 帧格式

所有帧都是 JSON，都带一个 `t` 字段表示类型。

### 客户端 → 服务端

```json
{ "t": "g.buy", "rid": 7, "slot": 0 }
```

- `t`：动作类型。
- `rid`：请求 id。服务端会在回执里原样带回，客户端用它配对。
  **实时回报类**（`b.progress` / `b.result` / `b.rehearsalResult`）不带 `rid`，也没有 `ok` 回执。
- 其余字段就是动作自己的字段，**平铺在顶层**，不是嵌在 `f` 里。

> 内部表示用 `{t, f}` 只是为了在 SDK 里方便地传递；`game-client.js` 在发送前会把 `f` 摊平。

### 服务端 → 客户端

| 帧 | 含义 |
|---|---|
| `welcome` | 握手回执，带 `playerId` 与重连 `token` |
| `ok` | 某个带 `rid` 的请求被接受 |
| `error` | 请求被拒绝，带 `code` / `msg` / `detail` |
| `room.state` | 房间状态（含 `train` 标志） |
| `m.public` | 对局公开状态（阶段、回合、截止时间、所有座位） |
| `m.private` | **仅本座位**的私有状态（资金、商店、手牌、场上、盟约层数、下一波） |
| `m.field` | 侦察某个玩家的场地视图 |
| `b.start` | 一场战斗的 spec，客户端需要自己模拟 |
| `b.pool` | 共享 boss 血池同步 |
| `b.end` | 服务端要求结束这场战斗 |
| `m.result` | 对局结算 |

`stronghold_state` 返回的 `last` 就是**每种帧最后一次收到的内容**，这正是 observation 的原料。

---

## 2. 动作表

动作表在 **`mcp/protocol.js`** 的 `ACTIONS` 数组里，格式是 `[类型, 说明]`。

它是**唯一来源**：

- 默认 `compact` 模式通过 `stronghold_action` 发送单个动作。`full` 模式还会为每个动作生成专用工具
- `stronghold_protocol` 工具返回它
- 文档与 SDK 的简写都以它为准

用 `stronghold_protocol {"prefix":"room."}` 查询房间动作，用 `{"type":"g.move"}` 查询移动参数。向 `stronghold_action` 提交 `type` 和 `fields`，例如 `{"type":"g.buy","fields":{"slot":0}}`。桥接层会分配请求 ID 和展开字段。

建房、加入、开局、准备和申请接管前，MCP 会检查是否已完成[上局复盘](prompting.md#上次会话提前结束)。`sent:false` 表示请求尚未发往游戏服。

| 阶段 | 玩家可见来源 | 提交方式 |
|---|---|---|
| 大厅 | `welcome.versions`、`room.modes` | `room.create` 必填 `mode`，取 `solo` 或 `coop`。`version` 和 `modeId` 可选。切换用 `room.proposeVersion`，投票用 `room.versionVote` |
| 房间 | `room.code`、`room.seats` | 非房主用 `room.ready` 传 `{"ready":true}`，房主用 `room.start` 传 `{}` 开局 |
| INFO_CHECK | `setup.bond_choice.groups`、`setup_revision` | 有分组时可用 `g.bondGroup` 选组，再用 `g.infoReady` 确认。两者均传当前 `setupRevision` |
| BAND_DRAFT | `band_draft` | 轮到自己时取可选策略的 id，调用 `g.band` |
| CUSTOM_CHECK | `custom_lineup` | `g.diyBring` 的 `slots` 传已配置且未禁用的槽位 id，空数组表示不带自编 |
| SP_DRAFT | `sp_draft.cards` | 轮到自己时用 `g.choice` 传卡牌的 `idx`。个人抉择还要传 `choiceId` |
| PREP | `command`、`command_draft` | `g.command` 传 `effectId` 和一个原样的 `target`。换选用 `g.commandChoice`，传 `choiceId=command_draft.id` 及 `idx` |

选卡回执的 `reply` 是服务端应答，`evidence` 描述可见变化。若只看到 `phase_changed` 或 `pending`，请先观察，避免重复提交。策略来源见 `me.band_decision.source`。

### 休整期批量操作

`stronghold_action_batch` 接收当前休整期的 `rev` 和 1–16 项 `actions`，每项含 `type` 与 `fields`。支持移动、购买、出售、升级、冻结、刷新、穿戴、按房规卸下、使用法术、销毁道具以及最后一步就绪。批内按顺序提交，`steps` 的索引从 0 开始。已接受的步骤不会回滚。`accepted:null` 表示没等到回执，`verified:false` 表示没有从局面确认效果，均需先观察再决定是否重发。

把 `g.refresh` 放在批次末尾。刷新后若还有步骤，批次会因 `shop_changed` 停止。批内 `g.ready` 仅接受 `{"ready":true}` 且必须放在最后。新候选出现、时钟失效或阶段改变也会停止批次。重新观察并取最新 `rev`，只安排尚未执行的步骤。

### Python SDK

在 Python SDK 中查看完整列表可以使用以下代码。

```python
from stronghold_agent import Agent
with Agent.connect() as game:
    for action in game.protocol():
        print(action["type"], "—", action["description"])
```

---

## 3. 加一个新动作

只需在 `mcp/protocol.js` 的 `ACTIONS` 里加一行：

```js
['g.newThing', 'Do the new thing; fields: { uid: number, mode: "a"|"b" }.'],
```

`stronghold_protocol` 会列出新动作，两种模式都能用 `stronghold_action` 发送。只有 `full` 模式会额外注册 `stronghold_g_newThing`。
Python 侧如果要一个顺手的简写，在 `python/stronghold_agent/actions.py` 的 `ALIASES` 里加一条，
或在 `Agent` 上加一个方法。**不写简写也能用** —— `game.send("g.newThing", uid=1, mode="a")` 直接可用。

---

## 4. 战斗回报的三个动作

这三个是**客户端模拟**的产物，不是请求，因此 `game-client.js` 不会等它们的 `ok`：

| 动作 | 何时发 | 内容 |
|---|---|---|
| `b.progress` | 模拟过程中定期发 | `battleId`、`gt`（游戏时间）、`killed` / `total` / `done` / `leaks`，首领战还有 `bossDmg` / `by` 和引擎提供的干员伤害排行 `ops` |
| `b.result` | 模拟结束发一次 | `compactResult()` 压缩后的结算 |
| `b.rehearsalResult` | 回应服务端委托的预演 | `taskId` + 选择或错误标记 |

挂上 `mcp/battle/` 之后这些由 `local-sim.js` 自动发出，agent 不需要管。
不挂的话，需要你自己在收到 `b.start` 后模拟并回报，否则这一回合不会推进。

---

## 5. 重连

`welcome` 帧里带一个 `token`。`game-client.js` 把它存在内存里，下次 `hello` 时带上，
因此断线重连会**回到同一个座位**，而不是新开一个。

`game-client.js` 自动做这件事，节奏与浏览器相同（`public/js/net.js`）：每 4 秒发一次 `ping`，15 秒没有任何入站帧就主动断开，
再按 0.5～10 秒退避重连。`stronghold_disconnect` 之后和关闭码 `4001`（同一身份在别处登录）不重连。

这个 token 等价于会话凭据：

- `snapshot()` 返回的 `welcome` 已经被**剥掉** `token` 字段（`redactWelcome`），
  所以把它交给模型或写进日志都不会泄漏。
- 需要持久化重连能力时，自己保存它，并像对待密码一样对待它。

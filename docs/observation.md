# observation 字段来源

这份文档逐字段说明 observation 里的每个值是**从哪里来的**，以便你判断它的可信度、
以及在字段缺失时知道该去查什么。

observation 由 MCP 工具 `stronghold_observe` 返回（Python 的 `Agent.observe()` 调的就是它）。
渲染代码在 `mcp/observation.js`，数据文件的获取在 `mcp/gamedata.js`。

`detail:"full"` 使用本文的字段结构（`observation()` 与 Python `Agent.observe()` 的默认）。
MCP 工具 `stronghold_observe` 默认 `detail:"compact"`：棋子和敌人的静态面板、盟约名与阈值合并到 `catalog`，
键分别为 `chess:<id>`、`item:<id>`、`token:<id>`、`enemy:<key>`、`bond:<id>`。
棋子和出怪列表保留各自的动态字段，商店 `price` 优先采用服务端价格，`catalog` 中的 `price` 是静态基础价。
敌人的服务端 `fly` 标志也优先于静态定义，所以出怪条目总带 `fly`。

compact 不写出默认值：`null` 的字段、`golden/sold/frozen/elite/boss/bounty/counts_hand/disabled_this_match/partial_pool` 为 `false`、
`count` 为 1、`items` 为空时都省略；`skill` 的 `sp_cost` / `init_sp` / `duration` 为 0 时省略；
`me.deploy` 字符串省略（看 `deploy_count` / `deploy_cap`）；`reward_offer` / `personal_choice` / `setup_revision` 为空时省略，`messages` 没有内容时省略。`battle` 精简为 `mode`、`ready`、上一场结果 `last`、
战斗进行中的 `live`、战报 `report`（不重复 `last` 已有的结果字段），以及出错时的 `error` / `declined` / `stale`。

`includeField:false` 省略地图，`includeReport:false` 省略战报；二者默认均为 `true`，可用于两种 detail。

## 多版本房间和规程

- `room.version` 和 `room.mode_id` 标识本局。大厅跟随服务器默认版本，入房后按房间内容加载。`room.seats[].content_status` 表示资源是否就绪，加载失败可看 `content_error` 和 `data_error`。
- `clock.kind` 为 timed、untimed 或 unknown。计时中用服务端截止时间减去帧内时间和帧龄得到 `remaining_ms`，最低为 0，暂停时不扣帧龄。`untimed` 表示明确不限时，`unknown` 表示缺少可靠时钟。两者的 `remaining_ms` 均为 `null`，只有后者会让批量操作因 `clock_unavailable` 停止。
- `hand_free_slots` 是可以撤回的格号。规程的 `temp` 为独立装备栏，`equipment.free_slots` 列出空位，`equipment.overflow` 是暂存数量，能否就绪以 `me.can_ready` 为准。
- `catalog` 列出装备合成及异名配方，进度、状态标记和穿戴者留在实例上。`me.funds_after_prep` 依据当前指令或策略返回 carry、reset 或 unknown。
- `g.peek` 开启后，`team_ops` 汇总当前阶段服务器发来的队友名册，切换阶段后清空。

## 增量：`rev` / `since`

`stronghold_observe` 的每份回复带 `rev`。每回合每个阶段的第一次 observe 是完整观察；同一回合同一阶段里
不传 `since` 再次 observe 时，服务端按本会话上一次回复的 `rev` 作答，等同于传了 `since`。传 `resync:true` 取完整观察
（对话被压缩或摘要之后用）。换 `detail` / `includeField` / `includeReport` 时也是完整观察。

传 `since:<rev>`（显式或上面的自动情形）时只返回相对那一份的变化：

- 标量（`phase`、`round`、`seconds_left` …）每次都给；
- 对象或数组段落与 `since` 那份相同时省略，名字列在 `unchanged`；
- `since` 里有、现在没有的键列在 `removed`；
- `catalog` 只含 `since` 那份没有或变了的条目；
- `messages` 只含比 `since` 那份新的条目。

服务端保留最近 16 份。`since` 不在其中、或那份是用别的 `detail` / `includeField` / `includeReport` 取的，
回复就是完整观察并带 `resync: true`。内容没变时 `rev` 不变（`frames_age_ms`、`seconds_left`、`scouted_age_ms`、`overtime_in_s` 的跳动不算变化）。

---

## 来源标记

| 标记 | 含义 |
|---|---|
| **服务端** | 直接来自最近的 `m.public` / `m.private` / `room.state` 帧 |
| **推导** | 由服务端字段计算得出（例如剩余秒数） |
| **数据** | 来自游戏自己的 JSON 数据文件（`chess.json` 等），是静态事实 |
| **缺失** | 服务端当前没有提供，值为 `null` |

---

## 顶层

| 字段 | 来源 | 说明 |
|---|---|---|
| `connected` | 服务端 | 这个座位当前是否持有活连接 |
| `reconnecting` | 推导 | 连接断开、正在自动恢复时为 `true` |
| `has_frames` | 推导 | 自上次 `hello` 以来是否收到过状态帧 |
| `frames_age_ms` | 推导 | 距最近一个状态帧过去的毫秒数；`null` = 自上次 hello 后什么都没收到 |
| `phase` | 服务端 | `m.public.phase` |
| `round` | 服务端 | `m.public.round` |
| `seconds_left` | 推导 | 距 `m.public.deadline` 的秒数，四舍五入到 0.1：服务端发帧时的 `serverNow` 加上这一帧到现在经过的时间（暂停时不加）；`≤ 0` 或非数字时为 `null` |
| `paused` | 服务端 | `m.public.paused`，单人暂停时为 `true` |
| `stage` | 服务端 | `m.public.stageId` |
| `combat_mode` | 服务端 | `m.public.combatMode`：`client` = 浏览器模拟，`server` = 服务端推流 |
| `setup_revision` | 服务端 | `m.public.setupRevision`，`room.rerollSetup` 要带它 |
| `room` | 服务端 | `room.state`，字段见下文 |
| `reroll_vote` | 服务端 + 推导 | 重随投票进行中才出现：见下文 |
| `setup` | 服务端 + 数据 | 本局抽到的内容：见下文 |
| `enemy_scale` | 数据 | 本回合敌人的 `hp` / `atk` / `speed` 倍率，取自 `config.json` 当前模式的 `enemyScale`；领袖血池不受影响 |
| `checks` | 推导 | 只在 `PREP` 阶段出现：见下文 |
| `messages` | 服务端 | 弹出提示、滚动播报、表情：见下文 |
| `comms` | 派生 | 联机有其他真人时才有：沉默回合数、等你回应的表情、队友是否在等你：见下文 |
| `scouted` / `scouted_age_ms` | 服务端 + 数据 | 备战时最近一次侦察：见下文 |
| `fields` | 服务端 | 战场存在时才出现：`fieldId` / `kind` / `players` / `live` / `progress` |
| `unite` / `unite_result` | 服务端 | 联防的 `helpers` / `leakers`；结算时的 `through` / `helpers` / `leakers` / `losses`（`losses` 是本回合扣的生命值） |
| `boss_hp` / `team_lp` / `overtime_in_s` | 服务端 + 推导 | 最终攻势：Boss 血池 `hp` / `max`、团队生命、距加时扣血的秒数 |
| `result` | 服务端 + 数据 | 只在 `phase == "RESULT"` 时出现：见下文 |
| `band_draft` | 服务端 + 数据 | 仅 `BAND_DRAFT`：见下文 |
| `sp_draft` | 服务端 | 仅 `SP_DRAFT`：见下文 |

### 为什么需要 `connected` 和 `frames_age_ms`

observation 里的所有帧都是「**最后一次收到的**」。因此一个已经断开、或者已经不在任何房间里的座位，
会继续展示它最后看到的那一局 —— 这足以让一个 agent 认真地对着一个几小时前就结束的对局做决策。

`connected` / `has_frames` / `frames_age_ms` 就是给这件事的护栏。经验值：

- `connected == false` 且 `reconnecting == true` → 连接正在自动恢复，等它回来再决策。
- `connected == false` 且没有 `reconnecting` → 会话已结束（`stronghold_disconnect`，或同一身份在别处登录），用 `stronghold_connect` 重新连接。
- `frames_age_ms` 很大（比如几十秒）而 `phase` 是 `PREP` → 这个座位很可能已经不在对局里了，帧是残影。

`Agent.wait_for_phase` 在开始等待前会检查 `connected`，不通过就抛 `ConnectionError`，
而不是把整个 timeout 烧在一个已经结束的对局上。

> `room.train` 是**按局**的训练标志。普通房里这个键**不存在**（值为 `null`），
> 这也是判断「这一局有没有被加速」的唯一依据。

---

## `room`（房间与大厅）

根据 `room.code` 判断是否已进房。房间状态来自 `room.state`，未进房时仍可看到大厅的版本、玩法系列和可用模式。开局前没有 `m.public`，`players` 是空的，座位和就绪状态从 `room.seats` 读取。

| 字段 | 说明 |
|---|---|
| `code` / `mode` / `difficulty` / `train` | 房间号、模式、难度、训练标志 |
| `host_id` | 房主的 `playerId`，与 `me.playerId` 比较就知道自己是不是房主 |
| `in_match` | 对局是否在进行 |
| `ai_picks_last` | AI 是否最后选策略 |
| `seats[]` | 每个座位的 `seat` / `playerId` / `name` / `bot` / `ready` / `connected`；空座是 `{"seat": n, "empty": true}` |

---

## `setup`（本局抽到的内容）

对局期间不变，来自 `m.public`，和「本局信息」界面一致：

| 字段 | 说明 |
|---|---|
| `last_round` / `boss_round` / `hidden_round` | 总回合数、最终攻势回合、隐秘核心回合 |
| `factions` | 本局敌人的派系 |
| `disabled_bonds` | 本模式关闭的盟约（`config.modes[modeId].inactiveBondIds`）：整局保持未激活，界面显示“本局禁用” |
| `partial_pool_bonds` | 本局抽中的盟约（`m.public.drawnDisabledBonds`）：只移除全部盟约都被抽中的干员，这些盟约照常激活和叠层，界面显示“部分盟约所含干员阵容不完整” |
| `banned_chess` | 因此离开卡池的干员（名称） |
| `boss` / `hidden_boss` | `id`、`name`，`enemy` 是敌人记录的 key，可以传给 `stronghold_lookup` |

---

## `reroll_vote`（重随投票）

只在 `m.public.rerollVote` 非空时出现（`INFO_CHECK` 阶段）：

| 字段 | 来源 | 说明 |
|---|---|---|
| `id` | 服务端 | `g.rerollVote` 的 `voteId` |
| `proposerId` / `voters` / `agreed` | 服务端 | 发起者、需要表态的玩家（全部真人）、已同意的玩家，都是 `playerId` |
| `awaiting_me` | 推导 | 自己在 `voters` 里且还没同意 |

投票期间阶段倒计时暂停，`seconds_left` 为空。全部 `voters` 同意后重抽本局设置（`setup_revision` 加一），一人反对就取消并恢复倒计时。
投票没有时限，**`awaiting_me` 为 `true` 时不表态，整个房间都会停在这里**。

---

## `me`（本座位）

除大厅里的 `playerId` 外，全部来自 `m.private`。

| 字段 | 说明 |
|---|---|
| `playerId` / `seat` / `alive` / `lp` | 身份与生命值。大厅里还没有 `m.private`，`playerId` 取自连接 |
| `funds` | 当前资金 |
| `band` | 选定的策略盟约 id |
| `band_decision` | 生效策略 `band_id`、是否超时 `timed_out`、服务器确认和截止时间 `at_ms` / `deadline_ms`。来源 `submitted` 需同局本人请求获接受且选项一致，`timeout` 为服务器明确超时分配，其余为 `unknown` |
| `level` / `max_level` / `upgrade_price` | 商店等级、上限、升一级的价钱（已满级时服务端给 `0`） |
| `refresh_price` / `free_refreshes` | 刷新价（有免费刷新时服务端给 `0`）、剩余免费刷新次数 |
| `shop_frozen` | 商店是否被冻结 |
| `deploy` / `deploy_count` / `deploy_cap` | `"场上/上限"` 字符串，以及两个原始数字 |
| `ready` / `can_ready` | 是否已就绪；**`can_ready` 是服务端算好的** |
| `stats` | 累计 `dmgDealt` / `kills` / `leaks` / `gold` / `refreshes` / `merges` |

> `can_ready` 已经考虑当前版本的暂存限制、个人抉择和指令选择。
> **不要自己推这个条件**，直接读。

---

## `shop`

`m.private.shop.slots[]`，每个非空槽位与数据文件连接：

| 字段 | 来源 |
|---|---|
| `slot` | 服务端（数组下标） |
| `kind` | 服务端：`chess` 或 `item` |
| `id` | 服务端 |
| `price` | 服务端（已含折扣） |
| `sold` / `frozen` | 服务端 |
| `name` / `tier` / `prof` / `pos` / `hp` / `atk` / `def` / `res` / `block` / `hit_fly` / `dmg` / `cost` / `bonds` | 数据（`chess.json` / `items.json`） |
| `trait` | 数据（`garrisons.json`）：卡面上的特质文字，例如 `<获得时>自身所属盟约层数+2`。只取第一个特质，与详情面板一致；后面的 id 是同一特质拆出的机制部件 |
| `golden` | 数据（`isGolden`）：精锐，三张合成后的形态，有自己的记录 |
| `range` | 推导：开战时的攻击范围，朝右时的 `[行偏移, 列偏移]` 列表 |
| `skill` | 数据：技能卡的 `name` / `desc` / `type` / `sp_type` / `sp_cost` / `init_sp` / `duration`，文字是游戏原文 |
| `desc` / `use` | 道具才有。`desc` 是 `items.json` 的说明；`use` 由 `itemType` 推导：`MAGIC` 为 `g.art`（拖到场上的格子），其余为 `g.equip`（装到干员身上） |

`cost` 是部署费用。开战时棋盘上的干员全部免费部署；部署费用只在被击倒或撤退后再部署时消耗。

`range` 用游戏自己的规则 `attackRangeGrid`（`shared/loadoutRecord.js`）计算，它考虑模组和特性对范围的改动，运行时从模拟树加载。
规则来自 `STRONGHOLD_SIM_ROOT` 指向的游戏目录，或战斗运行器取得的模拟；从服务器取模拟时，第一场战斗起生效。规则加载之前，`range` 是棋子数据里的 `rangeGrid`。
模拟加载完成前用数据里的 `rangeGrid`：目前全部 266 条记录里有 5 条精锐因此不同。
计算基于默认技能和模组。用 `room.loadout` 改过配置的干员，范围以战斗中的实际表现为准。

空槽位是 `{"slot": n, "empty": true}`。

---

## `reward_offer` / `personal_choice`

| 字段 | 来源 | 说明 |
|---|---|---|
| `reward_offer` | 服务端 + 数据 | `m.private.shop.rewardOffer`。`source` 为 `merge`（晋升奖励）或 `special`；`queued` 是它后面还排着几个。`slots[]` 与数据文件连接，字段同 `shop`；`idx` 就是 `g.reward { idx }` 的参数。compact 下静态面板在 `catalog` |
| `personal_choice` | 服务端 | `m.private.personalChoice`，带 `id` / `round` / `cards`。卡牌的名称和说明由服务端给出 |

先核对 `me.can_ready`，处理 `personal_choice`、`command_draft` 和阻挡就绪的暂存物品。`reward_offer`（晋升奖励等）**不挡就绪**，
也不会在回合结束时作废，排在队列里留到之后再选。

---

## `hand` / `temp` / `board`

三者结构一致，都是 `m.private` 对应数组渲染而成。未占用的槽位直接跳过。

| 字段 | 来源 | 说明 |
|---|---|---|
| `slot` | 服务端 | 在数组里的下标（手牌位 / 临时位） |
| `uid` | 服务端 | 棋子实例 id —— **动作里用的就是它** |
| `kind` / `id` | 服务端 | `chess` / `item` 与数据 id |
| `name` / `tier` / `price` / `prof` / `pos` / 面板 / `bonds` | 数据 | 同 `shop` |
| `items` | 服务端 | 装备在这个棋子上的物品 id 列表 |
| `row` / `col` / `dir` | 服务端 | 仅 `board` 上的棋子有 |
| `range_tiles` | 推导 | 仅 `board` 上的棋子有：`range` 按当前格子和朝向转换后落在地图内的格子，与棋盘上的高亮一致 |

另外：

- `hand_free`：手牌空位数（推导：数 `hand` 里的 `null`）。
- `board_tiles`：`"row,col" → uid` 的映射（推导）。用来一眼看出哪些格子被占了，
  以及某个格子上站的是谁。`Agent.tiles_for()` 就是靠它排除已占用格。

> **`uid` 是动作里唯一该用的标识。** `id` 是数据 id（例如 `chess_char_1_02_a`），
> 同一个数据 id 可以同时存在多个实例，用 `id` 发动作会失败。

---

## `bonds`

`m.private.bonds[]`（服务端 `bondList(..., {full: true})`）加上数据文件补充：

| 字段 | 来源 | 说明 |
|---|---|---|
| `id` / `bond` | 服务端 / 数据 | `bondId` 与显示名 |
| `count` | 服务端 | 当前计入的成员数 |
| `active` / `tier` | 服务端 | 是否激活、激活到第几档 |
| `layers` | 服务端 | **实时层数** —— 叠层流派的核心观测量 |
| `thresholds` | 数据 | `bonds.json` 的档位阈值 |
| `counts_hand` | 服务端 | 是否把备战区（手牌）也算进 `count` |
| `disabled_this_match` | 数据 | 本模式关闭的盟约，整局保持未激活 |
| `partial_pool` | 服务端 | 本局抽中的盟约，部分成员离开卡池，盟约照常生效 |
| `off` | 服务端 | 本局禁用但自己有成员（显示为灰盘） |
| `effect` | 推导 | 盟约卡上带层数数值的那几行，数值按当前层数算好：`effectDesc` 的 `{i:fmt}` = `bb[base] + bb[perStack] × layers`，概率封顶 100%，与游戏界面 `public/js/ui/richText.js` `formatBondEffect` 一致。`<在场N名…>` 开头的行在 `count ≥ N` 时才列出 |
| `per_layer` | 推导 | 每多 1 层，`effect` 里各个数值增加多少，按参数顺序用顿号分隔 |
| `milestone` | 推导 | 下一个层数里程碑（`layerMilestones`）：第几层、还差几层、卡面上那一行写的效果。`every` 每到倍数触发，`reach` / `first` 只触发一次；同一层有两个里程碑时合并 |

服务端只列出 `count > 0 || layers > 0 || active` 的盟约。**没列出来的就是 0。**

---

## `effects` / `next_enemies`

| 字段 | 来源 |
|---|---|
| `effects` | `m.private.effects`：`name` / `desc` / `counter` |
| `next_enemies` | `m.private.nextEnemies`，每个出怪动作一条：`at_s`（时间）、`count`、`gate`、`elite`、`fly`、`boss`、`bounty`（悬赏敌人），再与 `enemies.json` 连接补上面板。非领袖条目带 `hp_now` / `atk_now`：基础面板乘本回合倍率，这才是实战数值 |

`fly` 按模拟的规则判断（`server/sim/units.js` `isFlying`）：`motion` 为 `FLY`，或带「近地悬浮」（`hover: true`，沿地面路线走）
都算空中单位，一般不能被阻挡。只看 `isFlyEnemy` 会漏掉这两类，所以有数据记录时不采用出怪预告里按刷怪位给的 `fly`。
`boss_lp` 是数据里的 `lifePointReduce`：只在 Boss / 隐秘回合按它扣团队生命；普通回合每漏 1 只计数的敌人扣 1 点。

`next_enemies` 是**服务端自己的预告**，不是本地推断。

---

## `band_draft`（策略选择）

只在 `phase == "BAND_DRAFT"` 时出现，内容与选择界面一致（`public/js/screens/bandDraft.js`）：

| 字段 | 来源 | 说明 |
|---|---|---|
| `my_turn` / `turn` | 服务端 | `m.public.draft.turn` 是否是自己 |
| `my_pick` / `skips_left` / `untimed` | 服务端 | 自己已选的策略、剩余跳过次数、是否不计时 |
| `options[]` | 数据 | 本模式允许的**全部**策略（`modeTypeList` 含 SINGLE / MULTI），按 `sortId` 排序 |
| `options[].lp` / `effect` / `desc` | 数据 | 初始生命值、效果名、说明 |
| `options[].off_bonds` | 推导 | 策略依赖的盟约被本模式关闭（界面上的「本局禁用」），仍可选 |
| `options[].taken_by` | 服务端 | 队友已选，不能再选 |

用 `g.band { bandId }` 选择。开局和选策略时可参考 `recent_matches`，每条标明 `id`、`version`、`version_label`、`mode` 和 `difficulty`。`worst_round` 取结算掉血最多的回合，缺少结算帧时只对比相邻生命值。第三期上半和下半分别使用 `act3autochess@V3_1` 和 `act3autochess@V3_1_1`。版本投票通过后才按新版本读取记录。

建房、进房、开局及房间待机、确认信息和选择策略时，MCP 自动读取当前档案。同版本内容、模式和难度的最近 3 局按 `reviewed_at` 倒序排列，未提交心得时按 `settled_at` 排列。两者均为 Unix 毫秒。`worst_round.enemies` 列出这一回合漏掉最多的两类敌人和数量，有数据时附中文名。`experience.scope` 为 `local`（本机档案）、`shared`（同一 HTTP 登录共用）或 `session`（仅当前会话）。`read_error`、`write_error` 和 `pending_error` 分别给出摘要读取、档案写入和待办恢复的错误。

开局的 `player_reviews` 最多两篇，包含原局 `source`、地图、分队、胜负、适用条件 `when` 和玩家写下的阵容、站位、运营心得。休整时 `player_reminder` 选一篇同分队、相应回合的心得，只在同地图提示站位。文字只供参考，当前的地图、朝向和攻击范围以本局为准。

开局的 `lessons` 最多三条。每条含往局 ID `source`、回合 `round`、具体对象 `subject`（如有）、证据 `finding`、下次建议 `next`、状态 `status` 和出现该情况的局数 `games`。准备阶段的 `lesson_reminders` 最多两条，按当前来敌、手牌、商店、资金和盟约筛选。`now` 给出当前能考虑的选择。阵容和站位仍需按本局决定。

结算时看到 `review_wait` 先等 `m.result`。看到 `review_request` 后按 `match_id` 读 `stronghold_review`，再提交 `stronghold_submit_review`。这条待办放在增量观察之外，写回成功后停止返回。等待指定事件时，对局结算也会唤醒等待。连接时若有 `recovered:true`，先[补完上次的复盘](prompting.md#上次会话提前结束)。`persisted` 表示待办已写入档案。

收到有效 `m.result` 时 MCP 自动生成 `debrief`。该字段随结算事件、结算画面和 `stronghold_review` 返回。`reviewed_rounds` 是有本人休整记录的回合数，`autoplay_rounds` 是发现托管的回合数。`debrief.lessons` 给出本局至多三条行动建议，`debrief.updates` 单列已改善或要重看的经验，`compared_to` 可追溯到用于对比的上一场。没有可验证证据时读 `debrief.note`。具体状态见[自动复盘](prompting.md#结算时自动复盘)。

选卡动作的 `reply` 是服务器应答。`evidence=observed` 表示看到了对应变化，此时 `updated=true`。`different_outcome` 表示实际结果不同，`phase_changed` 表示仅看到阶段推进，`pending` 表示仍在等变化，`session_changed` 表示原会话或对局已变化。已收到成功应答时不要重复提交。策略请求失败时，`rejected` 表示服务器明确拒绝，`unconfirmed` 表示没能确认请求结果。

## `sp_draft`（机变）

只在 `phase == "SP_DRAFT"` 时出现，来自 `m.public.sp`：`event` / `name` / `desc`、`my_turn` / `my_pick`，
以及 `cards[]`（`idx` / `kind` / `id` / `name` / `tier` / `price` / `desc`，`sold_out`、`taken_by` 仅在成立时出现）。
用 `g.choice { idx }`（不带 `choiceId`）选择。

悬赏卡（`kind: "bounty"`）另带 `enemy_key` / `enemy`、`count`、`rounds`、`coin`、`payout`、`fly`、`def`、`res`，以及当回合的 `hp_now` / `atk_now`。战术卡带 `team`。

---

## `checks`（局面自检）

休整期里人类扫一眼屏幕就能知道的事实，由现有字段和数据文件推导，一行一条，至多 16 条，按处理顺序排列。这一段只陈述事实，选择留给 agent。

| 内容 | 触发条件 |
|---|---|
| 本回合敌人总数、总生命和倍率，防御和法抗最高的敌人 | 有出怪预告。领袖不计入总生命 |
| 本回合敌人特性：数量最多的 3 种带能力敌人的卡面 `desc`，连同被击倒后生成的敌人（`DeadSpawn.enemy_key`）的卡面 | 出怪预告里有带 `abilities` 的敌人 |
| 上回合漏过的敌人：总数和最多的 3 种，各带卡面 | 战报 `leaked_by_enemy` 非空 |
| 上回合总输出：伤害类型占比，本回合敌人总生命是它的几倍 | 有上一场战报 |
| 最终攻势预告：领袖防御和法抗、血池 = `bloodPoint[难度]` × 存活玩家数、加时开始秒数和每秒扣的团队生命、加时前打空血池需要的每秒伤害 | 第 `boss_round - 1` 和第 `boss_round` 回合 |
| 晋升奖励待领取 | `reward_offer` 存在 |
| 资金将在休整期结束时清零，写明刷新价 | `funds > 0`，且策略不保留余额 |
| 叠层：层数最高的两条已激活盟约、各自 `effect` 的第一项、每层增量和下一质变点，第 5 回合起附内置 AI 同期最高盟约的层数（`LAYER_REFERENCE`） | 有已激活的盟约 |
| 场上叠层干员及其喂的盟约 | 场上有干员。只算重复触发的特质（`<获得时>`、`<售出时>` 除外）；写“已激活的【X】”的特质在 X 激活时才算 |
| 盟约未激活，累积的层数当前不生效 | `layers > 0` 且未激活、未被禁用 |
| 同名干员在场上多张，盟约按 1 人计 | 同一 `baseId` 至少 2 张；只含绝技类盟约的干员除外 |
| 商店某格是合成精锐的最后一张 | 已有 `mergeCount - 1` 张普通版，资金不够时写明差额 |
| 商店或整备区的干员能让盟约到达下一档 | 差 1 人，且这名干员还没计入；独行和绝技这类计数方式不同的盟约除外 |
| 场上所属盟约都未激活、在场时特质不加层的干员 | 绝技这类按精锐计数的盟约激活时，精锐干员不算 |
| 站在路线外的阻挡干员、攻击范围覆盖 0 格路线的干员 | 第 `boss_round` 回合之前；治疗干员除外 |
| 空中敌人数量与场上可对空人数 | 有 `fly` 的敌人 |
| 场上空位、整备区已满 | 对应情况成立时 |
| 整备区道具：名称、用法（`g.equip` / `g.art`）和说明第一行 | 前 2 件各一行，其余合成一行列名 |
| 整备区的单张干员数量和卖出价 | 至少 4 张普通干员在全队只有这一张 |

`stronghold_action` 发 `g.ready` 时，如果资金将要清零，返回值带 `funds_left` 和 `note`。就绪可以撤回，所以这条提醒来得及。

---

## `players`

`m.public.players[]`：每个座位的 `playerId` / `seat` / `name` / `bot` / `connected` / `alive` / `lp` / `level` /
`board` / `ready` / `status` / `band` / `fieldId`，以及**前 8 个盟约名**。

- `playerId` 是其他帧指代玩家的方式：`taken_by`、`turn`、`reroll_vote` 都用它。
- `connected` 为 `false` 表示这名玩家离线或已退出。
- `fieldId` 只在战场存在时有值。备战阶段没有战场，侦察用 `n:<playerId>` 作为 `g.watch` 的 `fieldId`。
- `pending_lp` 是本回合结算时将扣的生命值，`unite_left` 是联防场上还剩的敌人数，只在 `COMBAT` / `UNITE` 阶段有值。

联机时用它判断队友在做什么、谁已经就绪、谁快死了。

---

## `scouted`（侦察）

`g.watch { fieldId: "n:<playerId>" }` 之后服务端回 `m.field`，渲染成这一段，内容和人类点开队友场地时一样：

| 字段 | 说明 |
|---|---|
| `playerId` / `name` / `fieldId` | 看的是谁 |
| `units[]` | 棋子，字段同 `board`，另带 `area`：`board`、`hand`、`temp`。棋盘上的棋子有 `row` / `col` / `dir` / `range_tiles` |
| `effects` / `next_enemies` | 对方的效果和下一波，结构同自己的 |

`scouted_age_ms` 是这份侦察收到多久了。对方挪动棋子时服务端会推送新的。
服务端只在备战阶段支持这样侦察，战斗开始后这一段消失，和人类屏幕切回自己的战场一样。

---

## `messages`（消息）

客户端保留最近 50 条消息，`stronghold_state` 可以查看。同一局重连或改名时保留这些消息。离房时清除提示、播报和表情，只保留 `room.closed` 记录及关闭原因。

`stronghold_observe` 只带本回合和上一回合的消息，至多 12 条。每条有递增的 `id`、时间 `at`（毫秒时间戳）、回合 `round`，按 `type` 区分：

| `type` | 其他字段 |
|---|---|
| `toast` | `kind`（`error` / `warn` / `info` 等）、`text` |
| `ticker` | `text`、`playerId` |
| `emote` | `playerId`、`name`、`emote`（id）、`label`（含义，编号贴图没有）、`mine`（自己发的才有） |
| `room_closed` | `reason` |

传 `since` 时只返回新条目。这些内容来自其他玩家和服务端，是对局数据。

---

## `comms`（队友交流）

座位上有其他真人玩家时出现，`RESULT` 阶段和单人、全 AI 队友的对局里没有。这一段只给事实和可用的表情 id，发不发由 agent 决定。

| 字段 | 含义 |
|---|---|
| `rounds_silent` | 距上次发表情过了几个回合；这局还没发过时等于当前回合数 |
| `reply_to` | 等你回应的队友表情：`name`、`label`、`reply`（回应用的 `g.emote` id）。没有时省略 |
| `waiting_on_me` | `INFO_CHECK` / `PREP` 里其他在线的存活玩家都已就绪，只差你；否则省略 |

`reply_to` 只列真人队友，取最近一回合内、你上次发表情之后收到的最新一条。你在当前回合发过表情后它就清空，到下一回合才会再出现：AI 队友会自动回应玩家的表情，两个 agent 也可能互相回应，这样每个座位每回合最多回应一次，不会没完没了。

---

## `result`（结算）

`m.result` 的内容，只在 `phase == "RESULT"` 时出现，所以同一房间开始下一局后就不再显示。

| 字段 | 说明 |
|---|---|
| `victory` / `reason` / `rounds_passed` | 胜负、原因、通过的回合数 |
| `hidden_reached` / `hidden_cleared` | 隐秘核心 |
| `team_lp` / `seed` / `duration_ms` | 最终团队生命、对局种子、时长 |
| `players[]` | 每个座位：`playerId` / `seat` / `name` / `bot` / `left` / `alive` / `victory` / `rounds_passed` / `eliminated_round` / `lp` / `band` / `title` / `credited_kills` / `stats` / `bonds` / `lineup` |

`stats` 里的 `bossDamage` 是这名玩家对 Boss 血池造成的伤害。中途 `g.leave` 的座位收不到结算。

---

## `field`

来自 `m.public.stageId` → `stages.json`：

| 字段 | 来源 | 说明 |
|---|---|---|
| `region` | 配置 | 本座位半场的 `r0,r1,c0,c1`，默认是游戏自己的 `GEO.FIELD` |
| `axes` | 常量 | 坐标约定（`server/sim/dir.js`）：row 0 在屏幕最下方，`UP` = row+1；默认朝向 `RIGHT`（敌人来的方向） |
| `deploy_melee` | 数据 | `deployTiles.normal.melee` |
| `deploy_ranged_only` | 数据 | `deployTiles.normal.rangedOnly` |
| `lanes` | 数据 | 起点落在本半场内的路线，`tiles` 优先取 `groundPathsWithDevices`（地图装置改变后的实际路线），没有时取 `groundPaths` |
| `leak_tile` | 推导 | `[r0, c0]`，漏怪方向的角 |
| `map_rows` | 数据 | 本半场那几行的地图，**从屏幕顶部往下**，每行 `"行号|字符串"`，字符下标就是列号 |

关于 `region`：它镜像游戏源码里的 `GEO.FIELD = { r0: 9, r1: 12, c0: 2, c1: 10 }`，
是一个**常量**而不是每关算出来的。如果你在看一个它描述不了的布局，用 `STRONGHOLD_FIELD_REGION="r0,r1,c0,c1"` 覆盖。

**可部署格的权威来源是 `deployTiles`**（来自关卡数据），`region` 只用于筛路线和裁地图。

---

## `data_error`

只在游戏数据文件取不到时出现（服务器不可达、登录未配置、`STRONGHOLD_DATA_DIR` 指错）。此时帧照常渲染，
只有从数据文件连接过来的名字和面板是 `null`；下一次调用会重试。

数据描述的是服务器的**原版内容**。装了玩法插件的房间（content set）可能改动了部分记录，observation 仍显示原版。

---

## `battle`

只在挂了本地战斗模拟（`STRONGHOLD_LOCAL_BATTLE=1`）时出现：

| 字段 | 说明 |
|---|---|
| `enabled` | 是否挂上 |
| `mode` | `auto` / `fast` / `realtime` |
| `fast` | 最近一次决策用的是不是秒算 |
| `current` | 最近一场跑的：回合、种类、进度 |
| `lastResult` | 最近一场的结果摘要（不含战报） |
| `report` | 最近一场战斗的层数增量、伤害类型分布、伤亡和漏怪。复盘时可按回合查 `reports`。首领战的 `field_lp_cost` 是该战场消耗的团队生命点数 |
| `stale` | `current.round` 既不是当前回合也不是上一回合时为 `true`（备战阶段看到上一回合的战斗是正常的） |
| `stale_reason` | 具体的错位说明 |
| `declined` | 最近一场**没有接手**的战斗：它跑在本运行器没有的 content set 上，交给服务端模拟 |
| `error` | 失败原因（挂不上时还有 `hint`） |

### 为什么会有 `stale`

`battleSimulation` 是**会话**的属性，不是**回合**的属性。一局结束后（或者座位离开房间后），
`current` 仍然描述着它跑过的最后一场战斗。所以它不能直接当作「现在正在打的那一场」来读。

真实例子：一个座位在训练房里打完第 12 回合后离开，进了另一个房间；此时
`battle.current.round == 12` 而 `phase/round` 来自新房间（或来自残留帧）。
`stale: true` 把这件事直接指出来。

### 关于 `steps` / `simMs`

这两个字段**只有秒算（burst）路径才会写**。所以：

- `lastResult.steps` / `lastResult.simMs` 存在 → **那一场**是秒算的。
- 不存在 → 那一场走的是浏览器的 250ms 实时节奏。

注意这是**逐场**的事实，不是房间的属性。判断房间有没有被加速要看 `room.train`。

### 关于 `battle.report`（战报）

战斗结束后由本地模拟器自动生成的复盘体检表，供 Agent 在下一回合备战时评估阵容表现：

| 字段 | 含义 |
|---|---|
| `layer_gains` | 本场战斗通过干员特质实际增加的**盟约层数增量**（如 `{"kazimierzShip": 24}`） |
| `damage_types` | 友方造成的伤害类型构成（`phys`, `arts`, `true`, `elemental`），用于检查面对高抗怪是否严重刮痧 |
| `casualties` | 阵亡的友方干员与倒下时间（`name`, `time`, `reason`） |
| `leaks` / `leaked_enemies` / `leaked_by_enemy` | 漏怪数量、敌人代号、每种敌人漏掉的数量（用于判断是否缺乏对空、阻挡数不足） |
| `units` | 场上干员的输出与生存摘要（`dmg`, `taken`, `heal`, `alive`），按伤害降序排列 |


---

## 关于「重连会清空帧」

`hello` 是一次**完整 resync**：服务端回 `welcome`，然后重发 `room.state`，
在局内还会重发 `m.public` / `m.private`（以及战斗 spec）。

因此桥接层在每次 `hello` 之前**丢弃全部缓存帧**。否则一个 agent 重连后会看到上一局的残影，
并把它当成当前状态。丢弃是安全的：还成立的东西会在同一次握手里重新到达。

这也是为什么 `frames_age_ms` 在刚重连、还没收到新帧时是 `null`。

## 关于「离开房间会清空帧」

`room.leave` / `g.leave` 成功后，或收到 `room.closed` 时，桥接层同样清空房间和对局的缓存帧与排队事件，
本地运行器的 `current` / `lastResult` / `report` 也一起清空。服务端不再给离开的座位发任何帧，
留着旧帧的话，`connected` 仍是 `true`，上一局的 `RESULT` 会被当成当前状态。

清空后 `has_frames` 为 `false`，`room` 仍可带有大厅资料。离房前先等 `m.result`。已经持久化的待办独立于原始帧，之后可用 `stronghold_review` 传入待办的 `match_id` 查看[补复盘材料](prompting.md#上次会话提前结束)。
`room.closed` 帧本身保留，`stronghold_state` 里能看到关闭原因。

---

## 已知缺失

| 想要的东西 | 现状 |
|---|---|
| `gainedChess`（本回合获得过的干员数） | **不在 `m.private` 里**。它只暴露给战斗效果脚本（`roundStats`）。需要就自己数买入次数 |
| 对手的商店 | 服务端不下发 |
| 未来波次的精确时间轴 | 只有 `next_enemies` 的预告 |
| 战斗内的逐帧状态 | `battle.report` 给出整场汇总（层数增量、伤害类型、伤亡）；逐帧细节要挂本地模拟后自己读 |

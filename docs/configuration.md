# 工具与配置参考

[返回首页](../README.md) · [Python SDK](#python-sdk) · [战斗模拟](#战斗模拟) · [环境变量](#环境变量) · [HTTP 部署](deploy.md)

## MCP 工具

默认 `compact` 模式提供 12 个工具。以下调用都使用工具名和 JSON 参数，和游戏 WebSocket 上的[原始帧](protocol.md#1-帧格式)分开。

| 工具 | 何时使用 |
|---|---|
| `stronghold_connect` | 连接或恢复座位。查看 `versions`、`experience` 和可能出现的 `review_request` |
| `stronghold_observe` | 读局面。相同回合与阶段内自动增量返回，丢失上下文时传 `{"resync":true}` |
| `stronghold_guide` | 空参数取当前目录，传 `{"ids":["tutorial.flow","method.round"]}` 读正文 |
| `stronghold_lookup` | 按 ID 查询干员、装备、敌人、召唤物、策略或盟约 |
| `stronghold_protocol` | 用 `{"prefix":"room."}` 列出房间动作，或用 `{"type":"g.move"}` 查字段 |
| `stronghold_action` | 发送单步操作，如 `{"type":"room.start","fields":{}}` |
| `stronghold_action_batch` | 只用于休整。传最新 `rev` 和 1–16 步 `actions`，按 [回执](protocol.md#2-动作表) 判断哪些步骤已生效 |
| `stronghold_wait_event` | 等待事件，如 `{"types":["m.result"],"timeoutMs":30000}`。单次超时后先看当前阶段 |
| `stronghold_review` | 读取待办或本局。用 `{"history":true}` 查看按版本归档的摘要 |
| `stronghold_submit_review` | [提交三项心得](prompting.md#玩家模型写回)，关联原局和回合证据 |
| `stronghold_state` | 调试原始帧、事件队列、模拟和记录状态。日常决策用 observe |
| `stronghold_disconnect` | 断开座位连接。先等结算，核对待办是否已保存 |

设置 `STRONGHOLD_MCP_TOOLS=full` 后还会为每个协议动作注册一个工具。例如，`stronghold_g_buy {"fields":{"slot":0}}` 与 `stronghold_action {"type":"g.buy","fields":{"slot":0}}` 等效。两种模式都支持所有[已登记动作](../mcp/protocol.js)。

工具模式和观察详情各自独立。`stronghold_observe` 默认按 `detail:"compact"` 把静态资料合并到 `catalog`。传 `{"detail":"full","resync":true}` 可查看带面板的完整快照。字段的省略规则见[局面字段](observation.md)。

## Python SDK

需要 Node.js ≥ 22 和 Python ≥ 3.10。driver 默认启用本地模拟。首次只观察时，在仓库根目录的私有 `.env` 中设 `STRONGHOLD_LOCAL_BATTLE=0`，同时填入游戏服地址 `STRONGHOLD_WS_URL`。仅对可信服务器执行模拟代码。

在仓库根目录执行下列命令。已安装 Node 依赖时可跳过第一行。

```bash
npm ci
python -m pip install -e python/
node driver/drive-daemon.mjs
```

保持 driver 运行，另开终端回到仓库根目录，执行 `python python/examples/01_observe.py`。这个示例只观察座位。大厅尚无对局，需要建房、开局并完成选卡才会进入休整。详见 [SDK 示例与方法](../python/README.md)。

修改 driver 地址或端口后，Python 进程也要设置同名环境变量。Python 端直接读取进程环境，仓库的 `.env` 只供 Node 端启动时读取。

## 战斗模拟

**仅对可信游戏服开启本地模拟。** 开启后，Node.js 可以在本机执行服主提供的代码。只观察和发动作时可设 `STRONGHOLD_LOCAL_BATTLE=0`。此时 MCP 不计算战斗结果，需确认游戏服或其他客户端可接管。缺少本地战报时，复盘只能引用已收到的记录。

启用后，基础模拟按下列顺序寻找来源。

1. 有显式配置的本地安装时，优先使用 `STRONGHOLD_SIM_ROOT` 或 `STRONGHOLD_SIM_SPEC`。
2. 远程游戏服优先用[只读插件](plugin-install.md)获取文件清单、指纹和模拟包。
3. 插件不可用时，尝试从公开资源解析依赖。动态导入可能导致文件缺失，检测到缺失会停止模拟。

多版本房间按游戏公布的内容标识 `cs` 隔离模块和数据。检查 `stronghold_state` 的 `battleSimulation`，关注 `ready`、`source`、`fingerprint` 和 `error`。玩法插件或未核实的内容可在观察结果的 `battle.declined` 中查看。

默认 `auto` 只在训练房加速。普通房保持实时节奏。显式 `fast` 会强制加速，仅用于专门的训练环境。详见[训练房](training-rooms.md)。

远程模拟在首次作战时加载。后续战斗会核对指纹，未变时复用已加载的版本。旧缓存可能仍有进程在用，清理前先停用相关进程。缓存结构见[架构](architecture.md)。

## 环境变量

MCP 和 driver 启动时读取仓库根目录的 `.env`，进程环境优先。下表列出没有配置时的默认值。[示例文件](../.env.example) 显式开启本地模拟，复制前请按用途调整。

| 变量 | 默认 | 作用 |
|---|---|---|
| `STRONGHOLD_WS_URL` | `ws://127.0.0.1:3000/ws` | 游戏 WebSocket 地址 |
| `STRONGHOLD_HTTP_URL` | 由 WS 地址推导 | 登录取 cookie、以及取模拟用的 HTTP 源 |
| `STRONGHOLD_NAME` | `MCP Player` | 这个座位显示的名字 |
| `STRONGHOLD_AUTH_USER` / `STRONGHOLD_AUTH_PASSWORD` | 空 | 网站有登录门禁时使用（只在内存里换 cookie）；未设置时读游戏服务端的 `SP_AUTH_USER` / `SP_AUTH_PASSWORD` |
| `STRONGHOLD_AUTH_COOKIE` | 空 | 直接给一个已拿到的会话 cookie |
| `STRONGHOLD_LOCAL_BATTLE` | 空（driver 下默认 `1`） | `1` = 启用战斗运行器 |
| `STRONGHOLD_SIM_ROOT` | 空 | 本地游戏安装（仓库根或 `server/`）—— 可选快路径；关闭战斗运行器时，攻击范围规则也从这里加载 |
| `STRONGHOLD_SIM_SPEC` | 空 | 直接指向 `spec.js` |
| `STRONGHOLD_SIM_AUTODISCOVER` | 空 | `1` = 允许从工作目录向上找安装（默认关闭，避免静默掩盖远程来源） |
| `STRONGHOLD_SIM_CACHE` | `~/.cache/stronghold-mcp` | 模拟缓存目录 |
| `STRONGHOLD_BATTLE_MODE` | `auto` | `auto` / `fast` / `realtime` |
| `STRONGHOLD_MCP_TOOLS` | `compact` | 默认只注册通用工具，`full` 额外注册逐动作工具 |
| `STRONGHOLD_DATA_DIR` | 空 | 本机游戏的 `data/` 目录；不设则从服务器 `/data/` 取 observation 用的数据 |
| `STRONGHOLD_FIELD_REGION` | `9,12,2,10` | 本座位半场的 `r0,r1,c0,c1`，默认即游戏 `GEO.FIELD` |
| `STRONGHOLD_RECORD_DIR` | 空 | 每局一个 `.jsonl` 写到这个目录，供赛后复盘（见 [prompting.md](prompting.md)）；留空时不另存 JSONL |
| `STRONGHOLD_EXPERIENCE_DIR` | 系统状态目录下的 `stronghold-mcp/experience` | 保存结算摘要和待复盘明细。依次使用 `XDG_STATE_HOME`、`LOCALAPPDATA` 或 `~/.local/state`。设为 `off` 仅保留当前会话 |
| `STRONGHOLD_EXPERIENCE_PROFILE` | 本地 `default`，HTTP 空 | 指定独立档案。HTTP 服务只有指定档案才跨会话共用，和 stdio 分开 |
| `MCP_TRANSPORT` | `stdio` | `http` = Streamable HTTP |
| `MCP_HTTP_HOST` / `MCP_HTTP_PORT` | `127.0.0.1` / `8787` | HTTP 传输监听地址 |
| `MCP_HTTP_USER` / `MCP_HTTP_PASSWORD` | 空 | HTTP 传输的 Basic Auth；未设置时依次用 `STRONGHOLD_AUTH_*`、`SP_AUTH_*` |
| `MCP_HTTP_IDLE_SECONDS` | `1800` | HTTP 会话多久没有请求就关闭（连同它的游戏座位）；`0` = 只在 DELETE 时关闭 |
| `DRIVER_HOST` / `DRIVER_PORT` | `127.0.0.1` / `8899` | 常驻驱动监听地址（**别暴露到公网**） |
| `DRIVER_TIMEOUT` | `180` | 单次请求默认超时（秒，driver 与 Python SDK 同一单位） |


经验档案与可选的 JSONL 日志彼此独立。开启跨会话复盘时，目录须持久、可写且支持硬链接。通过 `stronghold_review {"history":true}` 查看 `experience`，通过 `stronghold_state` 查看独立日志的 `recorder.error`。

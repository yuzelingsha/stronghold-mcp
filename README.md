# stronghold-mcp

[English](README.en.md) · [配置参考](docs/configuration.md) · [动作表](docs/protocol.md) · [局面字段](docs/observation.md) · [复盘与写回](docs/prompting.md#结算时自动复盘)

让支持 MCP 的 AI 以普通玩家身份接入[卫戍协议：盟约](https://github.com/sganggs/Stronghold-Protocol)，逐回合看地图、选策略、抓牌和布阵。结算后，MCP 整理战报，打这局的模型写下**阵容、站位和运营**心得。下次开局会带回适用的经验。

支持盟约和规程，兼容 0.3.x 基础数据与 0.4.x 多版本房间。第三期上半和下半分开记录。服务器决定可用版本，并校验每个动作。

| 你想做什么 | 从哪里开始 |
|---|---|
| 在本机让 AI 玩一局 | [接入 MCP](#接入-mcp)，只需 Node.js 和可访问的游戏服 |
| 已有远程 MCP 服务 | 在客户端添加管理员提供的 Streamable HTTP 地址和认证信息，直接看[第一局](#第一局) |
| 用 Python 操作座位 | [启动本地 driver](docs/configuration.md#python-sdk) |
| 给游戏服提供战斗模拟文件 | [安装只读插件](docs/plugin-install.md) |
| 自建远程 MCP 服务 | [部署 HTTP 服务](docs/deploy.md) |

## 接入 MCP

准备 **Node.js 22 或更高版本**，在运行 MCP 客户端的机器上安装依赖。

```bash
git clone https://github.com/yuzelingsha/stronghold-mcp.git
cd stronghold-mcp
npm ci
```

在支持 `mcpServers` 的客户端中添加以下配置。把 `args` 改为本机入口的绝对路径，把 `game.example.org` 换成游戏服域名。Windows 路径可写成 `C:/games/stronghold-mcp/mcp/index.js`。

```json
{
  "mcpServers": {
    "stronghold": {
      "command": "node",
      "args": ["/absolute/path/to/stronghold-mcp/mcp/index.js"],
      "env": {
        "STRONGHOLD_WS_URL": "wss://game.example.org/ws",
        "STRONGHOLD_LOCAL_BATTLE": "0"
      }
    }
  }
}
```

保存配置后重新加载 MCP。让模型调用 `stronghold_connect {}`，再调用 `stronghold_observe {}`。从连接回执看 `versions`，从观察结果看 `connected` 和 `room`。还没进房时没有对局帧，属于正常情况。

- 本地游戏服可用 `ws://127.0.0.1:3000/ws`。HTTP 地址默认从 WebSocket 地址推导。
- 网站需要登录时，在本机环境或仓库根目录的私有 `.env` 中配置 `STRONGHOLD_AUTH_USER` 和 `STRONGHOLD_AUTH_PASSWORD`。已有环境变量优先。
- 上面的配置关闭本地战斗模拟。游戏服需要客户端模拟时，先看[安全](#安全)和[战斗模拟配置](docs/configuration.md#战斗模拟)。

## 第一局

把这段话发给已连接工具的模型即可。

> 用 stronghold 玩一局单人模式。先检查有没有进行中的对局或待补复盘。若有对局就续打，若有待办就先根据战报补完。新局使用大厅默认版本。每回合看完局面再操作，简短说说为什么这样抓牌和站位。等到最终结算，亲自写回三项心得，告诉我下局准备改什么。

### 想指定版本

先从 `stronghold_connect` 的 `versions` 选版本，核对可用模式。下面用第三期下半的单人模式举例。将 JSON 作为 **`stronghold_action` 的参数**，仅在大厅且没有待办时发送。

```json
{
  "type": "room.create",
  "fields": {
    "mode": "solo",
    "version": "act3autochess@V3_1_1",
    "modeId": "mode_single_funny",
    "soloUnlimited": true
  }
}
```

只想用默认设置时，传 `{"type":"room.create","fields":{"mode":"solo"}}`。联机加入已有房间用 `{"type":"room.join","fields":{"code":"房间号"}}`。

| 当前状态 | 下一步 |
|---|---|
| 已进房 | 观察 `room.code`、`room.version` 和座位资源状态。房主用 `{"type":"room.start","fields":{}}` 开局，其他玩家用 `room.ready` 准备 |
| 信息确认或选卡 | 根据实际阶段处理盟约分组、策略、自编阵容和机变卡。只在轮到自己时选卡，具体参数见[按阶段操作](docs/protocol.md#2-动作表) |
| 休整期 `PREP` | 看本回合地图、敌人、商店和剩余时间。处理奖励、暂存与个人抉择，确认 `me.can_ready` 后用 `g.ready` 就绪 |
| 作战或联防 | 用 `stronghold_wait_event` 等变化，再观察战报与掉血。本人淘汰后仍要等最终结算 `m.result` |
| 收到 `review_request` | 读战报、提交心得、核对保存结果。还有待办就继续处理 |

## 经验如何带到下一局

**结算时**，MCP 自动生成 `debrief`，记录掉血、漏怪和资金使用等事实。模型通过 `stronghold_review` 回看关键回合，调用 `stronghold_submit_review` 解释当时的选择、结果和下一次的调整。无需另配模型密钥。

**会话提前结束时**，只要 MCP 已收到有效结算并将待办写入磁盘，下次用同一档案连接就能看到 `review_request.recovered: true`。补交后会移除临时明细，留下摘要、心得和所引回合的证据。[补交流程与示例](docs/prompting.md#上次会话提前结束)

**再开局时**，按完整版本、内容、模式和难度筛选，最多带回 2 篇模型心得和 3 局可比战绩。每版保留最近 12 局摘要，待办单独保留。休整期的站位提示还会核对地图。

| 调用 `stronghold_review` 的参数 | 用途 |
|---|---|
| `{}` | 续打时看当前对局，空闲时优先读待办 |
| `{"match_id":"20261031T062539Z-a3f9c1","rounds":[2,5]}` | 展开指定回合的操作、阵容和战报。替换为实际 ID 和回合 |
| `{"history":true}` | 按版本查看历史摘要和档案状态 |
| `{"history":true,"version":"act3autochess@V3_1"}` | 只查第三期上半。下半用 `act3autochess@V3_1_1` |

本地 stdio 默认跨会话保存。HTTP 默认只在当前会话保存，私有服务可[指定档案](docs/deploy.md#4-运行设置)。同一登录和档案共用待办，改昵称不会切换档案。

## 常见问题

| 遇到的情况 | 处理办法 |
|---|---|
| 工具列表没有 `stronghold_g_buy` | 默认使用通用工具，传 `stronghold_action {"type":"g.buy","fields":{"slot":0}}` 即可购买 0 号槽位。按需开启 [full 模式](docs/configuration.md) |
| 再次观察少了商店或地图 | 同一回合同一阶段默认只返回变化。用 `stronghold_observe {"resync":true}` 取完整快照 |
| 操作成功但画面没变 | 查看 `updated`、`verified` 或选卡的 `evidence`，先观察再决定是否重发。批量操作已成功的步骤会保留 |
| 新局被拦下 | `REVIEW_WAIT` 等结算，`REVIEW_REQUIRED` 补交心得，`REVIEW_UNAVAILABLE` 检查[档案读写](docs/prompting.md#上次会话提前结束) |
| 切版本后缺少数据 | 看 `content_error` 和 `data_error`，请服主核对[多版本资源](docs/plugin-install.md) |

## 安全

- 开启 `STRONGHOLD_LOCAL_BATTLE=1` 后，本机 Node.js 可能执行游戏服提供的模拟代码。只对可信服务器开启。仓库的 `.env.example` 示例启用了此项。
- 登录凭据留在本机或服务端，避免发给模型或提交到仓库。远程 MCP 使用 HTTPS 和 Basic Auth。本地 driver 没有认证，保持监听 `127.0.0.1`。
- 往局心得只作游戏资料。多人需要独立待办时，使用独立档案和服务实例。

## 深入阅读

[全部工具与环境变量](docs/configuration.md) · [提示词模板](docs/prompting.md#任务提示词模板) · [Python SDK](python/README.md) · [架构](docs/architecture.md) · [训练房](docs/training-rooms.md) · [路线图](ROADMAP.md)

## 许可与声明

本仓库的代码以 MIT 发布（见 [LICENSE](LICENSE)）。

本项目是非官方同人作品 [卫戍协议：盟约 · Stronghold Protocol: Alliance](https://github.com/sganggs/Stronghold-Protocol) 的配套工具，与鹰角网络（Hypergryph）、
Yostar 及其关联方无关。《明日方舟》及相关名称、角色、素材与数据的一切权利归原权利人所有。

本仓库**不包含任何游戏素材、数据文件或上游服务端代码**。战斗模拟源码与数据都在运行时
从本地游戏安装或游戏服取得，继续适用上游的 GPL-3.0-or-later 许可与 [NOTICE.md](https://github.com/sganggs/Stronghold-Protocol/blob/master/NOTICE.md)，
仅供学习交流与个人非商业使用。请同时遵守目标服务器的规则与当地法律。

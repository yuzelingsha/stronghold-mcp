# stronghold-mcp

[中文](README.md) · [Python SDK](python/README.md) · [Configuration](docs/configuration.md) · [HTTP deployment](docs/deploy.md)

An MCP server for [Stronghold Protocol: Alliance](https://github.com/sganggs/Stronghold-Protocol), an unofficial multiplayer fan game based on *Arknights*. An agent joins a regular player seat, reads the board, picks cards and positions units. The game server validates its actions.

At settlement the bridge compiles a battle report. The model that played the match can then save its reasoning about **lineup, positioning and economy**. Future games recall relevant lessons by version, content, mode and difficulty. The two halves of the third season have separate histories.

## Connect a local MCP client

You need Node.js 22 or later and access to a game server. The bridge supports the 0.3.x base data layout and 0.4.x multi-version rooms. Python, the driver and the server plugin are optional for basic access.

```bash
git clone https://github.com/yuzelingsha/stronghold-mcp.git
cd stronghold-mcp
npm ci
```

Add this entry to a client that supports `mcpServers`. Replace the absolute path and game hostname. On Windows, a path such as `C:/games/stronghold-mcp/mcp/index.js` works.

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

Reload the client. Call `stronghold_connect {}` for available versions, then `stronghold_observe {}` to check `connected` and `room`. An empty lobby can have `has_frames: false`.

- Use `ws://127.0.0.1:3000/ws` for a local game server. The bridge derives the HTTP address from the WebSocket URL.
- If the site requires login, set `STRONGHOLD_AUTH_USER` and `STRONGHOLD_AUTH_PASSWORD` in the environment or a private repository-root `.env`. Environment values take precedence.
- If an administrator already runs the bridge, use their Streamable HTTP endpoint and Basic Auth credentials instead of installing a local copy.

## Play one match

Send this prompt to the connected agent.

> Play one solo match on the default version. Resume an active game first. Before starting a new game, complete any pending reviews from saved reports. Read the board before making each round’s decisions and briefly explain your choices. Wait for the final result, submit your own review, and tell me what you would change next time.

To drive the tools directly, start with `stronghold_connect`. Check for `review_request` and an active room. From an idle lobby, send these arguments to `stronghold_action` one step at a time.

| Step | Arguments or next action |
|---|---|
| Create a solo room | `{"type":"room.create","fields":{"mode":"solo"}}` |
| Confirm the room | Read `room.code`, `room.version` and seat readiness with `stronghold_observe` |
| Start as host | `{"type":"room.start","fields":{}}` |
| Select cards | Follow the observed phase and whose turn it is. Use `stronghold_protocol` with `{"type":"g.band"}` to look up a specific action |
| Prepare | Process rewards and choices. In `PREP`, pass the latest `rev` and up to 16 decided actions to `stronghold_action_batch`. Observe again after a stop |
| Fight | Use `stronghold_wait_event` and read the next snapshot. Even after elimination, wait for `m.result` |

To choose a version, add a supported `version` and optional `modeId` to the creation fields. See the [versioned example](README.md#想指定版本). For multiplayer, use `room.join` with `code` and `room.ready` with `ready:true`. In-game readiness uses `g.ready`.

## Save and resume reviews

1. When `review_request` appears, copy its `match_id` to `stronghold_review`. Pass `rounds` to expand specific reports and confirmed preparation actions.
2. Call `stronghold_submit_review` with the same ID, a short `when` condition, and three entries named `lineup`, `positioning` and `economy`. Each entry needs a `round` from `review_request.rounds` and a `lesson`. See the [worked example](docs/prompting.md#玩家模型写回).
3. Check `saved` and `persisted`. If a session ended after a pending report was saved, reconnect with the same profile. A recovered request has `recovered: true`. Finish each request before trying to open or join a new game again.

Local stdio saves by default. HTTP sessions share saved reviews only when the operator configures `STRONGHOLD_EXPERIENCE_PROFILE`. A shared login and profile also share pending work. Completed reviews retain the summary, notes and cited evidence. Each version keeps 12 recent summaries, with pending reports stored separately.

Use `stronghold_review {"history":true}` for summaries. Add `"version":"act3autochess@V3_1_1"` to filter by version. Omit `history` when requesting a match ID or round details.

## Troubleshooting

| Symptom | Next step |
|---|---|
| No `stronghold_g_buy` | The 12 default tools include `stronghold_action`. Pass `{"type":"g.buy","fields":{"slot":0}}` or enable `STRONGHOLD_MCP_TOOLS=full` |
| A second observation omits the board | Unchanged sections are omitted within a phase. Request `stronghold_observe {"resync":true}` |
| `REVIEW_WAIT` | Wait for settlement |
| `REVIEW_REQUIRED` | Read the outstanding report and submit the review |
| `REVIEW_UNAVAILABLE` | Check the profile directory and `experience.pending_error`, then reconnect |

## Security and deployment

The quick start disables local simulation. Enabling `STRONGHOLD_LOCAL_BATTLE=1` can run code from the game server in Node.js on your machine. Use only trusted servers. Both the [example environment](.env.example) and the Python driver enable this by default. Game operators can [install the read-only plugin](docs/plugin-install.md) to supply simulation files.

Keep credentials private. Use HTTPS and Basic Auth for [remote MCP](docs/deploy.md). Keep the unauthenticated Python driver on loopback.

[Tool reference](docs/configuration.md) · [Actions](docs/protocol.md) · [Observation fields](docs/observation.md) · [Architecture](docs/architecture.md) · [Training rooms](docs/training-rooms.md) · [Roadmap](ROADMAP.md)

## License

The code in this repository is MIT licensed, see [LICENSE](LICENSE).

This is companion tooling for the unofficial fan work [Stronghold Protocol: Alliance](https://github.com/sganggs/Stronghold-Protocol) and is not affiliated with
Hypergryph, Yostar or their affiliates. *Arknights* and all related names, characters, assets and data belong to their
respective owners. This repository contains no game assets, data files or upstream server code. The simulation and data
come from your game installation or server at runtime and remain under upstream's GPL-3.0-or-later license and
[NOTICE.md](https://github.com/sganggs/Stronghold-Protocol/blob/master/NOTICE.md) — for learning and personal non-commercial use only.

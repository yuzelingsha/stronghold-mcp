# stronghold-mcp · Python SDK

The SDK uses the Python standard library and a local Node.js driver. The driver keeps one MCP session connected between Python calls. For a regular MCP client, follow the [stdio quick start](../README.en.md#connect-a-local-mcp-client).

## Setup

Use Node.js 22 or later and Python 3.10 or later. Run both terminals from the repository root. The driver reads `.env` at startup and enables local battle simulation by default. Set `STRONGHOLD_LOCAL_BATTLE=0` to observe without downloading and executing simulation code. Only enable local simulation for trusted game servers.

In the first terminal, install the dependencies and leave the driver running.

```bash
npm ci
python -m pip install -e python/
node driver/drive-daemon.mjs
```

In the second terminal, run the [observation example](examples/01_observe.py).

```bash
python python/examples/01_observe.py
```

The default driver address is `127.0.0.1:8899`. If you change `DRIVER_HOST` or `DRIVER_PORT`, set them in the Python process environment too. The driver has no authentication. Keep it on loopback.

## Read a seat

```python
from stronghold_agent import Agent

with Agent.connect(name="Observer") as game:
    obs = game.driver.tool("stronghold_observe", {"detail": "full", "resync": True})
    print(obs["connected"], obs["room"].get("code"), obs["phase"])
```

The example requests a full snapshot because the driver can reuse a previous connection. Repeated calls to `game.observe()` in the same phase may omit unchanged sections.

A lobby has no preparation phase. Check the current room and pending reviews first. For a fresh solo game, use `game.create_room(mode="solo")`, inspect the room, then call `game.start_room()`. Handle setup and draft choices as they appear before waiting for `PREP`.

| Task | Methods |
|---|---|
| Look up rules and actions | `game.guide()`, `game.protocol()` |
| Join another host | `game.join(code)`, `game.room_ready()` |
| Inspect the board | `game.observe()`, `game.tiles_for(piece, obs)` |
| Act in preparation | `game.buy(slot)`, `game.place(uid, row, col, direction="RIGHT")`, `game.ready()` |
| Send a protocol action | `game.send("g.buy", slot=0)` |

Rejected actions raise `ActionError`. Use `try_act()` for individual results. See the [Agent API](stronghold_agent/agent.py), [action aliases](stronghold_agent/actions.py), [examples](examples/) and [configuration](../docs/configuration.md).

[MIT license](../LICENSE)

/**
 * Run the match's battles locally, with the game's own deterministic simulation.
 *
 * Why an agent needs this: the protocol hands the client a battle *spec* (`b.start`) and expects the
 * client to simulate it and report progress (`b.progress`) and the result (`b.result`). A browser does
 * that in real time. An agent that plays thousands of matches does not need the wall-clock part.
 *
 * Two pacings, chosen PER BATTLE from the room's own state:
 *
 *   realtime  the browser's pacing — a 250 ms timer advancing `b.start.speed × 0.25 s` of battle per
 *             tick. A normal room always gets this, so nothing about a normal match is accelerated.
 *
 *   burst     the SAME simulation stepped to its end at once, so the round ends as soon as the result
 *             is known. It executes an identical tick count and returns an identical result — only the
 *             real time between ticks is gone.
 *
 * A burst is used ONLY inside a training room (`room.create { train: true }`, which surfaces as
 * `room.state.train === true`). A normal room therefore runs exactly as a browser does.
 *
 * STRONGHOLD_BATTLE_MODE
 *   'auto'      (default) burst inside a training room, realtime everywhere else
 *   'fast'      always burst — only for a machine that plays nothing but training rooms
 *   'realtime'  always the browser pacing
 *
 * The simulation itself arrives asynchronously (it is fetched from the game server on first use), so
 * the runner is attached immediately and the first `b.start` waits for it. Nothing else blocks.
 */

import { attachCombatReport } from './report.js';

/** Hard guard against a battle that never reports finished (2M steps ≈ 18.5 h of game time). */
const MAX_STEPS = 2_000_000;

/** @param {Record<string,string|undefined>} [env] @returns {'auto'|'fast'|'realtime'} */
export function battlePacing(env = process.env) {
  const v = String(env.STRONGHOLD_BATTLE_MODE ?? '').trim().toLowerCase();
  if (v === 'fast' || v === 'realtime') return v;
  return 'auto';
}

/**
 * Whether this runner may be the authority for a battle, judged by the content it names.
 *
 * This checks the base content. Other official versions use a separate, verified engine tree.
 * A room with gameplay plugins runs on a content set: `b.start.spec.cs` names it, and the server
 * checks only that a result names the same set — so a result simulated on the original data but
 * labelled with the room's set would pass as plausible and be wrong. The browser declines such a battle
 * (public/js/battle/runner.js csAccepted) and lets the server's deadline hand the field to the server;
 * so does this runner. A spec with no `cs`, or the original content's own (`welcome.content.vanilla`),
 * is fine; so is nothing at all while the original content is unknown.
 */
export function contentAccepted(cs, welcome) {
  if (typeof cs !== 'string' || cs === '') return true;
  const vanilla = welcome?.content?.vanilla;
  return typeof vanilla === 'string' && vanilla !== '' && cs === vanilla;
}

/** Whether the session is in a training room: `room.state` carries `train: true` only for one. */
export function isTrainingRoom(client) {
  const room = client?.last?.['room.state'];
  return !!(room && room.train === true);
}

/**
 * Attach a local battle runner to a client.
 *
 * @param {import('../game-client.js').StrongholdClient} client
 * @param {() => Promise<{ spec: object, constants: { TICK: number } }>} getSim
 *   Resolves the simulation lazily. Remote loaders can revalidate between battles.
 * @param {{ mode?: 'auto'|'fast'|'realtime', env?: Record<string,string|undefined>, refreshBetweenBattles?: boolean }} [options]
 * @returns {{ mode: string, ready: boolean, fast: boolean, current: object|null, lastResult: object|null, error: string|null }}
 */
export function attachLocalBattleClient(client, getSim, options = {}) {
  const env = options.env || process.env;
  const mode = options.mode || battlePacing(env);
  const battles = new Map();
  // Keep only the latest pool/end frames for authoritative starts currently loading.
  const starting = new Map();
  const status = client.battleSimulation = {
    enabled: true, mode, ready: false, fast: false, current: null, lastResult: null, report: null, error: null,
    pending: 0, source: null, fingerprint: null, declined: null,
  };

  let simPromise = null;
  let versionSim = null;
  const baseRange = client.attackRangeGrid;

  function resetVersion() {
    if (!versionSim) return;
    versionSim = null;
    client.attackRangeGrid = baseRange;
    Object.assign(status, { ready: false, source: null, fingerprint: null, error: null });
  }

  function official(spec) {
    const room = client.last['room.state'];
    return !!(options.getVersionSim && spec?.version && spec.cs && room?.content?.vanilla === true
      && room.version === spec.version && room.content.version === spec.version && room.content.cs === spec.cs);
  }

  function forVersion(spec) {
    if (versionSim?.cs === spec.cs) return versionSim.promise;
    Object.assign(status, { ready: false, source: null, fingerprint: null, error: null });
    status.pending += 1;
    const promise = options.getVersionSim(spec).then(loaded => {
      if (loaded.cs !== spec.cs || loaded.version !== spec.version) throw new Error('Battle version changed during loading');
      if (versionSim?.promise === promise && official(spec)) {
        client.attackRangeGrid = loaded.attackRange ?? baseRange;
        Object.assign(status, { ready: true, source: loaded.via, fingerprint: loaded.cs, error: null });
      }
      return loaded;
    }).finally(() => { status.pending -= 1; });
    versionSim = { cs: spec.cs, promise };
    promise.catch(() => { if (versionSim?.promise === promise) versionSim = null; });
    return promise;
  }

  // Load before the first combat deadline. This only prepares modules and does not run a battle.
  client.on('room.state', room => {
    if (versionSim?.cs !== room.content?.cs || !official(room.content)) resetVersion();
    if (!official(room.content)) return;
    if (room.seats?.some(s => s?.playerId === client.playerId && s.content === 'ready')) {
      void forVersion(room.content).catch(error => {
        if (official(room.content)) status.error = `simulation unavailable: ${error.message}`;
      });
    }
  });

  /** Keep successful loads, with optional revalidation when no battle is using the runner. */
  function sim(refresh = false) {
    if (refresh && status.pending === 0 && battles.size === 0) simPromise = null;
    if (!simPromise) {
      status.pending += 1;
      status.ready = false;
      simPromise = Promise.resolve()
        .then(() => getSim())
        .then((loaded) => {
          status.ready = true;
          // `source` for a local installation, `via` for a fetched tree ('plugin' or 'crawl').
          status.source = loaded.source ?? loaded.via ?? null;
          status.fingerprint = loaded.fingerprint ?? null;
          status.error = null;
          return loaded;
        })
        .catch((error) => {
          simPromise = null;
          status.ready = false;
          status.error = `simulation unavailable: ${error?.message ?? error}`;
          client.lastError = status.error;
          throw error;
        })
        .finally(() => { status.pending -= 1; });
    }
    return simPromise;
  }

  /** The pacing of the battle now being run: burst only for a training room (or a forced 'fast'). */
  const burst = () => mode === 'fast' || (mode === 'auto' && isTrainingRoom(client));

  function stop(entry) {
    clearTimeout(entry.timer);
    entry.meter?.detach();
    entry.reportCollector?.detach();
    battles.delete(entry.id);
  }

  function fail(error, entry) {
    status.error = error?.message ?? String(error);
    client.lastError = `Battle simulation: ${status.error}`;
    console.error('[stronghold-mcp] battle simulation failed:', error);
    if (entry) stop(entry);
  }

  /** The progress object both pacings send (the protocol's b.progress). */
  function progressOf(spec, entry) {
    const p = spec.battleProgress(entry.battle);
    const boss = entry.spec.kind === 'boss' || entry.spec.kind === 'hidden';
    const progress = {
      battleId: entry.id,
      gt: p.gt,
      killed: Math.min(p.killed, p.total),
      total: p.total,
      done: p.done,
      leaks: boss ? entry.meter.lp : p.leaks,
    };
    if (Number.isFinite(p.resolved)) progress.resolved = Math.min(p.resolved, p.total);
    if (p.left) progress.left = p.left;
    if (boss) {
      progress.bossDmg = entry.battle.sharedBoss?.cum || 0;
      if (entry.battle.sharedBoss?.byPlayer) progress.by = { ...entry.battle.sharedBoss.byPlayer };
      const hits = entry.battle.leaderHits?.();
      if (hits?.length) progress.ops = hits.slice().sort((a, b) => b.dmg - a.dmg || a.uid - b.uid).slice(0, 48);
      if (p.leaksBy) progress.leaksBy = p.leaksBy;
    }
    return progress;
  }

  /** Only a verified engine may name its content set in the result. */
  function finish(spec, entry, extra = {}) {
    const rawResult = entry.battle.result();
    const report = entry.reportCollector?.finish(rawResult) ?? null;
    if (report && ['boss', 'hidden'].includes(entry.spec.kind) && Number.isFinite(entry.meter?.lp)) {
      report.field_lp_cost = entry.meter.lp;
    }
    // The simulation's raw result does not carry the round; the battle spec does.
    if (report && report.round == null) report.round = entry.spec.round ?? null;
    const result = spec.compactResult(rawResult);
    client._send({ t: 'b.result', battleId: entry.id, result, ...(entry.loaded.cs ? { cs: entry.loaded.cs } : {}) });
    entry.sent = true;
    status.lastResult = {
      battleId: entry.id, round: entry.spec.round, kind: entry.spec.kind,
      reason: result.reason, time: result.time, killed: result.killed, total: result.total,
      report, ...extra,
    };
    status.report = report;
    client.emit('battle.report', status.lastResult);
    entry.meter?.detach();
  }

  /** The browser's pacing: one 250 ms slice at a time. */
  function tick(spec, entry) {
    try {
      if (!client.connected || !entry.authoritative || entry.sent) return;
      if (client.last['m.public']?.paused) {
        entry.timer = setTimeout(() => tick(spec, entry), 250);
        return;
      }
      // The battle speed the SERVER declared (b.start.speed = Match.gameSpeed, 2× on a normal
      // deployment). m.public carries no gameSpeed, so the field's own speed is the truthful source.
      const speed = Number(entry.speed) || Number(client.last['m.public']?.gameSpeed) || 2;
      const ticks = Math.max(1, Math.round(speed * 0.25 / entry.loaded.constants.TICK));
      for (let i = 0; i < ticks && !entry.battle.finished; i++) entry.battle.step();
      const progress = progressOf(spec, entry);
      client._send({ t: 'b.progress', ...progress });
      status.current = { round: entry.spec.round, kind: entry.spec.kind, ...progress };
      if (entry.battle.finished) finish(spec, entry);
      else entry.timer = setTimeout(() => tick(spec, entry), 250);
    } catch (error) {
      fail(error, entry);
    }
  }

  /** The training pacing: step to the end now, report once. */
  function run(spec, entry) {
    try {
      if (!client.connected || !entry.authoritative || entry.sent) return;
      const t0 = Date.now();
      let steps = 0;
      while (!entry.battle.finished && steps < MAX_STEPS) { entry.battle.step(); steps++; }
      const simMs = Date.now() - t0;
      const progress = progressOf(spec, entry);
      client._send({ t: 'b.progress', ...progress });
      status.current = { round: entry.spec.round, kind: entry.spec.kind, ...progress, steps, simMs };
      if (!entry.battle.finished) {
        status.error = `battle did not finish within ${MAX_STEPS} steps`;
        return;
      }
      finish(spec, entry, { steps, simMs });
    } catch (error) {
      fail(error, entry);
    }
  }

  function endBattle(entry, msg) {
    try {
      if (msg.reason === 'takeover' || entry.sent || !client.connected) return;
      entry.battle.forceEnd(msg.reason === 'timeout' ? 'timeout' : 'forced');
      const progress = progressOf(entry.loaded.spec, entry);
      client._send({ t: 'b.progress', ...progress });
      status.current = { round: entry.spec.round, kind: entry.spec.kind, ...progress };
      finish(entry.loaded.spec, entry);
    } catch (error) {
      fail(error, null);
    } finally {
      stop(entry);
    }
  }

  async function onStart(msg) {
    if (!msg.authoritative) return;
    if (battles.has(msg.battleId) || starting.has(msg.battleId)) return;
    const versioned = official(msg.spec);
    const socket = client.ws;
    if (!versioned && (msg.spec?.version || !contentAccepted(msg.spec?.cs, client.welcome))) {
      status.declined = {
        battleId: msg.battleId, round: msg.spec?.round ?? null, cs: String(msg.spec?.cs).slice(0, 12),
        reason: 'the battle runs on a content set this runner does not have; the server simulates it',
      };
      return;
    }
    const pending = {};
    starting.set(msg.battleId, pending);
    let loaded;
    try {
      loaded = versioned ? await forVersion(msg.spec) : await sim(options.refreshBetweenBattles === true);
      if (!client.connected || socket !== client.ws || starting.get(msg.battleId) !== pending) return;
      if (versioned && !official(msg.spec)) return;
      status.declined = null;
    } catch (error) {
      if (starting.get(msg.battleId) === pending) fail(error, null);
      return;
    } finally {
      if (starting.get(msg.battleId) === pending) starting.delete(msg.battleId);
    }
    let entry = null;
    try {
      const battle = loaded.spec.createBattleFromSpec(msg.spec, null, { recordEvents: false, quiet: true });
      const playerId = client.playerId || msg.playerId;
      const units = msg.spec.players?.find(p => p.playerId === playerId)?.units;
      const reportCollector = attachCombatReport(battle, { playerId, units });
      entry = {
        id: msg.battleId, fieldId: msg.fieldId, spec: msg.spec, battle, loaded,
        meter: loaded.spec.attachLpMeter(battle), reportCollector, authoritative: true, sent: false, timer: null,
        speed: Number(msg.speed) || 0,
      };
      battles.set(entry.id, entry);
      // Catch up to whatever the server already simulated before handing us the battle.
      let steps = 0;
      while (!battle.finished && battle.time < (Number(msg.elapsed) || 0) && steps < MAX_STEPS) { battle.step(); steps++; }
      status.error = null;
      status.fast = burst();
      status.current = { battleId: entry.id, round: msg.spec.round, kind: msg.spec.kind, gt: battle.time };
      if (pending.pool) battle.sharedBoss?.sync(pending.pool.hp, pending.pool.acked?.[entry.fieldId]);
      if (pending.end) return endBattle(entry, pending.end);
      if (status.fast) run(loaded.spec, entry);
      else entry.timer = setTimeout(() => tick(loaded.spec, entry), 0);
    } catch (error) {
      fail(error, entry);
    }
  }

  client.on('b.start', (msg) => { void onStart(msg); });

  client.on('b.pool', (msg) => {
    for (const pending of starting.values()) pending.pool = msg;
    for (const entry of battles.values()) entry.battle.sharedBoss?.sync(msg.hp, msg.acked?.[entry.fieldId]);
  });

  client.on('b.end', (msg) => {
    const entry = battles.get(msg.battleId);
    if (entry) return endBattle(entry, msg);
    if (msg.reason === 'takeover') starting.delete(msg.battleId);
    else if (starting.has(msg.battleId)) starting.get(msg.battleId).end = msg;
  });

  client.on('socket.close', () => {
    starting.clear();
    for (const entry of battles.values()) stop(entry);
  });

  function clearMatch() {
    starting.clear();
    for (const entry of battles.values()) stop(entry);
    Object.assign(status, { current: null, lastResult: null, report: null, declined: null });
    if (status.ready) status.error = null;
  }
  // The next game in this room can keep the loaded engine, never the last battle.
  client.on('match.changed', clearMatch);
  client.on('room.left', () => {
    clearMatch();
    resetVersion();
    simPromise = null;
    Object.assign(status, { ready: false, source: null, fingerprint: null, error: null });
  });

  // `status` is what goes into a snapshot, so it must stay plain JSON — the awaitable handle is
  // returned beside it instead of hanging off it.
  return { status, whenReady: () => versionSim?.promise ?? sim() };
}

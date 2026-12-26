/**
 * Match log for review: a `match` line, a `round` line per fight with the lineup that went in, a `battle` line per
 * report this seat's runner produced, and a `result` line at the settlement.
 *
 * The active log and one settled log per official version stay in this player session. STRONGHOLD_RECORD_DIR also appends every
 * match to its own `.jsonl` file there; a public deployment leaves it unset.
 *
 * Every field is picked by name, so a line holds game ids and numbers. Player names and messages stay out: notes
 * written from these files last across matches, and another seat's text must not travel with them.
 *
 * Recording never gets in the way of play: a failed write lands in `client.recorder.error`.
 *
 * A training room runs a fight within one server tick, so the seat often never sees a frame with the battle phase. A
 * round's line therefore comes from the last prep state as soon as anything shows the prep ended; a battle frame that
 * does arrive writes the same line from the frames in hand.
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bandDecision } from './choices.js';
import { HISTORY_LIMIT, openExperience } from './experience.js';
import { BASE_VERSION, roomModeId, selectedVersion, versionInfo } from './version.js';

const RECORD_VERSION = 1;
/** The phases a lineup goes to battle in. UNITE is left out: it fights with the lineup COMBAT recorded. */
const BATTLE_PHASES = new Set(['COMBAT', 'FINAL_ASSAULT', 'HIDDEN_CORE']);
/** No match is being played in these. */
const IDLE_PHASES = new Set(['LOBBY', 'RESULT']);

const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => value != null && typeof value === 'object' && !Array.isArray(value);
const orNull = (value) => value ?? null;

const numbers = (raw) => Object.fromEntries(Object.entries(raw ?? {}).filter(([, value]) => typeof value === 'number'));
const itemIds = (raw) => list(raw).map((item) => (isObject(item) ? orNull(item.id) : orNull(item)));

function pieceLines(raw) {
  return list(raw).filter((piece) => isObject(piece) && piece.id != null).map((piece) => {
    const line = { uid: orNull(piece.uid), kind: orNull(piece.kind), id: piece.id };
    if (piece.golden != null) line.golden = !!piece.golden;
    if (piece.count != null) line.count = piece.count;
    const items = itemIds(piece.items);
    if (items.length) line.items = items;
    if (piece.row != null) Object.assign(line, { row: piece.row, col: orNull(piece.col), dir: orNull(piece.dir) });
    return line;
  });
}

const bondLines = (raw) => list(raw).filter(isObject).map((bond) => ({
  id: orNull(bond.bondId),
  count: orNull(bond.count),
  active: orNull(bond.active),
  tier: orNull(bond.tier),
  layers: orNull(bond.layers),
}));

/** Works from m.public or, for a match that never reached a battle here, m.result: both name the setup. */
function matchLine(client, frame) {
  const lobby = client.last['room.state'];
  const version = frame.t ? frame.version ?? BASE_VERSION : lobby?.version ?? BASE_VERSION;
  const info = versionInfo(client.welcome, version);
  // A result replay after a kick can arrive without a room. Don't associate its
  // content or private receipt with whatever room the player joined afterwards.
  const room = frame.t !== 'm.result' && (lobby?.version ?? BASE_VERSION) === version ? lobby ?? {} : {};
  const content = room.content?.cs ?? (room.code && room.content?.vanilla !== false ? info.cs : null);
  return {
    type: 'match',
    room: orNull(room.code),
    ...(room.train ? { train: true } : {}),
    ...(room.test ? { test: true } : {}),
    content: orNull(content),
    version, version_label: info.label,
    vanilla: orNull(room.content?.vanilla),
    mode: frame.modeId ?? roomModeId(room),
    difficulty: frame.difficulty ?? room.difficulty ?? null,
    stage: orNull(frame.stageId),
    boss: orNull(frame.bossId),
    band_decision: frame.t === 'm.result' ? null : bandDecision(frame, client.last['m.private'], client.acceptedBand),
    hidden_boss: orNull(frame.hiddenBossId),
    last_round: orNull(frame.lastRound),
    boss_round: orNull(frame.bossRound),
    hidden_round: orNull(frame.hiddenRound),
    factions: list(frame.factions),
    disabled_bonds: list(frame.disabledBonds),
    drawn_disabled_bonds: list(frame.drawnDisabledBonds),
    banned_chess: list(frame.bannedChess),
    seat: frame.t === 'm.result' ? null : orNull(client.last['m.private']?.seat),
  };
}

function roundLine(client, pub) {
  const priv = client.last['m.private'] ?? {};
  return {
    type: 'round',
    round: orNull(pub.round),
    phase: pub.phase,
    alive: orNull(priv.alive),
    lp: orNull(priv.lp),
    ...(pub.teamLp != null ? { team_lp: pub.teamLp } : {}),
    funds: orNull(priv.funds),
    level: orNull(priv.shop?.level),
    band: orNull(priv.bandId),
    autoplay: !!pub.players?.find(p => p.playerId === client.playerId)?.autoplay,
    command_effect: orNull(priv.command?.effectId),
    deploy_count: orNull(priv.deployCount),
    deploy_cap: orNull(priv.deployCap),
    board: pieceLines(priv.board),
    hand: pieceLines(priv.hand),
    temp: pieceLines(priv.temp),
    bonds: bondLines(priv.bonds),
    seats: list(pub.players).filter(isObject).map((p) => ({
      seat: orNull(p.seat),
      bot: orNull(p.isBot),
      alive: orNull(p.alive),
      lp: orNull(p.lp),
      band: orNull(p.bandId),
      level: orNull(p.shopLevel),
      board_count: orNull(p.boardCount),
    })),
  };
}

function battleLine(battle) {
  return {
    type: 'battle',
    round: orNull(battle.round),
    kind: orNull(battle.kind),
    reason: orNull(battle.reason),
    time: orNull(battle.time),
    killed: orNull(battle.killed),
    total: orNull(battle.total),
    report: orNull(battle.report),
  };
}

function resultLine(client, raw) {
  return {
    type: 'result',
    seed: orNull(raw.seed),
    victory: orNull(raw.victory),
    rounds_passed: orNull(raw.roundsPassed),
    reason: orNull(raw.reason),
    hidden_reached: orNull(raw.hiddenReached),
    hidden_cleared: orNull(raw.hiddenCleared),
    team_lp: orNull(raw.teamLp),
    duration_ms: orNull(raw.durationMs),
    ...(raw.test ? { test: true } : {}),
    players: list(raw.players).filter(isObject).map((p) => ({
      me: p.playerId === client.playerId,
      seat: orNull(p.seat),
      bot: orNull(p.isBot),
      left: orNull(p.left),
      takeover: Number.isInteger(p.aiTakeoverRound),
      alive: orNull(p.alive),
      victory: orNull(p.victory),
      rounds_passed: orNull(p.roundsPassed),
      eliminated_round: orNull(p.eliminatedRound),
      lp: orNull(p.lp),
      band: orNull(p.bandId),
      title: orNull(isObject(p.title) ? p.title.id : p.title),
      credited_kills: orNull(p.creditedKills),
      stats: numbers(p.stats),
      bonds: bondLines(p.bonds),
      lineup: list(p.lineup).filter(isObject).map((unit) => ({
        id: orNull(unit.id),
        tier: orNull(unit.tier),
        golden: orNull(unit.golden),
        row: orNull(unit.row),
        col: orNull(unit.col),
        items: itemIds(unit.items),
      })),
    })),
  };
}

// Keep only this seat's numeric results and game ids. Never carry a chat message,
// player name, room code, opponent's lineup or arbitrary plugin text into another game.
const comparable = (a, b) => a.version === b.version && a.content === b.content
  && a.mode === b.mode && a.difficulty === b.difficulty;

// Only attribute a drop to one fight when its two LP readings are adjacent.
export function roundLoss(log, round, next, me) {
  if (!Number.isInteger(round.round) || round.lp == null) return null;
  const after = log.settledLp?.[round.round] ?? (next ? (next.round === round.round + 1 ? next.lp : null)
    : (round.round === (me?.eliminated_round ?? me?.rounds_passed) ? me?.lp : null));
  return after == null ? null : Math.max(0, round.lp - after);
}

function rememberResult(client, result, settledAt) {
  const { lines } = client.matchLog;
  const match = lines[0];
  const me = result.players.find(p => p.me);
  if (!me || me.left || me.bot || me.takeover || match.test || result.test || match.train
    || !match.mode || !match.content || match.vanilla === false || !me.band) return;
  const rounds = lines.filter(line => line.type === 'round' && line.alive && Number.isInteger(line.round));
  if (!rounds.length) return;
  let loss = null;
  for (let i = 0; i < rounds.length; i++) {
    const r = rounds[i];
    const lost = roundLoss(client.matchLog, r, rounds[i + 1], me);
    if (lost == null || lost <= (loss?.lp_lost ?? 0)) continue;
    const battle = lines.find(b => b.type === 'battle' && b.round === r.round && b.kind !== 'unite');
    const enemies = Object.entries(battle?.report?.leaked_by_enemy ?? {})
      .filter(([, count]) => Number.isFinite(count) && count > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, 2).map(([id, count]) => ({ id, count }));
    loss = { round: r.round, lp_lost: lost, level: r.level, deployed: r.deploy_count,
      cap: r.deploy_cap, leaks: battle?.report?.leaks ?? null, enemies };
  }
  const bonds = me.bonds.filter(b => b.active).sort((a, b) => b.layers - a.layers).slice(0, 2);
  const { version, version_label, content, mode, difficulty } = match;
  const history = client.versionHistory.get(version) ?? { entries: [] };
  history.latest = client.matchLog;
  const entry = { id: client.matchLog.id, settled_at: settledAt, version, version_label, content, mode, difficulty,
    stage: match.stage, band: me.band, victory: me.victory,
    rounds_passed: me.rounds_passed, leaks: me.stats.leaks ?? null, worst_round: loss,
    autoplay: rounds.some(r => r.autoplay), bonds: bonds.map(b => ({ id: b.id, layers: b.layers })) };
  history.entries.unshift(entry);
  history.entries.length = Math.min(history.entries.length, HISTORY_LIMIT);
  client.versionHistory.set(version, history);
  client.experience.save?.(entry);
}

// Full reviews remain bound to the game seat. Durable summaries follow the
// configured profile even when the server assigns this session a new player id.
function entriesFor(client, version) {
  const rows = new Map();
  for (const row of client.experience?.read?.(version) ?? []) rows.set(row.id, row);
  if (client.historyPlayer === client.playerId) {
    for (const row of client.versionHistory?.get(version)?.entries ?? []) rows.set(row.id, row);
  }
  return [...rows.values()].sort((a, b) => b.settled_at - a.settled_at || b.id.localeCompare(a.id))
    .slice(0, HISTORY_LIMIT);
}

function roomContext(client) {
  const room = client.last['room.state'];
  if (!room) return null;
  const pub = client.last['m.public'];
  const live = room.inMatch && pub && (pub.version ?? BASE_VERSION) === (room.version ?? BASE_VERSION);
  return matchLine(client, live ? pub : {});
}

export function recentMatches(client, data = {}, match = null) {
  const target = match ?? roomContext(client);
  if (!target?.content || target.train || target.test || target.vanilla === false || !target.mode) return [];
  const entries = entriesFor(client, target.version);
  return entries.filter(entry => comparable(entry, target)).slice(0, 3)
    .map(({ content, band, bonds, worst_round, ...entry }) => ({
      ...entry, version_label: target.version_label ?? entry.version_label ?? entry.version,
      band, band_name: data.bands?.[band]?.name,
      worst_round: worst_round && { ...worst_round,
        enemies: worst_round.enemies.map(e => ({ ...e, name: data.enemies?.[e.id]?.name })) },
      bonds: bonds.map(b => ({ ...b, name: data.bonds?.[b.id]?.name })),
    }));
}

// A deliberate history request can cross versions. Never join an older season's
// records to the active room's name tables or its rules.
export function historyByVersion(client, requested) {
  const versions = [];
  const ids = requested ? [requested] : new Set([
    ...(client.historyPlayer === client.playerId ? client.versionHistory?.keys() ?? [] : []),
    ...(client.experience?.versions?.() ?? []),
  ]);
  for (const version of ids) {
    const entries = entriesFor(client, version);
    if (!entries.length) continue;
    const version_label = entries[0].version_label ?? versionInfo(client.welcome, version).label;
    const matches = entries.slice(0, requested ? HISTORY_LIMIT : 3)
      .map(({ version, version_label, ...row }) => row);
    versions.push({ version, version_label, retained: entries.length, matches });
  }
  return { versions, experience: client.experience?.status };
}

export function reviewTarget(client, requested) {
  const room = roomContext(client);
  const last = client.historyPlayer === client.playerId ? client.matchLog : null;
  const version = requested ?? room?.version ?? last?.lines[0]?.version ?? selectedVersion(client).id;
  const latest = client.historyPlayer === client.playerId ? client.versionHistory?.get(version)?.latest : null;
  const here = last?.lines[0]?.version === version ? last : null;
  const live = client.last['room.state']?.inMatch;
  const pub = client.last['m.public'];
  const ownGame = here && pub && (pub.matchId ? here.serverId === pub.matchId : here.active);
  let log;
  if (requested) log = ownGame ? here : latest ?? here;
  else if (!room) log = here;
  else if (live) log = ownGame ? here : null;
  else log = [here, latest].find(item => item && comparable(item.lines[0], room));
  const match = log?.lines[0] ?? (room?.version === version ? room : requested ? entriesFor(client, version)[0] : null);
  return { log, match, version, version_label: match?.version_label ?? versionInfo(client.welcome, version).label,
    scope: log ? (ownGame && live ? 'current' : 'previous') : 'none' };
}

/** `2026-10-31T06:25:39.123Z` -> `20261031T062539Z`: the file names sort by start time. */
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]|\.\d+/g, '');

/** The battle a prep leads to, for a round line written without seeing that battle's frame. */
function battlePhaseAfter(pub) {
  if (pub.hiddenRound != null && pub.round === pub.hiddenRound) return 'HIDDEN_CORE';
  if (pub.bossRound != null && pub.round === pub.bossRound) return 'FINAL_ASSAULT';
  return 'COMBAT';
}

/**
 * Record this seat's matches: always the latest one in memory, and every one on disk when the environment asks for it.
 *
 * @param {import('./game-client.js').StrongholdClient} client
 * @param {{ env?: Record<string,string|undefined>, now?: () => number }} [options]
 * @returns {{ dir: string, match: string|null, file: string|null, records: number, error: string|null }|null}
 *   the status also kept on `client.recorder`, or null when recording is off
 */
export function attachRecorder(client, { env = process.env, now = Date.now } = {}) {
  const configured = String(env.STRONGHOLD_RECORD_DIR ?? '').trim();
  const dir = configured ? resolve(configured) : null;
  const status = dir ? (client.recorder = { dir, match: null, file: null, records: 0, error: null }) : null;
  /** The match being written; null between matches. `status` and `client.matchLog` keep the last one for a review. */
  let current = null;
  /** A reconnect may replay the last result. A fixed seed alone is not a match id. */
  let settled = null;
  let matchId = null;
  client.versionHistory = new Map();
  client.historyPlayer = client.playerId;
  client.experience = openExperience(client, env);
  /** The latest state of the prep under way: the round line it will become, and the funds left in it. */
  let prep = null;

  client.on('welcome', frame => {
    if (client.historyPlayer !== frame.playerId) {
      current = prep = settled = matchId = null;
      client.matchLog = client.acceptedBand = null;
      client.versionHistory.clear();
      client.historyPlayer = frame.playerId;
    }
  });

  function append(line) {
    const record = { v: RECORD_VERSION, match: current.id, at: new Date(now()).toISOString(), ...line };
    client.matchLog.lines.push(record);
    if (!status) return;
    // Memory holds the line whatever the disk does; lines that could not be written wait for the next attempt.
    current.unwritten.push(record);
    mkdirSync(dir, { recursive: true });
    while (current.unwritten.length) {
      appendFileSync(current.file, `${JSON.stringify(current.unwritten[0])}\n`);
      current.unwritten.shift();
      status.records += 1;
    }
    status.error = null;
  }

  function open(frame) {
    const id = `${stamp(now())}-${randomBytes(3).toString('hex')}`;
    current = { id, file: dir ? join(dir, `${id}.jsonl`) : null, round: 0, seen: new Set(), unwritten: [] };
    client.matchLog = { id, serverId: frame.matchId, active: true, lines: [], settledLp: {} };
    if (status) Object.assign(status, { match: id, file: current.file, records: 0 });
    append(matchLine(client, frame));
  }

  const guarded = (handler) => (frame) => {
    try {
      handler(frame);
    } catch (error) {
      const message = error?.message ?? String(error);
      if (status) status.error = message;
      console.error('[stronghold-mcp] match record failed:', message);
    }
  };

  function writeRound(line) {
    const key = `${line.round}/${line.phase}`;
    if (current.seen.has(key)) return;
    current.seen.add(key);
    current.round = line.round;
    append(line);
  }

  /** The prep is over: its round goes into the log with the state it ended in. */
  function closePrep() {
    if (!prep || !current) return;
    writeRound(prep.line);
    prep = null;
  }

  // The first battle opens the file, not the first frame: the setup can still be rerolled before it. A resync sends
  // m.public before m.private, into a cache the hello emptied, so either frame can be the one that completes a round.
  const recordRound = guarded(() => {
    const pub = client.last['m.public'];
    const priv = client.last['m.private'];
    if (pub?.matchId && pub.matchId !== matchId) {
      current = prep = null;
      matchId = pub.matchId;
    }
    if (!priv || !pub || priv.playerId !== client.playerId) return;
    if (pub.phase === 'PREP') {
      prep = { line: { ...roundLine(client, { ...pub, phase: battlePhaseAfter(pub) }), funds_left: orNull(priv.funds) } };
      return;
    }
    // A round going backwards is a new match, after one whose settlement never reached this seat.
    if (current && pub.round < current.round) current = null;
    if (BATTLE_PHASES.has(pub.phase)) {
      if (!current) open(pub);
      const left = prep?.line.round === pub.round ? { funds_left: prep.line.funds_left, command_effect: prep.line.command_effect, band: prep.line.band } : {};
      writeRound({ ...roundLine(client, pub), ...left });
      prep = null;
      return;
    }
    if (prep && !IDLE_PHASES.has(pub.phase)) {
      if (!current) open(pub);
      closePrep();
    }
    // SETTLE already includes the charge after any 联防. Capture it now: waiting
    // for the next battle hides the loss throughout the next preparation.
    if (current && pub.phase === 'SETTLE' && pub.round === current.round) {
      const lp = pub.players?.find(p => p.playerId === client.playerId)?.lp;
      if (Number.isFinite(lp)) client.matchLog.settledLp[pub.round] = lp;
    }
  });
  client.on('m.public', recordRound);
  client.on('m.private', recordRound);

  // A fast runner finishes before the m.public announcing the battle arrives, so a report can be a match's first
  // word. After a settlement the phase is RESULT: a straggler from the last battle opens nothing.
  client.on('battle.report', guarded((battle) => {
    const pub = client.last['m.public'];
    if (!current && pub && !IDLE_PHASES.has(pub.phase)) open(pub);
    if (!current) return;
    closePrep();
    append(battleLine(battle));
  }));

  client.on('m.result', guarded((result) => {
    const identity = result.matchId ?? result.seed;
    if (identity != null && identity === settled && (result.matchId || !current)) return;
    if (current && result.matchId && matchId && result.matchId !== matchId) return;
    if (!current) {
      const pub = client.last['m.public'];
      const same = pub && pub.matchId === result.matchId && (pub.version ?? BASE_VERSION) === (result.version ?? BASE_VERSION);
      open(same ? pub : result);
    }
    const line = resultLine(client, result);
    try {
      append(line);
    } finally {
      settled = identity ?? null;
      current = prep = null;
      rememberResult(client, line, now());
    }
  }));

  const resetMatch = () => {
    if (client.matchLog) client.matchLog.active = false;
    current = prep = matchId = null;
  };
  client.on('match.changed', resetMatch);
  client.on('room.left', resetMatch);

  return status;
}

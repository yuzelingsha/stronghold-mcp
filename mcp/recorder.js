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
import { isDeepStrictEqual } from 'node:util';
import { bandDecision } from './choices.js';
import { HISTORY_LIMIT, newestFirst, openExperience } from './experience.js';
import { debrief, recall, reflect } from './reflection.js';
import { activeReviews, displayReview, playerReminder, playerReviews, reviewEvidence, reviewRequest } from './player-review.js';
import { capturePending } from './pending-log.js';
import { reviewedRounds } from './review.js';
export { roundLoss } from './review.js';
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
  ...(bond.off ? { off: true } : {}),
  ...(bond.thresholds?.length ? { threshold: bond.thresholds[0], counts_hand: !!bond.countsHand } : {}),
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

function roundLine(client, pub, priv = client.last['m.private'] ?? {}) {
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

// Last state the player could change. A private frame with ready=true often
// carries the cleared shop and zero funds while the public frame still says PREP.
function prepEvidence({ own: priv, rewardSeen, operations, truncated }) {
  const offer = priv.shop?.rewardOffer;
  return {
    funds_left: orNull(priv.funds),
    command_effect: orNull(priv.command?.effectId),
    band: orNull(priv.bandId),
    prep: {
      operations, ...(truncated ? { operations_truncated: true } : {}),
      upgrade: orNull(priv.shop?.upgradePrice),
      leaks_before: orNull(priv.stats?.leaks),
      reward_seen: !!rewardSeen,
      reward: list(offer?.slots).some(s => s && !s.sold && s.price === 0),
      hand: pieceLines(priv.hand), temp: pieceLines(priv.temp),
      enemies: [...new Set(list(priv.nextEnemies).map(e => e?.enemyKey).filter(Boolean))],
    },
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

function locate(own, uid) {
  if (!Number.isInteger(uid)) return {};
  for (const area of ['board', 'hand', 'temp']) {
    for (const [idx, p] of list(own[area]).entries()) {
      if (!p) continue;
      if (p.uid === uid) return { piece: p, place: area === 'board'
        ? { area, row: p.row, col: p.col, dir: p.dir } : { area, idx } };
      const item = list(p.items).find(i => i?.uid === uid);
      if (item) return { piece: item, holder: p };
    }
  }
  return {};
}

// Pick values from the observed states. A command target, a card description
// or a caller's free-form request object must never end up in the archive.
function verifiedOperation({ action: { type, fields }, before, after, verified }) {
  const op = { action: type.slice(2), before: before.funds, after: after.funds };
  if (type === 'g.buy') {
    op.id = before.shop.slots[fields.slot]?.id;
    op.idx = fields.slot;
  } else if (type === 'g.levelUp') op.level = after.shop.level;
  else if (type === 'g.freeze') op.frozen = !!after.shop.frozen;
  else if (type === 'g.reward') {
    op.idx = fields.idx;
    op.id = before.shop?.rewardOffer?.slots?.[fields.idx]?.id;
  } else if (type === 'g.command') op.id = before.command?.effectId;
  else if (type === 'g.commandChoice' || type === 'g.choice') {
    op.idx = fields.idx;
    op.id = type === 'g.commandChoice' ? before.commandDraft?.cards?.[fields.idx]?.effectId
      : before.personalChoice?.cards?.[fields.idx]?.id;
  } else if (['g.move', 'g.sell', 'g.art', 'g.equip', 'g.unequip', 'g.destroy'].includes(type)) {
    const { piece, place, holder } = locate(before, fields.itemUid ?? fields.uid);
    if (!piece) return null;
    op.id = piece.id;
    op.uid = piece.uid;
    if (type === 'g.move') {
      op.from = place;
      op.to_uid = verified?.uid ?? piece.uid;
      op.to = locate(after, op.to_uid).place;
    } else if (type === 'g.equip' || type === 'g.unequip') {
      const target = type === 'g.equip' ? locate(before, fields.targetUid).piece : holder;
      if (target) { op.target = target.id; op.target_uid = target.uid; }
    } else if (type === 'g.art') {
      const placed = list(after.board).find(p => p.row === fields.row && p.col === fields.col);
      if (placed) op.to = { area: 'board', row: placed.row, col: placed.col, dir: placed.dir };
    }
  } else if (type !== 'g.refresh') return null;
  return op;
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

// Only the caller's explicitly submitted lessons may add text to the numeric
// results and game ids below. Resolve their scope here, never from tool input.
const comparable = (a, b) => a.version === b.version && a.content === b.content
  && a.mode === b.mode && a.difficulty === b.difficulty;

function rememberResult(client, result, settledAt, data = {}) {
  const { lines } = client.matchLog;
  const match = lines[0];
  const me = result.players.find(p => p.me);
  if (!me || me.left || me.bot || me.takeover || match.test || result.test || match.train
    || !match.mode || !match.content || match.vanilla === false || !me.band) return;
  const allRounds = reviewedRounds(client.matchLog, data, me);
  const rounds = allRounds.filter(({ line }) => line.alive && Number.isInteger(line.round));
  if (!rounds.length) return;
  let loss = null;
  for (const { line: r, view, battle } of rounds) {
    const lost = view.lp_lost;
    if (r.phase !== 'COMBAT' || lost == null || lost <= (loss?.lp_lost ?? 0)) continue;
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
    autoplay: rounds.some(r => r.line.autoplay), bonds: bonds.map(b => ({ id: b.id, layers: b.layers })) };
  // Learn before publishing the settlement. A failure in analysis must not
  // interrupt gameplay or prevent saving an otherwise valid result.
  try {
    const earlier = entriesFor(client, version).filter(r => comparable(r, entry) && r.id !== entry.id);
    entry.reflection = reflect(rounds, data, earlier);
    client.matchLog.debrief = debrief(entry, data);
    delete client.experience.status.review_error;
  } catch {
    client.experience.status.review_error = 'REFLECTION_FAILED';
  }
  history.entries.unshift(entry);
  history.entries.length = Math.min(history.entries.length, HISTORY_LIMIT);
  client.versionHistory.set(version, history);
  // Persist the report in the settlement callback, before m.result can wake
  // a caller. A session can vanish without closing its room or transport.
  const played = rounds.filter(r => r.line.prep && !r.line.autoplay && r.line.round > 0);
  if (!played.length) {
    client.experience.save?.(entry);
    return;
  }
  const evidence = new Map(played.map(r => [r.line.round, reviewEvidence(r, data)]));
  const task = client.matchLog.reviewTask = { entry, rounds: [...evidence.keys()], evidence, persisted: false };
  const item = { task, log: client.matchLog };
  client.unfinished.set(entry.id, item);
  if (client.experience.save) {
    item.retry = () => {
      try {
        task.persisted = client.experience.save(entry, capturePending(item.log, allRounds, result, me, data));
        if (task.persisted) delete item.retry;
      } catch {
        client.experience.status.write_error = 'CAPTURE_FAILED';
      }
    };
    item.retry();
  }
}

// Full reviews remain bound to the game seat. Durable summaries follow the
// configured profile even when the server assigns this session a new player id.
function entriesFor(client, version) {
  const rows = new Map();
  for (const row of client.experience?.read?.(version) ?? []) rows.set(row.id, row);
  if (client.historyPlayer === client.playerId) {
    for (const row of client.versionHistory?.get(version)?.entries ?? []) {
      if (!rows.get(row.id)?.player_review) rows.set(row.id, row);
    }
  }
  return [...rows.values()].sort(newestFirst).slice(0, HISTORY_LIMIT);
}

function roomContext(client) {
  const room = client.last['room.state'];
  if (!room) return null;
  const pub = client.last['m.public'];
  const live = room.inMatch && pub && (pub.version ?? BASE_VERSION) === (room.version ?? BASE_VERSION);
  return matchLine(client, live ? pub : {});
}

function comparableEntries(client, match) {
  const target = match ?? roomContext(client);
  if (!target?.content || target.train || target.test || target.vanilla === false || !target.mode) return [];
  return entriesFor(client, target.version).filter(entry => comparable(entry, target));
}

export function awaitingSettlement(client) {
  const pub = client.last['m.public'];
  const result = client.last['m.result'];
  return client.connected && pub?.phase === 'RESULT' && (!result || (result.matchId && pub.matchId && result.matchId !== pub.matchId));
}

function currentReviewTask(client, beforeGame = false) {
  if (!client.connected || !client.experience) return null;
  if (awaitingSettlement(client)) return null;
  const pub = client.last['m.public'];
  const inMatch = client.last['room.state']?.inMatch && !IDLE_PHASES.has(pub?.phase);
  const current = client.matchLog;
  const own = current?.active && current.reviewTask && (!pub?.matchId || current.serverId === pub.matchId);
  // A reconnected player must be free to finish the match already in progress.
  // Never redirect its wait_event or review to an older match.
  if (!beforeGame && inMatch && !own) return null;
  const local = client.unfinished;
  function pending(item) {
    const { task, log } = item;
    item.retry?.();
    if (task.persisted && (!own || current !== log)) {
      // The seat changed. Read the same restricted projection as a fresh
      // connection rather than forwarding the old player's full live log.
      local.delete(task.entry.id);
      return null;
    }
    const completed = task.persisted && client.experience.completed(task.entry);
    if (completed) {
      task.entry.player_review = completed;
      local.delete(task.entry.id);
      client.reminderSource = null;
      return null;
    }
    return { ...task, log, recovered: log !== current || !own };
  }
  if (own && local.has(current.id)) {
    const live = pending(local.get(current.id));
    if (live) return live;
  }
  for (const item of local.values()) {
    const remaining = pending(item);
    if (remaining) return remaining;
  }
  return client.experience.resume?.() ?? null;
}

export function pendingReview(client) {
  return reviewRequest(currentReviewTask(client), client.experience?.status.scope);
}

export function requireReviewed(client, type, fields) {
  if (!['room.create', 'room.join', 'room.start', 'room.aiRequest'].includes(type)
    && !(type === 'room.ready' && fields.ready)) return;
  if (awaitingSettlement(client)) {
    throw Object.assign(new Error('结算尚未到达，请先等待 m.result。'), { serverCode: 'REVIEW_WAIT', hint: { sent: false } });
  }
  const task = currentReviewTask(client, true);
  if (task) {
    throw Object.assign(new Error('上局尚未复盘。请先读取战报并提交心得，保存成功后再开新局。'), {
      serverCode: 'REVIEW_REQUIRED',
      hint: { sent: false, review_request: reviewRequest(task, client.experience.status.scope) },
    });
  }
  if (client.experience?.status.pending_error) {
    throw Object.assign(new Error('无法读取待复盘记录，请检查经验目录后重新连接。'), {
      serverCode: 'REVIEW_UNAVAILABLE', hint: { sent: false, experience: client.experience.status },
    });
  }
}

export function submitReview(client, { match_id, ...review }) {
  const task = currentReviewTask(client);
  let entry = task?.entry;
  // Retry after losing the receipt or after another session saved first.
  // An already completed match can be acknowledged, never edited.
  if (entry?.id !== match_id) {
    const previous = client.lastSubmitted?.id === match_id ? client.lastSubmitted
      : client.matchLog?.reviewTask?.entry.id === match_id ? client.matchLog.reviewTask.entry : null;
    entry = previous?.player_review ? previous : null;
    if (!entry && client.connected) {
      for (const version of client.experience.versions?.() ?? []) {
        entry = client.experience.read(version).find(r => r.id === match_id && r.player_review);
        if (entry) break;
      }
    }
    if (!entry) throw new Error('只能提交当前待复盘的对局。请核对 review_request.match_id。');
  }
  const { version, mode, difficulty } = entry;
  const duplicate = !!entry.player_review;
  const { evidence: previousEvidence, ...previous } = entry.player_review ?? {};
  if (duplicate && !isDeepStrictEqual(previous, review)) {
    throw new Error('本局已提交。新证据请在下一局复盘中通过 revises 修正。');
  }
  const cited = new Set();
  for (const topic of ['lineup', 'positioning', 'economy']) {
    if (!duplicate && !task.rounds.includes(review[topic].round)) {
      throw new Error(topic + ' 的证据须来自本人操作的回合，可选 ' + task.rounds.join('、'));
    }
    cited.add(review[topic].round);
  }
  if (review.revises && !duplicate) {
    const current = activeReviews(comparableEntries(client, entry));
    if (!current.some(r => r.id === review.revises && r.id !== match_id && r.settled_at <= entry.settled_at)) {
      throw new Error('revises 只能引用同版、同内容、同模式和难度下仍有效的旧模型复盘。');
    }
  }
  const { status, save } = client.experience;
  const receipt = { match_id, version, mode, difficulty, scope: status.scope };
  const evidence = duplicate ? previousEvidence : [...cited].sort((a, b) => a - b).map(number => task.evidence.get(number));
  if (!duplicate) {
    const annotated = { ...review, evidence };
    const reviewed_at = Math.max(Date.now(), entry.settled_at);
    if (save && !save({ ...entry, reviewed_at, player_review: annotated })) {
      if (status.write_error === 'EEXIST') {
        const committed = client.experience.completed(entry);
        if (committed) {
          status.write_error = null;
          entry.player_review = committed;
          client.unfinished.delete(match_id);
          client.lastSubmitted = entry;
          client.reminderSource = null;
          return submitReview(client, { match_id, ...review });
        }
      }
      return { ...receipt, saved: false, persisted: false, retryable: true, error: status.write_error };
    }
    entry.player_review = annotated;
    entry.reviewed_at = reviewed_at;
    client.lastSubmitted = entry;
    client.unfinished.delete(match_id);
    client.reminderSource = null;
  }
  return { ...receipt, saved: true, persisted: !!save, duplicate, evidence,
    ...(review.revises ? { revised: review.revises } : {}) };
}

export function recentMatches(client, data = {}, match = null, entries = comparableEntries(client, match)) {
  return entries.slice(0, 3)
    .map(({ content, reflection, player_review, band, bonds, worst_round, ...entry }) => ({
      ...entry, version_label: entry.version_label ?? versionInfo(client.welcome, entry.version).label,
      band, band_name: data.bands?.[band]?.name,
      worst_round: worst_round && { ...worst_round,
        enemies: worst_round.enemies.map(e => ({ ...e, name: data.enemies?.[e.id]?.name })) },
      bonds: bonds.map(b => ({ ...b, name: data.bonds?.[b.id]?.name })),
    }));
}

export function experienceFor(client, data = {}, match = null) {
  const entries = comparableEntries(client, match);
  const recent = recentMatches(client, data, match, entries);
  const lessons = recall(entries, data);
  const reviews = playerReviews(entries, data, match?.stage ?? client.last['m.public']?.stageId);
  return { experience: client.experience?.status, ...(recent.length ? { recent_matches: recent } : {}),
    ...(reviews.length ? { player_reviews: reviews } : {}),
    ...(lessons.length ? { lessons } : {}) };
}

export function prepReminders(client, data, obs) {
  if (!client.connected || !obs.me.alive || obs.me.ready || !client.last['m.private']) return {};
  const room = client.last['room.state'];
  const pub = client.last['m.public'];
  if (!room?.inMatch || !pub?.matchId || pub.phase !== 'PREP') return {};
  const key = JSON.stringify([pub.matchId, room.version, room.content?.cs, pub.modeId, pub.difficulty]);
  if (client.reminderSource?.key !== key) {
    client.reminderSource = { key, entries: comparableEntries(client) };
  }
  const entries = client.reminderSource.entries;
  const reminders = recall(entries, data, obs);
  const player = playerReminder(entries, obs);
  return { ...(reminders.length ? { lesson_reminders: reminders } : {}), ...(player ? { player_reminder: player } : {}) };
}

export function settlementReview(client, frame) {
  const log = client.matchLog;
  if (!frame || frame.t !== 'm.result' || !log?.debrief || client.historyPlayer !== client.playerId) return null;
  if (frame.matchId ? frame.matchId !== log.serverId : frame !== client.last['m.result']) return null;
  return log.debrief;
}

// A deliberate history request can cross versions. Never join an older season's
// records to the active room's name tables or its rules.
export function historyByVersion(client, requested, names = null) {
  const versions = [];
  const ids = requested ? [requested] : new Set([
    ...(client.historyPlayer === client.playerId ? client.versionHistory?.keys() ?? [] : []),
    ...(client.experience?.versions?.() ?? []),
  ]);
  for (const version of ids) {
    const entries = entriesFor(client, version);
    if (!entries.length) continue;
    const version_label = entries[0].version_label ?? versionInfo(client.welcome, version).label;
    const dataFor = row => names && names.id === version && row.content === names.cs ? names.data : {};
    const groups = new Map();
    for (const row of entries) {
      if (!row.reflection && !row.player_review) continue;
      const key = JSON.stringify([row.content, row.mode, row.difficulty]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    const lessons = [...groups.values()].flatMap(rows => {
      const { content, mode, difficulty } = rows[0];
      const advice = recall(rows, dataFor(rows[0]));
      const reviews = playerReviews(rows, dataFor(rows[0]));
      return advice.length || reviews.length ? [{ content, mode, difficulty, advice,
        ...(reviews.length ? { player_reviews: reviews } : {}) }] : [];
    });
    const matches = entries.slice(0, requested ? HISTORY_LIMIT : 3)
      .map(({ version, version_label, reflection, player_review, ...row }) => ({ ...row,
        ...(player_review && requested ? { player_review: displayReview(player_review, dataFor({ version, ...row })) } : {}),
        ...(reflection && requested ? { debrief: debrief({ ...row, version, reflection }, dataFor(row)) } : {}) }));
    versions.push({ version, version_label, retained: entries.length, matches, lessons });
  }
  return { versions, experience: client.experience?.status };
}

export function reviewTarget(client, requested) {
  const pending = currentReviewTask(client);
  if (pending && (!requested || requested === pending.entry.version)) {
    const { log, entry } = pending;
    return { log, match: log.lines[0], version: entry.version, version_label: entry.version_label,
      scope: pending.recovered ? 'recovered' : 'current', pending };
  }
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
  client.unfinished = new Map();
  client.historyPlayer = client.playerId;
  client.experience = openExperience(client, env);
  client.on('socket.close', () => {
    for (const item of client.unfinished.values()) item.retry?.();
  });
  // Keep one reference to the active rules. Never fetch anything on the
  // settlement path, which must finish before the wait_event response.
  let rules = null;
  function loadRules(pub) {
    const { id, cs } = selectedVersion(client);
    const room = client.last['room.state'];
    if (!client.gameData || !cs || !room || room.content?.vanilla === false || room.train || room.test
      || (pub.version ?? BASE_VERSION) !== id || (rules?.id === id && rules.cs === cs)) return;
    const pending = rules = { id, cs };
    client.gameData({ id, cs }).then(data => { pending.data = data; }).catch(() => {
      if (rules === pending) rules = null;
    });
  }
  /** Last actionable private frame, held separately from the actual combat lineup. */
  let prep = null;

  client.on('welcome', frame => {
    if (client.historyPlayer !== frame.playerId) {
      current = prep = settled = matchId = rules = null;
      client.reminderSource = null;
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
    try {
      current.unwritten.push(record);
      mkdirSync(dir, { recursive: true });
      while (current.unwritten.length) {
        appendFileSync(current.file, `${JSON.stringify(current.unwritten[0])}\n`);
        current.unwritten.shift();
        status.records += 1;
      }
      status.error = null;
    } catch (error) {
      // The optional JSONL export must never interrupt the in-memory log
      // or prevent the separate settlement record from being committed.
      status.error = error?.code ?? 'RECORD_FAILED';
    }
  }

  function open(frame) {
    const id = `${stamp(now())}-${randomBytes(3).toString('hex')}`;
    current = { id, file: dir ? join(dir, `${id}.jsonl`) : null, round: 0, seen: new Set(), unwritten: [] };
    client.matchLog = { id, serverId: frame.matchId, active: true, lines: [], settledLp: {}, assisted: {} };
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
    if (prep.own) writeRound({ ...roundLine(client, { ...prep.pub, phase: battlePhaseAfter(prep.pub) }, prep.own),
      ...prepEvidence(prep), autoplay: prep.autoplay, prep_only: true });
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
      if (prep?.pub.round !== pub.round) {
        if (prep && pub.round > prep.pub.round) closePrep();
        prep = { pub, autoplay: false, operations: [] };
        loadRules(pub);
      }
      prep.autoplay ||= !!pub.players?.find(p => p.playerId === client.playerId)?.autoplay;
      if (priv.alive && !priv.ready) {
        prep.own = priv;
        prep.rewardSeen ||= list(priv.shop?.rewardOffer?.slots).some(s => s && !s.sold && s.price === 0);
      }
      return;
    }
    // A round going backwards is a new match, after one whose settlement never reached this seat.
    if (current && pub.round < current.round) current = null;
    if (BATTLE_PHASES.has(pub.phase)) {
      if (!current) open(pub);
      const own = prep?.pub.round === pub.round && prep.own;
      const line = roundLine(client, pub);
      if (own) Object.assign(line, prepEvidence(prep));
      if (prep?.pub.round === pub.round && prep.autoplay) line.autoplay = true;
      writeRound(line);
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
      if (pub.uniteResult?.leakers?.includes(client.playerId)) client.matchLog.assisted[pub.round] = true;
    }
  });
  client.on('m.public', recordRound);
  client.on('m.private', recordRound);

  // Only game facts, from verified changes on this seat. Do not copy request
  // fields, descriptions or anyone else's protocol messages into the log.
  client.on('prep.verified', guarded(event => {
    const { pub, before, after } = event;
    if (!prep || pub.matchId !== prep.pub.matchId || pub.round !== prep.pub.round
      || before.playerId !== client.playerId || after.playerId !== client.playerId) return;
    const op = verifiedOperation(event);
    if (!op) return;
    if (prep.operations.length >= 128) { prep.truncated = true; return; }
    prep.operations.push(op);
  }));

  // A fast runner finishes before the m.public announcing the battle arrives, so a report can be a match's first
  // word. After a settlement the phase is RESULT: a straggler from the last battle opens nothing.
  client.on('battle.report', guarded((battle) => {
    const pub = client.last['m.public'];
    if (!current && pub && !IDLE_PHASES.has(pub.phase)) open(pub);
    if (!current) return;
    // The actual lineup may still arrive, after prep-end effects or a merge.
    // Keep the actionable frame until the public phase advances.
    append(battleLine(battle));
  }));

  client.on('m.result', guarded((result) => {
    const identity = result.matchId ?? result.seed;
    if (identity != null && identity === settled && (result.matchId || !current)) return;
    if (current && result.matchId && matchId && result.matchId !== matchId) return;
    if (current && result.version && result.version !== client.matchLog.lines[0]?.version) return;
    if (!current) {
      const pub = client.last['m.public'];
      const same = pub && pub.matchId === result.matchId && (pub.version ?? BASE_VERSION) === (result.version ?? BASE_VERSION);
      open(same ? pub : result);
    }
    const line = resultLine(client, result);
    try {
      if (prep && client.matchLog.lines.some(l => l.type === 'battle' && l.round === prep.pub.round)) closePrep();
      append(line);
    } finally {
      settled = identity ?? null;
      current = prep = null;
      const match = client.matchLog.lines[0];
      const data = rules?.id === match.version && rules.cs === match.content ? rules.data : undefined;
      rememberResult(client, line, now(), data);
    }
  }));

  const resetMatch = () => {
    if (client.matchLog) client.matchLog.active = false;
    client.reminderSource = null;
    current = prep = matchId = null;
  };
  client.on('match.changed', resetMatch);
  client.on('room.left', resetMatch);

  return status;
}

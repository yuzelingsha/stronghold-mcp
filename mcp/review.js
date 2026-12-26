/**
 * stronghold_review: the numbers of one match, for a player reviewing it.
 *
 * It reads the match log recorder.js keeps and joins it with the game's data files. The output holds game names and
 * numbers, and seats by number: another player's name and words stay out, because a review ends up in notes that last
 * across matches. `findings` state gaps as facts; what to change is the player's call.
 */

import { fundsAfterPrep } from './funds.js';
import { field } from './observation.js';

/**
 * The built-in AI, measured with the real engine: mean of the alive seats at the start of each fight, co-op ABYSS with 3
 * seats, 4 seeds, no rehearsal. Later rounds count survivors only. It is a reference for pace, a competent line of play
 * and no target: on ABYSS these seats lost every match.
 */
const AI_CURVE = Object.freeze({
  1: { level: 1, elites: 0, items: 0.1, top_layers: 1 },
  2: { level: 1, elites: 0.1, items: 0.6, top_layers: 2 },
  3: { level: 1, elites: 0.3, items: 0.7, top_layers: 4 },
  4: { level: 2, elites: 0.8, items: 0.9, top_layers: 6 },
  5: { level: 2.9, elites: 1.1, items: 1.1, top_layers: 8 },
  6: { level: 3, elites: 1.3, items: 1.8, top_layers: 11 },
  7: { level: 4, elites: 1.3, items: 2.1, top_layers: 15 },
  8: { level: 4, elites: 1.3, items: 3.2, top_layers: 23 },
  9: { level: 4, elites: 1.7, items: 4.3, top_layers: 32 },
  10: { level: 5, elites: 1.8, items: 4.6, top_layers: 36 },
  11: { level: 5, elites: 1.8, items: 5.8, top_layers: 54 },
  12: { level: 5.8, elites: 1.8, items: 6.8, top_layers: 69 },
  13: { level: 6, elites: 2.3, items: 9.7, top_layers: 85 },
});

/** What makes a round worth a finding: layers lying idle, funds lost at prep end, LP lost in one fight. */
const IDLE_LAYERS = 20;
export const WASTED_FUNDS = 3;
const HEAVY_LOSS = 5;
const FULL_BOARD_FROM = 4;
const TOP_UNITS = 3;
const TURNING_POINTS = 3;

const list = (value) => (Array.isArray(value) ? value : []);
const orNull = (value) => value ?? null;

/** `第 5～8 回合` for runs of consecutive rounds. */
function roundSpans(rounds) {
  const spans = [];
  for (const round of rounds) {
    const last = spans.at(-1);
    if (last && last.to === round - 1) last.to = round;
    else spans.push({ from: round, to: round });
  }
  return spans.map(({ from, to }) => (from === to ? `第 ${from} 回合` : `第 ${from}～${to} 回合`)).join('、');
}

export function wearableItems(pieces, data) {
  return pieces.filter(piece => {
    const item = piece.kind === 'item' ? data.items?.[piece.id] : null;
    return item?.itemType === 'EQUIP' && !item.kind?.startsWith('consume_on_equip');
  });
}

function unitName(unit, line, data) {
  if (unit.name) return unit.name;
  if (unit.substitute || !Number.isInteger(unit.uid)) return null;
  const piece = line.board.find(p => p.uid === unit.uid);
  return piece ? data.chess?.[piece.id]?.name ?? data.tokens?.[piece.id]?.name ?? piece.id : null;
}

function detailedReport(battle, line, data) {
  const { kind, reason, time, killed, total, report } = battle;
  const view = { kind, reason, time, killed, total, available: !!report };
  if (!report) return view;
  const named = u => ({ ...u, name: unitName(u, line, data) });
  return { ...view, incomplete: !!report.incomplete, perfect: report.perfect,
    leaks: report.leaks, field_lp_cost: report.field_lp_cost,
    leaked: Object.entries(report.leaked_by_enemy ?? {}).map(([id, count]) => ({ name: data.enemies?.[id]?.name ?? id, count })),
    layer_gains: Object.entries(report.layer_gains ?? {}).map(([id, layers]) => ({ name: data.bonds?.[id]?.name ?? id, layers })),
    units: list(report.units).map(named),
    ...(kind === 'normal' ? { damage_types: report.damage_types, casualties: list(report.casualties).map(named) } : {}),
  };
}

function roundView(line, battle, data, match) {
  const rule = line.funds_rule && line.funds_rule !== 'unknown' ? line.funds_rule
    : fundsAfterPrep(data, line.band, line.command_effect, match.vanilla);
  const chessName = (id) => data.chess?.[id]?.name ?? id;
  const itemName = (id) => data.items?.[id]?.name ?? id;
  const bondName = (id) => data.bonds?.[id]?.name ?? id;
  const board = list(line.board).filter((piece) => piece.kind === 'chess');
  const bonds = list(line.bonds);
  const report = battle?.report ?? {};
  const leaked = {};
  for (const [enemy, count] of Object.entries(report.leaked_by_enemy ?? {})) {
    const name = data.enemies?.[enemy]?.name ?? enemy;
    leaked[name] = (leaked[name] ?? 0) + count;
  }
  return {
    round: line.round,
    phase: line.phase,
    autoplay: !!line.autoplay,
    prep_only: !!line.prep_only,
    lp: orNull(line.lp),
    lp_lost: null,
    level: orNull(line.level),
    funds_left: rule === 'carry' ? 0 : rule === 'reset' ? orNull(line.funds_left) : null,
    funds_at_end: orNull(line.funds_left),
    funds_after_prep: rule,
    deployed: orNull(line.deploy_count),
    deploy_cap: orNull(line.deploy_cap),
    elites: board.filter((piece) => piece.golden || data.chess?.[piece.id]?.isGolden).length,
    items_on_board: board.reduce((sum, piece) => sum + list(piece.items).length, 0),
    items_in_hand: line.held_items ?? (line.prep && data.items ? wearableItems([...line.prep.hand, ...line.prep.temp], data).length : null),
    lineup: board.map((piece) => chessName(piece.id)),
    formation: list(line.board).filter(p => ['chess', 'token'].includes(p.kind)).map(p => ({
      ...(p.kind === 'token' ? { token: true, name: data.tokens?.[p.id]?.name ?? p.id } : { name: chessName(p.id) }),
      uid: orNull(p.uid), row: orNull(p.row), col: orNull(p.col), dir: orNull(p.dir),
      ...(p.golden || data.chess?.[p.id]?.isGolden ? { elite: true } : {}),
      ...(p.items?.length ? { items: p.items.map(itemName) } : {}) })),
    ...(line.prep ? {
      enemies: line.prep.enemies.map(id => data.enemies?.[id]?.name ?? id),
      operations: list(line.prep.operations).map(({ id, target, ...op }) => ({
        ...op, ...(id ? { name: data.chess?.[id]?.name ?? data.tokens?.[id]?.name ?? itemName(id) } : {}),
        ...(target ? { target: chessName(target) } : {}),
      })),
      ...(line.prep.operations_truncated ? { operations_truncated: true } : {}),
    } : {}),
    active_bonds: bonds.filter((b) => b.active).sort((a, b) => (b.layers ?? 0) - (a.layers ?? 0))
      .map((b) => ({ bond: bondName(b.id), count: b.count, tier: b.tier, layers: b.layers })),
    idle_bonds: bonds.filter((b) => !b.active && !b.off && b.layers > 0)
      .map((b) => ({ bond: bondName(b.id), count: b.count, needs: b.threshold ?? orNull(list(data.bonds?.[b.id]?.thresholds)[0]), layers: b.layers })),
    killed: orNull(battle?.killed),
    total: orNull(battle?.total),
    leaks: orNull(report.leaks),
    leaked,
    top_damage: list(report.units).slice(0, TOP_UNITS).map(unit => ({ name: unitName(unit, line, data), dmg: orNull(unit.dmg) })),
    casualties: report.casualties?.length ?? null,
    ...(report.field_lp_cost != null ? { field_lp_cost: report.field_lp_cost } : {}),
  };
}

// Prefer the post-联防 balance. Gaps in the record are not one round's loss.
export function roundLoss(log, round, next, me) {
  if (!Number.isInteger(round.round) || round.lp == null) return null;
  const after = log.settledLp?.[round.round] ?? (next ? (next.round === round.round + 1 ? next.lp : null)
    : (round.round === (me?.eliminated_round ?? me?.rounds_passed) ? me?.lp : null));
  return after == null ? null : Math.max(0, round.lp - Math.max(0, after));
}

/** Pair each lineup with its own report once for the automatic and on-demand reviews. */
export function reviewedRounds(log, data, me) {
  const battles = new Map();
  for (const line of log.lines) {
    if (line.type === 'battle' && line.kind !== 'unite' && !battles.has(line.round)) battles.set(line.round, line);
  }
  const lines = log.lines.filter(line => line.type === 'round');
  return lines.map((line, i) => {
    const battle = battles.get(line.round);
    const view = roundView(line, battle, data, log.lines[0]);
    view.lp_lost = roundLoss(log, line, lines[i + 1], me);
    if (log.assisted?.[line.round]) view.unite = true;
    // The server's personal leak counter includes the normal wave before
    // teammates intervene. Reject incomplete or contradicted local reports.
    const next = lines[i + 1];
    const before = line.prep?.leaks_before;
    const after = next?.round === line.round + 1 && next.prep ? next.prep.leaks_before :
      (line.round === (me?.eliminated_round ?? me?.rounds_passed) ? me?.stats.leaks : null);
    const personal = line.phase === 'COMBAT' && battle?.kind === 'normal' && battle.report && !battle.report.incomplete
      && ['cleared', 'timeout'].includes(battle.reason) && before != null && after != null && after - before === view.leaks;
    view.personal_report = !!personal;
    return { line, battle, view, personal: !!personal };
  });
}

function seatView(player, data) {
  const stats = player.stats ?? {};
  return {
    seat: orNull(player.seat),
    me: !!player.me,
    bot: orNull(player.bot),
    victory: orNull(player.victory),
    rounds_passed: orNull(player.rounds_passed),
    band: data.bands?.[player.band]?.name ?? orNull(player.band),
    lp: orNull(player.lp),
    alive: orNull(player.alive),
    eliminated_round: orNull(player.eliminated_round),
    boss_damage: stats.bossDamage ?? 0,
    damage: stats.dmgDealt ?? 0,
    top_bonds: list(player.bonds).slice().sort((a, b) => (b.layers ?? 0) - (a.layers ?? 0)).slice(0, 3)
      .map((b) => ({ bond: data.bonds?.[b.id]?.name ?? b.id, layers: b.layers })),
    lineup: list(player.lineup).map((unit) => data.chess?.[unit.id]?.name ?? unit.id),
  };
}

function findingsOf(rounds, comparable) {
  const findings = [];
  const span = (test, text) => {
    const hits = rounds.filter(test).map((r) => r.round);
    if (hits.length) findings.push(`${roundSpans(hits)}${text}`);
  };
  const ref = (r) => comparable && AI_CURVE[r.round];
  span((r) => r.level != null && ref(r) && r.level + 0.25 < ref(r).level, '调度中心等级低于参考曲线');
  span((r) => r.round >= FULL_BOARD_FROM && r.deployed != null && r.deploy_cap != null && r.deployed < r.deploy_cap, '场上没有站满');
  span((r) => ref(r) && r.elites + 1 < ref(r).elites, '精锐数比参考曲线少 1 个以上');
  span((r) => r.idle_bonds.some((b) => b.layers >= IDLE_LAYERS), `有未激活的盟约堆着 ${IDLE_LAYERS} 层以上`);
  span((r) => (r.funds_left ?? 0) >= WASTED_FUNDS, `休整期结束时剩下 ${WASTED_FUNDS} 资金以上`);
  span((r) => r.items_in_hand >= 1, '休整结束前还有装备留在手中');
  const wasted = rounds.reduce((sum, r) => sum + (r.funds_left ?? 0), 0);
  if (wasted > 0) findings.push(`全局在休整期结束时丢掉 ${wasted} 资金`);
  for (const r of rounds) {
    if (r.phase !== 'COMBAT' || (r.lp_lost ?? 0) < HEAVY_LOSS) continue;
    const who = Object.entries(r.leaked).map(([name, n]) => `${name}×${n}`).join('、');
    findings.push(`第 ${r.round} 回合掉了 ${r.lp_lost} 点生命值${who ? `，漏掉 ${who}` : ''}`);
  }
  return findings;
}

/**
 * @param {{ id: string, lines: object[] }|null|undefined} log  `client.matchLog`
 * @param {Record<string, object>} [data]  gamedata.js `loadGameData()`; missing files leave ids in place of names
 */
export function reviewMatch(log, data = {}, { reports = false } = {}) {
  const lines = list(log?.lines);
  if (!lines.length) return { available: false, reason: '本会话还没有对局记录：第一场作战开始后才有数据' };
  const match = lines.find((line) => line.type === 'match') ?? {};
  const result = lines.find((line) => line.type === 'result') ?? null;
  const me = list(result?.players).find((player) => player.me) ?? null;

  const rounds = reviewedRounds(log, data, me).map(({ view, line }) => {
    if (reports) {
      view.reports = lines.filter(b => b.type === 'battle' && b.round === line.round).map(b => detailedReport(b, line, data));
      if (line.prep) view.bench = [...line.prep.hand, ...line.prep.temp].map(p =>
        data.chess?.[p.id]?.name ?? data.items?.[p.id]?.name ?? data.tokens?.[p.id]?.name ?? p.id);
    }
    return view;
  });
  const comparable = !!data.config && !data.config.version && match.vanilla !== false && match.difficulty === 'ABYSS';

  const seats = list(result?.players).map((player) => seatView(player, data)).sort((a, b) => Number(b.me) - Number(a.me));
  const teamBoss = result?.team_boss_damage ?? seats.reduce((sum, seat) => sum + seat.boss_damage, 0);
  const myBoss = seats.find((seat) => seat.me)?.boss_damage ?? null;
  const worst = rounds.filter((r) => r.phase === 'COMBAT' && r.lp_lost > 0)
    .sort((a, b) => b.lp_lost - a.lp_lost).slice(0, TURNING_POINTS);

  return {
    available: true,
    match: {
      id: log.id,
      version: match.version,
      version_label: match.version_label,
      content: match.content,
      band_decision: orNull(match.band_decision),
      mode: orNull(match.mode),
      difficulty: orNull(match.difficulty),
      stage: orNull(match.stage),
      boss: data.bosses?.[match.boss]?.name ?? orNull(match.boss),
      factions: list(match.factions),
      disabled_bonds: list(match.disabled_bonds).filter((id) => !list(match.drawn_disabled_bonds).includes(id)).map((id) => data.bonds?.[id]?.name ?? id),
      partial_pool_bonds: list(match.drawn_disabled_bonds).map((id) => data.bonds?.[id]?.name ?? id),
    },
    outcome: {
      finished: !!result,
      victory: orNull(result?.victory),
      rounds_passed: orNull(result?.rounds_passed),
      personal_victory: orNull(me?.victory),
      personal_rounds_passed: orNull(me?.rounds_passed),
      reason: orNull(result?.reason),
      lp: orNull(me?.lp),
      boss_damage: myBoss,
      boss_damage_share: teamBoss > 0 && myBoss != null ? Number((myBoss / teamBoss).toFixed(3)) : null,
    },
    findings: findingsOf(rounds, comparable),
    operations_note: '只列已确认的休整操作，含买卖、升本、刷新、锁店、移动、装备、领奖和选择。未确认的动作不列。用 rounds 选择回合可读 reports 和整备区。最终攻势的 field_lp_cost 是该战场消耗的团队生命，leaks 是个人计数漏怪。',
    ground_lanes: log.lanes?.length ? log.lanes : field(data, match.stage).lanes.map(l => l.tiles),
    coordinates: '路线按入口至出口排列，每格为 [row,col]。向上行号增加，向右列号增加。用 uid 对应站位、操作和个人战报。',
    turning_points: worst.map(({ round, lp_lost, leaked, lineup, top_damage }) => ({ round, lp_lost, leaked, lineup, top_damage })),
    rounds,
    seats,
    benchmark: comparable ? {
      source: '内置 AI 实测的平均值：同盟 ABYSS，3 座，4 个种子，后期回合只含存活者',
      rounds: Object.fromEntries(rounds.filter((r) => AI_CURVE[r.round]).map((r) => [r.round, AI_CURVE[r.round]])),
    } : null,
  };
}

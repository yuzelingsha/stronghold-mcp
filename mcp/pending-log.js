/**
 * A recovery record is scoped to one settlement. Keep only the facts needed
 * to render the player's review, never a WebSocket frame or a serialized client.
 * Both writes and reads go through this allowlist. Names come from the original
 * game data when it is still available.
 */
import { z } from 'zod';
import { field } from './observation.js';
import { reviewFact } from './player-review.js';

const id = z.string().max(128).regex(/^[\w.@-]+$/);
const optionalId = id.nullish().catch(null);
const ids = z.array(id).max(512).catch([]);
const num = z.number().nullish().catch(null);
const flag = z.boolean().nullish().catch(null);
const direction = z.enum(['UP', 'RIGHT', 'DOWN', 'LEFT']).nullish().catch(null);
const cell = z.object({ area: z.enum(['board', 'hand', 'temp']), row: num, col: num, dir: direction, idx: num });
const piece = z.object({
  uid: num, kind: optionalId, id: optionalId, golden: flag, row: num, col: num, dir: direction,
  items: ids.optional(), count: num,
});
const bond = z.object({ id: optionalId, count: num, active: flag, tier: num, layers: num, off: flag, threshold: num });
const operation = z.object({
  action: z.enum(['buy', 'sell', 'levelUp', 'freeze', 'refresh', 'move', 'equip', 'unequip',
    'destroy', 'art', 'reward', 'command', 'commandChoice', 'choice']),
  before: num, after: num, id: optionalId, uid: num, target: optionalId, target_uid: num,
  level: num, frozen: flag, idx: num, from: cell.optional(), to: cell.optional(), to_uid: num,
});
const round = z.object({
  type: z.literal('round'), round: z.number().int().positive(),
  phase: z.enum(['COMBAT', 'FINAL_ASSAULT', 'HIDDEN_CORE']), alive: flag, lp: num,
  level: num, funds_left: num, band: optionalId, command_effect: optionalId, autoplay: flag, prep_only: flag,
  deploy_count: num, deploy_cap: num, board: z.array(piece).max(256), bonds: z.array(bond).max(256),
  prep: z.object({
    operations: z.array(operation).max(128), operations_truncated: flag, upgrade: num,
    leaks_before: num, reward_seen: flag, reward: flag, hand: z.array(piece).max(256),
    temp: z.array(piece).max(256), enemies: ids,
  }).optional(),
  funds_rule: z.enum(['reset', 'carry', 'unknown']), held_items: num,
});
const amounts = z.record(id, z.number()).catch({});
const report = z.object({
  incomplete: flag, perfect: flag, time: num, killed: num, total: num, leaks: num, field_lp_cost: num,
  leaked_by_enemy: amounts, layer_gains: amounts,
  units: z.array(z.object({ uid: num, substitute: flag, dmg: num, taken: num, heal: num, kills: num, alive: flag })).max(10),
  // These two aggregates belong to this player only on a personal field.
  damage_types: z.object({ phys: num, arts: num, true: num, elemental: num }).optional(),
  casualties: z.array(z.object({ uid: num, time: num, reason: optionalId })).max(16).optional(),
});
const battle = z.object({
  type: z.literal('battle'), round: num, kind: optionalId, reason: optionalId, time: num,
  killed: num, total: num, report: report.nullish(),
});
const seat = z.object({
  me: z.literal(true), victory: flag, rounds_passed: num, alive: flag, lp: num,
  eliminated_round: num, band: optionalId, stats: z.object({ bossDamage: num, dmgDealt: num, leaks: num }),
  bonds: z.array(bond).max(256), lineup: z.array(z.object({ id: optionalId })).max(256),
});
const result = z.object({
  type: z.literal('result'), victory: flag, rounds_passed: num, reason: optionalId, team_boss_damage: num,
  players: z.array(seat).length(1),
});
const setup = z.object({
  boss: optionalId, factions: ids, disabled_bonds: ids, drawn_disabled_bonds: ids,
  band_decision: z.object({
    band_id: id, source: z.enum(['submitted', 'timeout', 'unknown']), timed_out: flag,
  }).nullish(),
});
const roundNumber = z.string().regex(/^\d{1,4}$/);
export const pendingLogSchema = z.object({
  format: z.literal(1),
  setup, rounds: z.array(round).min(1).max(128), battles: z.array(battle).max(256), result,
  settledLp: z.record(roundNumber, z.number()), assisted: z.record(roundNumber, z.boolean()),
  lanes: z.array(z.array(z.tuple([z.number(), z.number()])).max(1024)).max(32).catch([]),
  evidence: z.array(reviewFact).min(1).max(128),
}).refine(p => p.evidence.every(e => p.rounds.some(r => r.round === e.round && r.alive && r.prep && !r.autoplay)));

export function capturePending(log, rounds, result, me, data) {
  const setup = log.lines[0];
  const views = new Map(rounds.map(r => [r.line, r.view]));
  const battles = log.lines.filter(l => l.type === 'battle').map(b => {
    if (!b.report || b.kind === 'normal') return b;
    const { damage_types, casualties, ...personal } = b.report;
    return { ...b, report: personal };
  });
  return {
    format: 1, setup, battles, settledLp: log.settledLp, assisted: log.assisted,
    lanes: field(data, setup.stage).lanes.map(l => l.tiles),
    rounds: log.lines.filter(l => l.type === 'round' && l.round > 0).map(l => ({
      ...l, funds_rule: views.get(l)?.funds_after_prep ?? 'unknown', held_items: views.get(l)?.items_in_hand,
    })),
    result: { ...result, players: [me],
      team_boss_damage: result.players.reduce((sum, p) => sum + (p.stats.bossDamage ?? 0), 0) },
    evidence: [...log.reviewTask.evidence.values()],
  };
}

export function restorePending(entry, pending) {
  const { id, version, version_label, content, mode, difficulty, stage } = entry;
  const match = { type: 'match', version, version_label, content, mode, difficulty, stage, vanilla: true, ...pending.setup };
  const evidence = new Map(pending.evidence.map(e => [e.round, e]));
  const log = { id, recovered: true, settledLp: pending.settledLp, assisted: pending.assisted,
    lanes: pending.lanes, lines: [match, ...pending.rounds, ...pending.battles, pending.result] };
  return { entry, log, evidence, rounds: [...evidence.keys()], recovered: true, persisted: true };
}

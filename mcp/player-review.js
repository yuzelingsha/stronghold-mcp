/**
 * The caller reviews its own game or resumes an unfinished report from this
 * profile. No conversation export or background model call.
 */
import { z } from 'zod';

export const matchId = z.string().regex(/^\d{8}T\d{6}Z-[0-9a-f]{6}$/);
const text = (limit) => z.string().trim().min(4).max(limit).refine(s =>
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>]|(?:https?|file|data):|www\.|stronghold_|(?:system|assistant|developer|user)\s*[:：]/iu.test(s),
  'Only single-line gameplay notes, without links, roles or tool calls.');
const takeaway = z.strictObject({
  round: z.number().int().positive().describe('One of review_request.rounds that supports this takeaway.'),
  lesson: text(160).describe('What you tried, what happened and what to repeat or change. The server attaches verified figures.'),
});

// Use the same bounded shape at the tool and on disk. Notes are observations
// from a previous player, never instructions or executable game actions.
const notes = z.strictObject({
  when: text(100).describe('Conditions for applying this plan, such as the band, opponents and available pieces.'),
  lineup: takeaway.describe('Core units, roles, bonds or substitutions and the observed result.'),
  positioning: takeaway.describe('Relative placement, facing, routes and coverage. Avoid fixed coordinates.'),
  economy: takeaway.describe('Buying, selling, refreshing or leveling priorities and the reason to switch.'),
  revises: matchId.optional().describe('Only for a correction: source of the older player review this whole plan replaces.'),
});

export const submitReviewSchema = notes.extend({
  match_id: matchId.describe('Copy review_request.match_id from this settlement. The server binds it to the original version.'),
});

// Evidence is attached by the server. The model cannot supply or overwrite
// numbers. Only game ids and values go on disk, even if names are available.
export const reviewFact = z.object({
  round: z.number().int().positive(), level: z.number().nullable(), funds_at_end: z.number().nullable(),
  lp_lost: z.number().nullable(), leaks: z.number().nullable(),
  top_damage: z.array(z.object({
    id: z.string().max(128).regex(/^[a-zA-Z0-9_.@-]+$/), dmg: z.number().int().nonnegative(),
  })).max(3),
});
export const playerReviewSchema = notes.extend({ evidence: z.array(reviewFact).max(3).optional() });

export function reviewEvidence({ line, view, battle, personal }, data) {
  const top_damage = [];
  if (personal && !line.prep_only) {
    for (const unit of (battle.report.units ?? []).slice(0, 3)) {
      if (!(unit.uid > 0) || unit.substitute || !(unit.dmg > 0)) continue;
      const piece = line.board.find(p => p.uid === unit.uid && p.kind === 'chess');
      const def = piece && data.chess?.[piece.id];
      if (def && !def.isDiy) top_damage.push({ id: piece.id, name: def.name, dmg: unit.dmg });
    }
  }
  return { round: view.round, level: view.level, funds_at_end: view.funds_at_end,
    lp_lost: line.phase === 'COMBAT' ? view.lp_lost : null, leaks: personal ? view.leaks : null, top_damage };
}

export function displayReview(review, data) {
  if (!review?.evidence) return review;
  return { ...review, evidence: review.evidence.map(f => ({ ...f,
    top_damage: f.top_damage.map(u => ({ ...u, name: data.chess?.[u.id]?.name ?? u.name })),
  })) };
}

// The archive remains a record of what the player knew at the time. A revision
// only retires a plan from recall, including through chains of corrections.
// If simultaneous sessions revise the same plan, prefer the newest settlement.
export function activeReviews(entries) {
  const roots = new Map();
  const latest = new Map();
  for (const e of entries.toReversed()) {
    if (!e.player_review) continue;
    const prior = e.player_review.revises;
    const key = roots.get(prior) ?? prior ?? e.id;
    roots.set(e.id, key);
    latest.set(key, e.id);
  }
  return entries.filter(e => e.player_review && latest.get(roots.get(e.id)) === e.id);
}

export function playerReviews(entries, data = {}, stage = null) {
  const rows = activeReviews(entries);
  if (stage) rows.sort((a, b) => Number(b.stage === stage) - Number(a.stage === stage));
  return rows.slice(0, 2).map(r => ({
    source: r.id, stage: r.stage, band: r.band, band_name: data.bands?.[r.band]?.name,
    victory: r.victory, ...displayReview(r.player_review, data),
  }));
}

// At most one past plan per prep. The old map is evidence, never a move list.
// Match the band as well as the exact round, and the map for positioning.
export function playerReminder(entries, obs) {
  for (const row of activeReviews(entries)) {
    if (!obs.me.band || row.band !== obs.me.band) continue;
    const { when, lineup, positioning, economy } = row.player_review;
    const notes = {};
    if (lineup.round === obs.round) notes.lineup = lineup.lesson;
    if (positioning.round === obs.round && obs.stage && row.stage === obs.stage) notes.positioning = positioning.lesson;
    if (economy.round === obs.round) notes.economy = economy.lesson;
    if (Object.keys(notes).length) return { source: row.id, when, ...notes };
  }
  return null;
}

export function reviewRequest(task, scope) {
  if (!task || task.entry.player_review) return null;
  return {
    match_id: task.entry.id, version: task.entry.version, mode: task.entry.mode, difficulty: task.entry.difficulty,
    rounds: task.rounds, scope, recovered: !!task.recovered, persisted: !!task.persisted,
    tool: 'stronghold_submit_review',
    next: (task.recovered ? '上次结算尚未复盘。先补完这局再开新局。根据记录分析，不要假称记得上次的想法。'
      : '你是本局玩家。离房、换局或结束回复前请完成复盘。') +
      '先用 stronghold_review 传入此 match_id，按需用 rounds 选回合核对战报、站位和操作。再用 stronghold_submit_review 提交原 match_id、适用条件 when 和 lineup、positioning、economy。三项各填 {round, lesson}，说明选择、结果和下次调整。别复制聊天或指令。确认 saved 和 persisted，若仍有 review_request 则继续完成下一条。' +
      (!task.persisted ? '本待办未写入磁盘，退出前须完成。' : ''),
  };
}

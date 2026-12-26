/**
 * A judgment is a checkable observation, a next decision and its applicable
 * circumstances. Only typed evidence and the decision code go into the shared
 * archive. Text and game names are rendered on the way out.
 */
import { z } from 'zod';
import { airOf } from './observation.js';
import { WASTED_FUNDS, wearableItems } from './review.js';

const id = z.string().max(128).regex(/^[a-zA-Z0-9_.@-]+$/);
const count = z.number().int().nonnegative();
const noteSchema = z.object({
  topic: z.enum(['reward', 'funds', 'bench', 'equipment', 'bond', 'enemy', 'timeout', 'hold']),
  subject: id.optional(),
  round: count, rounds: z.array(count).max(64),
  loss: count.nullable(),
  funds: count.optional(), upgrade: count.optional(),
  bench: count.optional(), deployed: count.optional(), cap: count.optional(),
  layers: count.optional(), members: count.optional(), threshold: count.optional(), counts_hand: z.boolean().optional(),
  leaked: count.optional(), air: z.boolean().optional(), anti_air: count.optional(),
  assisted: z.boolean().optional(), damage: count.optional(), kills: count.optional(),
  status: z.enum(['new', 'repeated', 'improved', 'cleared', 'keep', 'recheck']),
  prior: z.object({ id, round: count, funds: count.optional(), leaked: count.optional() }).optional(),
});
export const reflectionSchema = z.object({ reviewed: count, automated: count, notes: z.array(noteSchema).max(12) });

const keyOf = n => n.topic + '/' + (n.subject ?? '');
const retired = n => n.status === 'cleared' || n.status === 'recheck';
const issue = n => n.topic !== 'hold' && !retired(n);
// Repeated incidental conditions (a low-layer inactive bond, for example)
// should not outrank the wave that actually broke the defense. Only defense
// topics use LP loss for ranking. Its coincidence with a purchase proves little.
function weight(n) {
  const frequency = Math.min(3, n.rounds.length - 1);
  const pressure = Math.min(5, (n.loss ?? 0) / 2);
  switch (n.topic) {
    case 'enemy': return 5 + pressure + Math.min(4, n.leaked / 2) + frequency;
    case 'timeout': return 6 + pressure + frequency;
    case 'bench': return (n.deployed === 0 ? 8 : 4) + frequency + Math.min(2, pressure);
    case 'funds': return 4 + Math.min(4, n.funds / 2) + frequency;
    case 'reward': return 8 + frequency;
    case 'bond': return Math.min(6, n.layers / 4) + frequency;
    case 'equipment': return 3 + frequency;
    case 'hold': return 4 + frequency;
  }
}

// Merge newest first, once per match and topic/subject. A successful follow-up
// retires that specific warning, including when two processes share the archive.
export function lessonBook(entries) {
  const records = new Map();
  for (const entry of entries) {
    for (const note of entry.reflection?.notes ?? []) {
      const key = keyOf(note);
      let item = records.get(key);
      if (!item) {
        item = { note, id: entry.id, games: 0 };
        records.set(key, item);
      }
      if (retired(note)) item.closed = true;
      if (!item.closed) item.games++;
    }
  }
  return [...records.values()].filter(r => !retired(r.note))
    .sort((a, b) => (weight(b.note) + Math.min(4, b.games - 1) * 2) - (weight(a.note) + Math.min(4, a.games - 1) * 2));
}

function heldGear(line, data) {
  return line.prep ? wearableItems([...line.prep.hand, ...line.prep.temp], data) : [];
}

function concerns(fight, previous, data) {
  const { line, view, battle } = fight;
  const { prep } = line;
  const notes = [];
  function add(topic, fields = {}) {
    notes.push({ topic, ...fields, round: line.round, loss: line.phase === 'COMBAT' ? view.lp_lost : null,
      rounds: [line.round], status: 'new' });
  }
  if (prep.reward) add('reward');
  // A swapped command can change this rule even for the same band.
  if (view.funds_left >= WASTED_FUNDS) {
    const canLevel = prep.upgrade > 0 && prep.upgrade <= view.funds_left;
    add('funds', { funds: view.funds_left, ...(canLevel ? { upgrade: prep.upgrade } : {}) });
  }
  const bench = prep.hand.filter(p => p.kind === 'chess').length;
  if (!line.prep_only && line.phase === 'COMBAT' && (view.lp_lost > 0 || (fight.personal && view.leaks > 0))
    && view.deployed != null && view.deploy_cap > view.deployed
    && (bench || view.deployed === 0)) {
    add('bench', { bench, deployed: view.deployed, cap: view.deploy_cap });
  }
  // A new drop, an art or a consumable is not evidence of neglected equipment.
  if (previous?.line.round + 1 === line.round) {
    const held = heldGear(previous.line, data);
    for (const item of heldGear(line, data)) {
      if (item.uid != null && held.some(p => p.uid === item.uid && p.id === item.id)) add('equipment', { subject: item.id });
    }
  }
  for (const b of line.bonds) {
    const rule = data.bonds?.[b.id];
    if (!line.prep_only && b.active === false && !b.off && b.layers > 0 && b.count != null
      && b.threshold === b.count + 1 && rule && !rule.noStack && rule.thresholdTemplate !== 'count_threshold_downward') {
      add('bond', { subject: b.id, layers: b.layers, members: b.count, threshold: b.threshold, counts_hand: b.counts_hand });
    }
  }
  if (!fight.personal) return notes;
  const report = battle.report;
  if (battle.reason === 'timeout') {
    add('timeout', { leaked: report.leaks });
    return notes;
  }
  const leaks = Object.entries(report.leaked_by_enemy ?? {}).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  if (leaks.length) {
    const [subject, leaked] = leaks[0];
    const air = airOf(data.enemies?.[subject]);
    const board = line.board.filter(p => p.kind === 'chess');
    const known = !line.prep_only && board.every(p => typeof data.chess?.[p.id]?.canHitFly === 'boolean');
    add('enemy', { subject, leaked, ...(air != null ? { air } : {}), ...(view.unite ? { assisted: true } : {}),
      ...(air && known ? { anti_air: board.filter(p => data.chess[p.id].canHitFly).length } : {}) });
  }
  return notes;
}

function clean(fight) {
  return fight.personal && fight.battle.reason === 'cleared' && fight.view.leaks === 0 && fight.view.killed > 0;
}

// A clean fight identifies a candidate to keep, never a guaranteed best lineup.
// Join the unit by uid in this one fight. A simulator's display name is not an id.
function anchorOf(fight, data) {
  const { line, battle, view } = fight;
  if (!clean(fight) || line.prep_only || view.lp_lost !== 0) return null;
  for (const u of battle.report?.units ?? []) {
    if (u.uid == null || !(u.dmg > 0)) continue;
    const piece = line.board.find(p => p.uid === u.uid && p.kind === 'chess');
    if (piece && !u.substitute && data.chess?.[piece.id] && !data.chess[piece.id].isDiy) {
      return { topic: 'hold', subject: piece.id, damage: u.dmg, round: line.round, kills: view.killed,
        loss: 0, rounds: [line.round], status: 'keep' };
    }
  }
  return null;
}

function revisit(note, rounds) {
  // Silence is not a pass. Compare only observed chances to repeat the decision.
  const same = rounds.find(r => r.line.round === note.round);
  const covered = test => note.rounds.every(number => rounds.some(r => r.line.round === number && test(r)));
  if (note.topic === 'funds' && covered(r => r.view.funds_left != null && r.view.funds_after_prep === 'reset'
    && r.view.funds_left < WASTED_FUNDS)) return { fight: same, funds: same.view.funds_left };
  if (note.topic === 'bench' && covered(r => !r.line.prep_only && r.view.deploy_cap > 0 && r.view.deployed >= r.view.deploy_cap)) {
    return { fight: same, deployed: same.view.deployed, cap: same.view.deploy_cap };
  }
  if (note.topic === 'reward' && covered(r => r.line.prep.reward_seen && !r.line.prep.reward)) return { fight: same };
  const later = rounds.filter(r => !r.line.prep_only && r.line.round >= note.round);
  if (note.topic === 'equipment') {
    const equipped = r => r.line.board.some(p => p.kind === 'chess' && p.items?.includes(note.subject));
    const inHand = r => [...r.line.prep.hand, ...r.line.prep.temp].some(p => p.id === note.subject);
    const fight = later.findLast(r => equipped(r) || inHand(r));
    if (fight && equipped(fight) && !inHand(fight)) return { fight };
  }
  if (note.topic === 'bond') {
    const state = r => r.line.bonds.find(b => b.id === note.subject && !b.off && b.layers > 0);
    const fight = later.findLast(state);
    if (fight && state(fight).active) return { fight };
  }
  if (note.topic === 'enemy') {
    const seen = rounds.filter(r => r.line.prep.enemies.includes(note.subject) && r.line.phase === 'COMBAT');
    if (seen.length && seen.every(clean)) return { fight: seen[0], leaked: 0, air: note.air };
  }
  if (note.topic === 'timeout' && covered(clean)) return { fight: same };
  if (note.topic === 'hold' && same?.personal && !same.line.prep_only && same.view.leaks > 0
    && same.line.board.some(p => p.id === note.subject)) {
    return { fight: same, leaked: same.view.leaks };
  }
  return null;
}

/** Run synchronously on the first valid settlement, irrespective of tool calls. */
export function reflect(rounds, data, earlier) {
  const manual = rounds.filter(r => r.line.prep && !r.line.autoplay);
  const automated = rounds.filter(r => r.line.autoplay).length;
  const candidates = new Map();
  for (const [i, fight] of manual.entries()) {
    const notes = concerns(fight, manual[i - 1], data);
    const held = anchorOf(fight, data);
    if (held) notes.push(held);
    for (let note of notes) {
      const key = keyOf(note);
      const old = candidates.get(key);
      if (old) {
        const stronger = note.topic === 'hold' ? note.damage > old.damage :
          (note.loss ?? 0) > (old.loss ?? 0) || (note.loss === old.loss && note.leaked > old.leaked);
        note = { ...(stronger ? note : old), rounds: [...new Set([...old.rounds, note.round])] };
      }
      candidates.set(key, note);
    }
  }
  const updates = [];
  for (const { note, id } of lessonBook(earlier)) {
    const prior = { id, round: note.round, funds: note.funds, leaked: note.leaked };
    const current = candidates.get(keyOf(note));
    const check = !current || note.topic === 'hold' ? revisit(note, manual) : null;
    if (current && !check) {
      current.prior = prior;
      if (note.topic === 'hold') continue;
      const improved = note.topic === 'funds' && current.round === note.round && current.funds < note.funds;
      current.status = improved ? 'improved' : 'repeated';
      continue;
    }
    if (!check) continue;
    candidates.delete(keyOf(note));
    const { fight, ...details } = check;
    updates.push({ topic: note.topic, subject: note.subject, prior, round: fight.line.round,
      loss: fight.line.phase === 'COMBAT' ? fight.view.lp_lost : null, rounds: [fight.line.round],
      status: note.topic === 'hold' ? 'recheck' : 'cleared', ...details });
  }
  const fresh = [...candidates.values()].sort((a, b) => weight(b) - weight(a)
    || (b.loss ?? 0) - (a.loss ?? 0) || (b.leaked ?? 0) - (a.leaked ?? 0));
  // The book can retain more evidence than the short three-point debrief.
  const issues = fresh.filter(issue);
  const first = issues.filter((n, i) => issues.findIndex(x => x.topic === n.topic) === i);
  const ranked = [...first, ...issues.filter(n => !first.includes(n))].slice(0, 7);
  const notes = [...ranked, ...fresh.filter(n => n.topic === 'hold').slice(0, 1),
    ...updates].slice(0, 12);
  return reflectionSchema.parse({ reviewed: manual.length, automated, notes });
}

function textOf(n, data) {
  const name = (table, fallback) => data[table]?.[n.subject]?.name ?? (n.subject ? '「' + n.subject + '」' : fallback);
  const cleared = n.status === 'cleared';
  const enemy = name('enemies', '该类敌人');
  const operator = name('chess', '该干员');
  const item = name('items', '该装备');
  const bond = name('bonds', '该盟约');
  switch (n.topic) {
    case 'funds':
      return [cleared ? '清零前剩余 ' + n.funds + ' 资金' :
        '余钱会清零，准备结束前还剩 ' + n.funds + ' 资金' + (n.upgrade ? '，当时升本需要 ' + n.upgrade : ''),
      n.upgrade ? '余钱会清零时先比较升本和补阵的收益，确定要留的牌再刷新。' :
        '确认余钱会清零后，先补阵容或升级，再考虑用余钱刷新。'];
    case 'reward':
      return [cleared ? '本轮出现过免费奖励，准备结束前已不再挂起' : '准备结束前仍有免费奖励可选',
        '先检查奖励栏和手牌空位，领完可用的免费奖励再就绪。'];
    case 'bench':
      return ['上场 ' + n.deployed + '/' + n.cap + ' 人' + (n.bench ? '，手中还有 ' + n.bench + ' 名干员' : ''),
        n.bench ? '有空位时，先看手牌里能补阻挡、对空或激活盟约的人选，保留需要在手中生效的牌。' :
          '开战前检查实际部署人数，优先把阻挡和输出放在同一路口。'];
    case 'equipment':
      return [cleared ? item + '已由场上干员佩戴' : item + '连续两轮准备结束前都留在手中',
        '合成或换人后再看一次装备栏，优先找有空槽且适合这件装备的干员。'];
    case 'bond':
      return [cleared ? bond + '已有层数且成功激活' :
        bond + '有 ' + n.layers + ' 层，只有 ' + n.members + '/' + n.threshold + ' 名成员，尚未激活',
        '继续叠层前，先核对' + bond + '的首档人数' + (n.counts_hand ? '，手中的成员也计数。' : '，优先凑齐有效成员。')];
    case 'enemy': {
      const detail = n.anti_air != null ? '，场上标记可对空的干员有 ' + n.anti_air + ' 名' : '';
      return [cleared ? '再遇' + enemy + (n.prior?.leaked ? '，上次漏了 ' + n.prior.leaked + ' 只' : '') + '，本次对应作战零漏怪' :
        '个人战报漏了 ' + n.leaked + ' 只' + enemy + detail + (n.assisted ? '，随后进入联防' : ''),
      n.air ? '预告再出现' + enemy + '时，检查可对空干员能否覆盖其路线和出口。' :
        '预告再出现' + enemy + '时，按出怪时间检查出口前的火力覆盖和能否阻挡。'];
    }
    case 'timeout':
      return [cleared ? '已在时限内清场' : '个人作战到达时限',
        '先对照敌方总生命和上一轮输出，检查主力的持续输出时间和范围，再决定补伤害还是调整站位。'];
    case 'hold':
      return [n.status === 'recheck' ? '再次部署' + operator + '，本次漏了 ' + n.leaked + ' 只' :
        '个人战报零漏怪，' + operator + '造成 ' + n.damage + ' 伤害',
      n.status === 'recheck' ? '先根据敌人类型和路线重新评估这套阵容。' :
        '再见到' + operator + '时可作为输出候选，先确认本局能激活的盟约和攻击范围。'];
  }
}

function describe(note, data) {
  const [finding, next] = textOf(note, data);
  const count = note.rounds.length > 1 ? '。相同情况见第 ' + note.rounds.join('、') + ' 回合' : '';
  const change = note.prior?.funds != null && note.prior.round === note.round ? '，上次同轮剩 ' + note.prior.funds : '';
  const loss = note.loss > 0 && ['enemy', 'timeout', 'bench'].includes(note.topic) ? '，本轮净掉血 ' + note.loss : '';
  return { topic: note.topic, subject: note.subject, status: note.status, round: note.round,
    finding: '第 ' + note.round + ' 回合，' + finding + change + loss + count + '。', next,
    ...(note.prior ? { compared_to: note.prior.id } : {}) };
}

export function debrief(entry, data = {}) {
  const review = entry?.reflection;
  if (!review) return null;
  const { reviewed, automated, notes } = review;
  const chosen = [];
  const add = note => {
    if (note && chosen.length < 3 && !chosen.some(n => n.topic === note.topic)) chosen.push(note);
  };
  const ongoing = notes.filter(issue).sort((a, b) => weight(b) - weight(a));
  add(ongoing[0]);
  add(ongoing.find(n => n.status === 'repeated'));
  add(notes.find(n => n.status === 'keep'));
  ongoing.forEach(add);
  // Report changes separately so a previously resolved problem never displaces
  // a new action, and the client can distinguish what changed from what to try.
  const updates = notes.filter(n => retired(n) || n.status === 'improved').slice(0, 3).map(n => {
    const { topic, subject, status, finding, compared_to } = describe(n, data);
    return { topic, subject, status, finding, compared_to };
  });
  return { id: entry.id, version: entry.version, reviewed_rounds: reviewed, autoplay_rounds: automated,
    lessons: chosen.map(n => describe(n, data)), ...(updates.length ? { updates } : {}),
    ...(!chosen.length && !updates.length ? { note: reviewed ? '本局没有足够证据更新具体打法，保留已有经验。' :
      '缺少本人操作的休整记录，保留已有经验。' } : {}) };
}

// Recall only advice whose premise the current prep exhibits. At opening we
// have no shop or wave yet, so return a small, diverse set for planning.
function relevant(n, obs) {
  switch (n.topic) {
    case 'enemy': return obs.next_enemies.some(e => e.key === n.subject);
    case 'timeout': return n.rounds.includes(obs.round);
    case 'hold': return [...obs.shop, ...obs.hand].some(p => p.id === n.subject && !p.sold);
    case 'bond': return obs.bonds.some(b => b.id === n.subject && !b.active && !b.off && !b.disabled_this_match && b.layers > 0);
    case 'equipment': return [...obs.hand, ...obs.temp].some(p => p.id === n.subject);
    case 'reward': return obs.reward_offer?.slots?.some(p => p.id && !p.sold && p.price === 0);
    case 'bench': return obs.me.deploy_count < obs.me.deploy_cap && (obs.me.deploy_count === 0 || obs.hand.some(p => p.kind === 'chess'));
    case 'funds': return obs.me.funds_after_prep === 'reset' && obs.me.funds >= WASTED_FUNDS && n.rounds.includes(obs.round);
    default: return false;
  }
}

// Use only the live shop and hand for suggestions. No past coordinates or
// shop slots are replayed, and acquiring a card is still the player's choice.
function opportunity(n, obs, data) {
  if (n.topic === 'funds') {
    if (obs.me.upgrade_price > 0 && obs.me.upgrade_price <= obs.me.funds) {
      return '当前有 ' + obs.me.funds + ' 资金，升本需要 ' + obs.me.upgrade_price + '。先比较升本和补阵，余钱本轮会清零。';
    }
    return null;
  }
  const airWave = obs.next_enemies.length > 0 && obs.next_enemies.every(e => e.fly === true);
  const antiAir = (n.topic === 'bench' && airWave) || (n.topic === 'enemy' && n.air);
  const eligible = piece => {
    const rec = data.chess?.[piece.id];
    if (!rec?.name || rec.isDiy || piece.sold) return false;
    if (antiAir) return rec.canHitFly === true;
    if (n.topic === 'bond') return rec.bonds?.includes(n.subject);
    if (n.topic === 'bench') return piece.kind === 'chess';
    return n.topic === 'hold' && piece.id === n.subject;
  };
  const hand = obs.hand.filter(eligible);
  const shop = obs.shop.filter(p => eligible(p) && p.price != null && p.price <= obs.me.funds);
  const picks = hand.length ? hand : shop;
  if (!picks.length) return antiAir ? '先检查场上对空火力的覆盖范围，再决定是否补人。' : null;
  const names = [...new Set(picks.map(p => data.chess[p.id].name))].slice(0, 2);
  const source = hand.length ? '手牌' : '商店里买得起的牌';
  return source + (antiAir ? '中可对空的候选有' : '中可考虑') + names.join('、') + '。';
}

export function recall(entries, data = {}, obs = null) {
  const lessons = [];
  const book = lessonBook(entries);
  const keep = book.find(row => row.note.topic === 'hold');
  for (const { note, games, id } of book) {
    if (obs && !relevant(note, obs)) continue;
    if (!obs && lessons.length === 2 && keep && !lessons.some(n => n.topic === 'hold') && note !== keep.note) continue;
    if (lessons.some(lesson => lesson.topic === note.topic)) continue;
    const { topic, subject, finding, next, round, status } = describe(note, data);
    const now = obs ? opportunity(note, obs, data) : null;
    lessons.push({ topic, subject, games, source: id, round, status, finding, next, ...(now ? { now } : {}) });
    if (lessons.length === (obs ? 2 : 3)) break;
  }
  return lessons;
}

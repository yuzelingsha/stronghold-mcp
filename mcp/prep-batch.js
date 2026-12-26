// Run a player's explicit preparation actions through the existing WebSocket client.
import { fundsAfterPrep, fundsNote } from './funds.js';
import { field } from './observation.js';

export const PREP_ACTIONS = [
  'g.move', 'g.buy', 'g.sell', 'g.levelUp', 'g.freeze', 'g.refresh', 'g.ready',
  'g.equip', 'g.unequip', 'g.art', 'g.destroy',
];

export function matchClock(pub, ageMs, connected) {
  if (!connected || !Number.isFinite(pub?.serverNow) || !Number.isFinite(ageMs)) {
    return { kind: 'unknown', deadline_ms: null, remaining_ms: null };
  }
  if (pub.deadline === 0) return { kind: 'untimed', deadline_ms: null, remaining_ms: null };
  if (!Number.isFinite(pub.deadline) || pub.deadline < 0) {
    return { kind: 'unknown', deadline_ms: null, remaining_ms: null };
  }
  const elapsed = pub.paused ? 0 : Math.max(0, ageMs);
  return {
    kind: 'timed',
    deadline_ms: pub.deadline,
    remaining_ms: Math.max(0, pub.deadline - pub.serverNow - elapsed),
  };
}

export function currentTurn(client) {
  const pub = client.last['m.public'];
  const own = client.last['m.private'];
  const room = client.last['room.state'];
  const clock = matchClock(pub, Date.now() - client.frameAt['m.public'], client.connected);
  const key = pub && room && JSON.stringify([room.code, room.content?.cs, pub.matchId, pub.round, pub.stageId, pub.phase, pub.deadline]);
  const active = client.connected && room?.inMatch && pub?.phase === 'PREP' && !pub.paused
    && own?.playerId === client.playerId && own.alive && !own.ready;
  return { socket: client.ws, key, clock, pub, room, own, active };
}

function choices(own) {
  return JSON.stringify([own?.shop?.rewardOffer, own?.personalChoice, own?.commandDraft]);
}

function prepState(own) {
  return JSON.stringify([own.funds, own.hand, own.board, own.temp, own.stashCount, own.shop, own.personalChoice,
    own.command, own.commandDraft, own.prepMapChars, own.deployCap, own.canReady, own.bonds, own.effects]);
}

function sameTurn(turn, expected) {
  return turn.active && turn.socket === expected.socket && turn.key === expected.key;
}

function budgetError(clock) {
  if (clock.kind === 'unknown') return 'clock_unavailable';
  if (clock.remaining_ms === 0) return 'deadline_reached';
  return null;
}

// Some actions replace their input list; a subsequent plan must be based on the revealed choices.
function changedSelection(turn, action, before) {
  if (choices(turn.own) !== choices(before)) return 'choice_changed';
  if (action.type === 'g.refresh' || turn.own.shop.refreshSeq !== before.shop.refreshSeq) return 'shop_changed';
  const slots = turn.own.shop.slots;
  if (slots.length !== before.shop.slots.length || slots.some((slot, idx) => {
    const old = before.shop.slots[idx];
    return slot?.kind !== old?.kind || slot?.id !== old?.id;
  })) return 'shop_changed';
  return null;
}

function inventory(own) {
  const result = new Map();
  for (const area of ['board', 'hand', 'temp']) {
    for (const [idx, piece] of (own[area] ?? []).entries()) {
      if (!piece) continue;
      const { uid, id, kind } = piece;
      result.set(uid, { uid, id, kind, area, ...(area === 'board' ? { row: piece.row, col: piece.col } : { idx }) });
      for (const item of piece.items ?? []) result.set(item.uid, { ...item, kind: 'item', area: 'equipped', holder: uid });
    }
  }
  return result;
}

// A purchase can remove equipment from another unit or replace several pieces with a new uid.
export function inventoryChanges(before, after) {
  const old = inventory(before);
  const next = inventory(after);
  const gained = [...next.values()].filter(p => !old.has(p.uid) || old.get(p.uid).id !== p.id);
  const removed = [...old.values()].filter(p => !next.has(p.uid) || next.get(p.uid).id !== p.id);
  const moved = [...next.values()].filter(p => old.has(p.uid) && (old.get(p.uid).area !== p.area || old.get(p.uid).holder !== p.holder));
  return { ...(gained.length && { gained }), ...(removed.length && { removed }), ...(moved.length && { moved }) };
}

export function actionHint(action, turn, data) {
  const { fields, type } = action;
  if (!turn.own || type !== 'g.move') return {};
  const to = fields.to;
  if (to?.area === 'hand' || to?.area === 'temp') {
    return { hint: 'to.idx 为必填的零起始格号', free_slots: turn.own[to.area].flatMap((p, i) => p ? [] : [i]) };
  }
  const map = field(data, turn.pub.stageId, undefined, turn.own.prepMapChars);
  const free = ([r, c]) => !turn.own.board.some(p => p.row === r && p.col === c);
  return { hint: '按干员位置类型选空格，召唤物还要满足召唤者范围', free_melee: map.deploy_melee.filter(free), free_high: map.deploy_ranged_only.filter(free) };
}

export function readyNote(turn, data) {
  if (!turn.own) return {};
  const { funds, bandId, command } = turn.own;
  const rule = fundsAfterPrep(data, bandId, command?.effectId, turn.room?.content?.vanilla);
  return { funds_left: funds, funds_after_prep: rule, ...(funds > 0 ? { note: fundsNote(funds, rule) } : {}) };
}

function verifyChange(before, own, action) {
  const { type, fields } = action;
  if (type === 'g.move') {
    const to = fields.to;
    const source = [...before.hand, ...before.temp, ...before.board].find(p => p?.uid === fields.uid);
    if (!source) return null;
    const sameToken = p => source.kind === 'token' && p?.kind === 'token' && p.ownerUid === source.ownerUid && p.id === source.id;
    if (to.area === 'board') {
      const piece = own.board.find(p => p?.row === to.row && p.col === to.col && p.dir === (fields.dir ?? to.dir ?? 'RIGHT'));
      if (!piece) return null;
      if (piece.uid !== source.uid) {
        const rest = [...own.hand, ...own.temp].find(p => p?.uid === source.uid);
        if (!sameToken(piece) || !(source.count > 1) || rest?.count !== source.count - 1
          || before.board.some(p => p.uid === piece.uid)) return null;
      }
      return { uid: piece.uid, row: piece.row, col: piece.col, dir: piece.dir };
    }
    const piece = own[to.area]?.[to.idx];
    if (piece?.uid === source.uid) return { uid: piece.uid, area: to.area, idx: to.idx };
    // Withdrawing a summon rejoins its owner's existing stack, even in another slot.
    if (source.kind !== 'token' || source.row == null || own.board.some(p => p.uid === source.uid)) return null;
    for (const area of ['hand', 'temp']) {
      const idx = own[area].findIndex(sameToken);
      if (idx < 0) continue;
      const stack = own[area][idx];
      const old = before[area].find(p => p?.uid === stack.uid);
      if (stack.count === (old?.count ?? 0) + source.count) return { uid: stack.uid, area, idx, count: stack.count };
    }
    return null;
  }
  if (type === 'g.buy') return own.shop.slots[fields.slot]?.sold || own.shop.refreshSeq !== before.shop.refreshSeq ? {} : null;
  if (type === 'g.sell') return [own.board, own.hand, own.temp].every(items => !items?.some(p => p?.uid === fields.uid)) ? {} : null;
  if (type === 'g.levelUp') return own.shop.level > before.shop.level ? {} : null;
  if (type === 'g.freeze') return own.shop.frozen !== before.shop.frozen ? {} : null;
  if (type === 'g.refresh') return own.shop.refreshSeq == null || own.shop.refreshSeq !== before.shop.refreshSeq ? {} : null;
  const item = inventory(own).get(fields.itemUid ?? fields.uid);
  if (type === 'g.equip') return !item || item.holder === fields.targetUid ? {} : null;
  if (type === 'g.unequip') return !item || item.area !== 'equipped' ? {} : null;
  return !item ? {} : null;
}

export function waitForChange(client, expected, before, action) {
  const events = ['m.private', 'm.public', 'room.state', 'socket.close', 'room.left'];
  return new Promise(resolve => {
    const done = value => {
      clearTimeout(timeout);
      for (const event of events) client.off(event, check);
      resolve(value);
    };
    const check = () => {
      const turn = currentTurn(client);
      if (!sameTurn(turn, expected)) return done(null);
      if (turn.own !== before || action.type === 'g.move') {
        const verified = verifyChange(before, turn.own, action);
        if (verified) {
          // One path for individual and batched actions. A sent request or
          // even an ok alone is not evidence of what changed on this turn.
          client.emit('prep.verified', { action, pub: turn.pub, before, after: turn.own, verified });
          return done(verified);
        }
      }
      if (budgetError(turn.clock)) done(null);
    };
    const remaining = currentTurn(client).clock.remaining_ms;
    const timeout = setTimeout(() => done(null), Math.min(1500, remaining ?? 1500));
    for (const event of events) client.on(event, check);
    check();
  });
}

export function createPrepBatch(client) {
  let observed = null;
  let busy = false;
  for (const event of ['welcome', 'socket.close', 'room.left']) client.on(event, () => { observed = null; });

  return {
    get busy() { return busy; },
    remember(rev, data) {
      const turn = currentTurn(client);
      observed = !busy && turn.active && !budgetError(turn.clock)
        ? { rev, data, ...turn, state: prepState(turn.own) } : null;
    },
    invalidate() { observed = null; },
    async execute(rev, actions) {
      const steps = [];
      const result = (status, reason) => ({
        status, ...(reason ? { reason } : {}), steps, clock: currentTurn(client).clock,
      });
      if (busy || client.pending.size) return result('stopped', 'action_in_progress');
      const expected = observed;
      if (!expected || expected.rev !== rev) return result('stopped', 'observe_current_preparation');
      observed = null;
      busy = true;
      try {
        let checkState = expected.state;
        for (const [index, action] of actions.entries()) {
          const turn = currentTurn(client);
          const before = turn.own;
          const stop = !sameTurn(turn, expected) ? 'preparation_changed'
            : budgetError(turn.clock) || (action.type === 'g.ready' && (index + 1 < actions.length || action.fields.ready !== true) ? 'ready_must_end_batch' : null)
              || (prepState(before) !== checkState ? 'visible_state_changed' : null);
          if (stop) return result('stopped', stop);
          let sent = false;
          try {
            await client.action(action.type, action.fields, {
              timeoutMs: Math.max(1, Math.min(15_000, turn.clock.remaining_ms ?? 15_000)),
              beforeSend() {
                const fresh = currentTurn(client);
                if (!sameTurn(fresh, expected)) throw new Error('preparation_changed');
                const expired = budgetError(fresh.clock);
                if (expired) throw new Error(expired);
                if (fresh.own !== before && prepState(fresh.own) !== checkState) throw new Error('visible_state_changed');
                sent = true;
              },
            });
          } catch (error) {
            const reason = !sent ? error.message : error.serverCode ? 'server_rejected' : 'receipt_unconfirmed';
            steps.push({ index, type: action.type, sent, accepted: sent && !error.serverCode ? null : false, error: error.message,
              ...(error.serverCode ? { code: error.serverCode, ...actionHint(action, turn, expected.data) } : {}) });
            return result('stopped', reason);
          }

          if (action.type === 'g.ready') {
            steps.push({ index, type: action.type, accepted: true, ...readyNote(turn, expected.data) });
            return index + 1 === actions.length ? result('completed') : result('stopped', 'ready_submitted');
          }
          const visible = await waitForChange(client, expected, before, action);
          const after = currentTurn(client);
          steps.push({ index, type: action.type, accepted: true, verified: visible !== null,
            ...(visible && after.own ? inventoryChanges(before, after.own) : {}),
            ...(action.type === 'g.move' && visible ? { piece: visible } : {}) });
          if (visible === null) return result('stopped', 'effect_unconfirmed');
          if (!sameTurn(after, expected)) return result('stopped', 'preparation_changed');
          const revealed = changedSelection(after, action, before);
          if (revealed && index + 1 < actions.length) return result('stopped', revealed);
          checkState = prepState(after.own);
        }
        return result('completed');
      } finally {
        busy = false;
      }
    },
  };
}

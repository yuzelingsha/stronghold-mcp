// Player-visible choices. Each offered action uses the ordinary player's protocol fields.
const action = (type, fields) => ({ type, fields });

export function commandOptions(own, data, active) {
  const out = {};
  const cmd = own.command;
  if (cmd) {
    const source = data.bands?.[cmd.bandId];
    const effect = own.effects?.find(row => row.id === cmd.effectId);
    const { descRaw, targets = [], ...state } = cmd;
    out.command = {
      ...state, name: effect?.name ?? source?.effectName ?? cmd.effectId,
      source_band: source?.name ?? cmd.bandId, desc: cmd.desc || descRaw,
      usable: Boolean(active && cmd.usable && targets.length),
      reason: cmd.reason ?? (!active ? 'outside_active_prep' : !targets.length ? 'no_legal_targets' : null),
      targets,
    };
  }
  const draft = own.commandDraft;
  if (draft) {
    out.command_draft = {
      id: draft.id, cards: draft.cards.map((card, idx) => {
        const source = Object.values(data.bands ?? {}).find(band => band.skills?.some(s => s.effectId === card.effectId));
        return { idx, effect_id: card.effectId, name: source?.effectName ?? card.effectId, source_band: source?.name,
          desc: card.desc || card.descRaw, cost: card.cost,
          ...(active ? { action: action('g.commandChoice', { choiceId: draft.id, idx }) } : {}) };
      }),
    };
  }
  return out;
}

export function addChoiceActions(obs, pub, own, data, myId, serverNow) {
  const player = pub.players?.find(p => p.playerId === myId);
  const playing = Boolean(obs.connected && !pub.paused && player && player.alive !== false);
  const seated = playing && !(pub.deadline > 0 && serverNow >= pub.deadline);
  const prep = seated && pub.phase === 'PREP' && own.playerId === myId && own.alive && !own.ready;
  if (own.playerId === myId) Object.assign(obs, commandOptions(own, data, prep));

  if (seated && pub.phase === 'INFO_CHECK' && !pub.rerollVote) {
    if (pub.bondChoice && !player.ready) {
      for (const group of obs.setup.bond_choice.groups) {
        group.action = action('g.bondGroup', { idx: group.idx, setupRevision: pub.setupRevision });
      }
    }
    if (!player.ready) obs.setup.confirm = action('g.infoReady', { setupRevision: pub.setupRevision });
  }
  if (obs.reroll_vote?.awaiting_me && seated) {
    obs.reroll_vote.actions = [true, false].map(agree => action('g.rerollVote', { voteId: obs.reroll_vote.id, agree }));
  }

  const bands = obs.band_draft;
  if (bands?.my_turn && bands.my_pick == null && !own.bandId && seated) {
    bands.submit = { type: 'g.band', field: 'bandId', accepts: 'one untaken option id' };
    if (bands.skips_left > 0) bands.skip = action('g.bandSkip', {});
  }
  if (pub.phase === 'CUSTOM_CHECK' && pub.diyCheck) {
    const picks = pub.diyCheck.picks ?? {};
    const banned = new Set(own.diyBanned ?? []);
    const slots = Object.entries(own.diy ?? {}).filter(([, entry]) => entry).map(([id, entry]) => ({
      id, ...entry, tier: data.backups?.diy?.slots?.[id]?.tier ?? data.chess?.[id]?.tier ?? null, banned: banned.has(id),
    }));
    obs.custom_lineup = { confirmed: picks[myId] ?? own.diyBring ?? null, limits: pub.diyCheck.limits, slots, untimed: pub.diyCheck.untimed };
    if (seated && Object.hasOwn(picks, myId) && picks[myId] === null) {
      obs.custom_lineup.submit = { type: 'g.diyBring', field: 'slots', accepts: 'an array of eligible slot ids within the tier limits' };
      obs.custom_lineup.skip = action('g.diyBring', { slots: [] });
    }
  }
  const draft = obs.sp_draft;
  if (draft?.my_turn && draft.my_pick == null && seated) {
    for (const card of draft.cards) {
      if (!card.sold_out && !card.taken_by) card.action = action('g.choice', { idx: card.idx });
    }
  }
  if (obs.personal_choice) {
    const choice = obs.personal_choice;
    obs.personal_choice = { ...choice, cards: (choice.cards ?? []).map((card, idx) => ({
      ...card, idx, ...(prep && choice.round === pub.round ? { action: action('g.choice', { choiceId: choice.id, idx }) } : {}),
    })) };
  }
  for (const slot of obs.reward_offer?.slots ?? []) {
    const free = slot.kind === 'item' && obs.equipment ? obs.equipment.free : obs.hand_free;
    if (prep && !slot.sold && (slot.price ?? 0) <= own.funds && free > 0) slot.action = action('g.reward', { idx: slot.idx });
  }
  if (pub.offers?.length) {
    obs.offers = pub.offers.flatMap(offer => {
      const seat = offer.seats?.find(s => s.playerId === myId);
      if (!seat) return [];
      return [{ id: offer.id, pluginId: offer.pluginId, seq: offer.seq, quorum: offer.quorum, deadline_ms: offer.deadline, picked: seat.picked, slots: seat.slots.map(slot => {
        const fields = { offerId: offer.id, pluginId: offer.pluginId, seq: offer.seq, cardId: slot.id, idx: slot.idx };
        const open = playing && !seat.picked && serverNow < offer.deadline;
        return { ...slot, ...(open && slot.available ? { action: action('g.offer', fields) } : {}),
          ...(open && slot.remaining > 0 ? { refresh: action('g.offerRefresh', fields) } : {}) };
      }) }];
    });
  }
}

export const DECISION_ACTIONS = new Set([
  'g.command', 'g.commandChoice', 'g.choice', 'g.reward', 'g.bondGroup', 'g.band',
  'g.diyBring', 'g.offer', 'g.offerRefresh', 'g.infoReady',
]);

// A replay can show the final band without telling us who selected it. Only a matching
// acknowledgement from this player in this match can establish a manual submission.
export function bandDecision(pub, own, accepted) {
  if (!own?.playerId || !pub) return null;
  const seat = pub.players?.find(p => p.playerId === own.playerId);
  const id = seat?.bandId ?? pub.draft?.picks?.[own.playerId] ?? own.bandId;
  if (!id) return null;
  const decision = own.bandDecision?.bandId === id ? own.bandDecision : null;
  const submitted = pub.matchId && accepted?.matchId === pub.matchId
    && accepted.playerId === own.playerId && accepted.bandId === id;
  return {
    band_id: id,
    source: decision?.timedOut ? 'timeout' : submitted ? 'submitted' : 'unknown',
    timed_out: decision?.timedOut ?? null,
    at_ms: decision?.at ?? null, deadline_ms: decision?.deadline ?? null,
  };
}

// In a versioned room the match host can deliver the first state after the lobby's ok.
// Never resubmit an accepted action just because the player view is still arriving.
export function waitForRoomView(client, type, fields, before, timeoutMs) {
  const socket = client.ws;
  const events = ['room.state', 'm.public', 'm.private', 'socket.close', 'room.left'];
  return new Promise(resolve => {
    const finish = visible => {
      clearTimeout(timer);
      for (const event of events) client.off(event, check);
      resolve(visible);
    };
    const check = () => {
      if (!client.connected || client.ws !== socket) return finish(false);
      const room = client.last['room.state'];
      if (!room || room === before.room) return;
      if (type === 'room.start') {
        const pub = client.last['m.public'], own = client.last['m.private'];
        if (room.inMatch && pub?.phase && pub !== before.pub && own !== before.own
          && own?.playerId === client.playerId) finish(true);
      } else if (!fields.code || room.code === String(fields.code).trim().toUpperCase()) finish(true);
    };
    const timer = setTimeout(() => finish(false), timeoutMs);
    for (const event of events) client.on(event, check);
    check();
  });
}

// An ok receipt may arrive before the player view. Wait only for this decision's visible result.
export function waitForDecision(client, type, fields, before, timeoutMs) {
  const { pub: oldPub, own: oldOwn, socket } = before;
  const events = ['m.private', 'm.public', 'socket.close', 'room.left'];
  return new Promise(resolve => {
    const finish = (evidence, extra = {}) => {
      clearTimeout(timer);
      for (const event of events) client.off(event, onFrame);
      resolve({ updated: evidence === 'observed', evidence, ...extra });
    };
    const check = (expired = false) => {
      const pub = client.last['m.public'];
      const own = client.last['m.private'];
      if (!client.connected || client.ws !== socket || !pub || pub.matchId !== oldPub?.matchId
        || !own || own.playerId !== oldOwn?.playerId || own.playerId !== client.playerId) return finish('session_changed');
      const movedOn = pub.phase !== oldPub.phase || pub.round !== oldPub.round;
      if (type === 'g.band') {
        const decision = bandDecision(pub, own, client.acceptedBand);
        // The public pick can arrive before the private timing/timeout receipt.
        if (decision && ((own !== oldOwn && own.bandId === decision.band_id) || expired)) {
          const matches = decision.band_id === fields.bandId && decision.source !== 'timeout';
          return finish(matches ? 'observed' : 'different_outcome', { band_decision: decision });
        }
        if (expired) return finish(movedOn ? 'phase_changed' : 'pending');
        return;
      }
      if (type === 'g.diyBring') {
        const slots = pub.diyCheck?.picks?.[own.playerId] ?? (own !== oldOwn ? own.diyBring : null);
        if (Array.isArray(slots)) {
          const matches = slots.length === fields.slots?.length && slots.every(id => fields.slots.includes(id));
          return finish(matches ? 'observed' : 'different_outcome', { slots });
        }
        if (!expired) return;
      }
      // The next phase can clear choices and replace the whole inventory. Neither
      // change proves which card was picked, even though the request got an ok.
      if (movedOn) return finish('phase_changed');
      let updated;
      switch (type) {
        case 'g.commandChoice': updated = oldOwn.commandDraft?.id === fields.choiceId && own.commandDraft?.id !== fields.choiceId; break;
        case 'g.command':
          updated = own !== oldOwn && ['command', 'commandDraft', 'funds', 'board', 'hand', 'temp', 'shop', 'effects']
            .some(key => JSON.stringify(own[key]) !== JSON.stringify(oldOwn[key]));
          break;
        case 'g.choice': updated = fields.choiceId != null
          ? oldOwn.personalChoice?.id === fields.choiceId && own.personalChoice?.id !== fields.choiceId
          : pub !== oldPub && pub.sp?.eventId === oldPub.sp?.eventId && pub.sp?.picks?.[own.playerId] === fields.idx; break;
        case 'g.reward': updated = own !== oldOwn && JSON.stringify(own.shop?.rewardOffer) !== JSON.stringify(oldOwn.shop?.rewardOffer); break;
        case 'g.bondGroup': updated = pub !== oldPub && pub.setupRevision === oldPub.setupRevision && pub.bondChoice?.picked === fields.idx; break;
        case 'g.infoReady': updated = pub !== oldPub && pub.setupRevision === oldPub.setupRevision && pub.players?.some(p => p.playerId === client.playerId && p.ready); break;
        case 'g.diyBring': break;
        default: {
          const seat = frame => frame.offers?.find(o => o.id === fields.offerId && o.pluginId === fields.pluginId
            && o.seq === fields.seq)?.seats?.find(s => s.playerId === own.playerId);
          updated = pub !== oldPub && JSON.stringify(seat(pub)) !== JSON.stringify(seat(oldPub));
        }
      }
      if (updated) finish('observed');
      else if (expired) finish('pending');
    };
    const onFrame = () => check();
    const timer = setTimeout(() => check(true), timeoutMs);
    for (const event of events) client.on(event, onFrame);
    check();
  });
}

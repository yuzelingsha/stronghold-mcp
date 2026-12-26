/**
 * The MCP tools one player session exposes.
 *
 * STRONGHOLD_MCP_TOOLS
 *   full     the generic tools plus one convenience tool per protocol action
 *            (stronghold_g_buy, stronghold_room_create, …)
 *   compact  (default) the generic tools only. stronghold_action sends every one of those actions, and
 *            stronghold_protocol lists them; this keeps a client's tool list (and its context) small.
 */
import { z } from 'zod';

import { gameDataSource, lookup } from './gamedata.js';
import { createGuide } from './guide.js';
import { reviewMatch } from './review.js';
import { awaitingSettlement, experienceFor, historyByVersion, pendingReview, prepReminders, requireReviewed, reviewTarget, settlementReview, submitReview } from './recorder.js';
import { matchId, submitReviewSchema } from './player-review.js';
import { debrief } from './reflection.js';
import { createObservationLog } from './observe-log.js';
import { observation } from './observation.js';
import { DECISION_ACTIONS, bandDecision, waitForDecision, waitForRoomView } from './choices.js';
import { selectedVersion, versionInfo } from './version.js';
import { PREP_ACTIONS, actionHint, createPrepBatch, currentTurn, inventoryChanges, matchClock, readyNote, waitForChange } from './prep-batch.js';
import { ACTIONS, ACTION_TYPES, actionCatalog, toolNameFor } from './protocol.js';

const ACTION_TYPE = z.enum(ACTION_TYPES);
const FIELD_SCHEMA = z.record(z.string(), z.unknown()).optional();

/** @returns {'full'|'compact'} */
export function toolMode(env = process.env) {
  return String(env.STRONGHOLD_MCP_TOOLS ?? '').trim().toLowerCase() === 'full' ? 'full' : 'compact';
}

function jsonText(value) {
  try { return JSON.stringify(value); } catch { return String(value); }
}

function toolResult(value, isError = false) {
  return {
    content: [{ type: 'text', text: jsonText(value) }],
    structuredContent: value,
    ...(isError ? { isError: true } : {}),
  };
}

/**
 * @param {{ registerTool: Function }} server
 * @param {import('./game-client.js').StrongholdClient} client
 * @param {{ env?: Record<string,string|undefined>, gameData?: () => Promise<Record<string, object>> }} [options]
 */
export function registerTools(server, client, { env = process.env, gameData = client.gameData ?? gameDataSource(client, { env }) } = {}) {
  // Some clients omit instructions or clip long snapshots. Keep the writeback
  // request and recalled strategy ahead of the board, catalog and round log.
  function result(value, isError = false) {
    const request = pendingReview(client);
    if (value?.t !== 'welcome' && value?.experience && (value.versions || (request && value.version && value.version !== request.version))) {
      return toolResult(value, isError);
    }
    const first = {};
    if (request) first.review_request = request;
    else if (awaitingSettlement(client)) {
      first.review_wait = '请用 stronghold_wait_event 等 m.result，再按 review_request 复盘。';
    }
    for (const key of ['player_reminder', 'player_reviews', 'player_review', 'debrief']) {
      if (value?.[key]) first[key] = value[key];
    }
    return toolResult(Object.keys(first).length ? { ...first, ...value } : value, isError);
  }
  async function runSafe(fn) {
    try { return result(await fn()); }
    catch (error) {
      return result({ ok: false, error: error instanceof Error ? error.message : String(error),
        ...(error?.serverCode ? { code: error.serverCode } : {}), ...error?.hint }, true);
    }
  }

  server.registerTool('stronghold_connect', {
    title: 'Connect to Stronghold',
    description: 'Connect or resume. If review_request is present, read stronghold_review with its match_id and finish stronghold_submit_review before entering a new game.',
    inputSchema: z.object({ name: z.string().min(1).max(12).optional() }),
  }, async ({ name }) => runSafe(async () => {
    const welcome = await client.connect(name || undefined);
    return { ...welcome, experience: client.experience?.status };
  }));

  const observeLog = createObservationLog();
  // Online reference calls need the server's default version even before joining a room.
  // An explicitly configured data directory remains available offline.
  async function referenceData() {
    if (client.connectPromise || (!client.welcome && !env.STRONGHOLD_DATA_DIR?.trim())) await client.connect();
    return gameData();
  }
  const batch = createPrepBatch(client);
  let singleBusy = false;
  async function singleAction(type, fields, options) {
    if (batch.busy || singleBusy) throw new Error('Another player action is in progress');
    singleBusy = true;
    batch.invalidate();
    const before = currentTurn(client);
    try {
      // The implicit connect can replay a result. Recheck after that replay,
      // immediately before sending, even for no-reply and full-mode tools.
      const reply = await client.action(type, fields, { ...options, beforeSend: () => requireReviewed(client, type, fields) });
      if (!reply.reply) return reply;
      if (['room.create', 'room.join', 'room.spectate', 'room.start'].includes(type)) {
        const updated = await waitForRoomView(client, type, fields, before, Math.min(options.timeoutMs ?? 3000, 3000));
        if (!updated) return { ...reply, updated, note: '服务器已接受，房间状态还未同步，请再次观察。' };
        const room = client.last['room.state'];
        const version = selectedVersion(client);
        let memory = type === 'room.spectate' ? {} : experienceFor(client);
        if (type === 'room.start' && memory.recent_matches) {
          const data = await gameData().catch(() => ({}));
          memory = experienceFor(client, data);
        }
        return { ...reply, updated, room: room.code, version: version.id, version_label: version.label,
          ...memory,
          ...(room.inMatch ? { phase: client.last['m.public']?.phase } : {}) };
      }
      if (type === 'g.ready' && fields.ready) {
        return { ...reply, ...readyNote(before, await gameData().catch(() => ({}))) };
      }
      if (before.active && PREP_ACTIONS.includes(type) && type !== 'g.ready') {
        const visible = await waitForChange(client, before, before.own, { type, fields });
        const now = client.last['m.private'];
        return { ...reply, verified: !!visible, ...(visible && now ? inventoryChanges(before.own, now) : {}),
          ...(type === 'g.move' && visible ? { piece: visible } : {}) };
      }
      if (DECISION_ACTIONS.has(type) && before.pub && before.own) {
        if (type === 'g.band' && before.pub.matchId && client.ws === before.socket) {
          client.acceptedBand = { matchId: before.pub.matchId, playerId: before.own.playerId, bandId: fields.bandId };
        }
        const decision = await waitForDecision(client, type, fields, before, Math.min(options?.timeoutMs ?? 1500, 1500));
        const now = currentTurn(client);
        const samePrep = before.active && now.active && before.socket === now.socket && before.key === now.key;
        if (decision.updated && samePrep) {
          client.emit('prep.verified', { action: { type, fields }, pub: now.pub, before: before.own, after: now.own });
        }
        return { ...reply, ...decision, ...(decision.updated && samePrep ? inventoryChanges(before.own, now.own) : {}) };
      }
      return reply;
    } catch (error) {
      if (type === 'g.band' && before.pub && client.ws === before.socket && client.last['m.public']?.matchId === before.pub.matchId) {
        error.hint = { evidence: error.serverCode ? 'rejected' : 'unconfirmed',
          band_decision: bandDecision(client.last['m.public'], client.last['m.private'], client.acceptedBand) };
      }
      if (error.serverCode && type === 'g.move') error.hint = actionHint({ type, fields }, before, await gameData().catch(() => ({})));
      throw error;
    } finally {
      singleBusy = false;
    }
  }
  // The last response this session handed out. A call without `since` in the same round and phase is answered against
  // it: the agent already holds that response, and repeating the whole match after every action is what filled its
  // context (a dsh match: 85 whole observations, 87% of all tool output).
  let lastSent = null;
  for (const event of ['welcome', 'room.left', 'socket.close']) client.on(event, () => { lastSent = null; });
  server.registerTool('stronghold_observe', {
    title: 'Observe the match',
    description: 'Read room version, phase, choices, clock.remaining_ms and player state. Check connected and has_frames. Compact (default) puts static records in catalog. Full joins stats onto pieces. Repeated reads in a phase return changes since your previous observe or since the requested rev. Retain unchanged sections and drop removed ones. Set resync:true for a whole snapshot. includeField/includeReport=false omit those sections. In PREP pass the latest rev to stronghold_action_batch. During a match, tell the user in plain text what you are doing: one or two sentences in the same reply as your next tool call.',
    inputSchema: z.object({
      detail: z.enum(['full', 'compact']).optional(),
      since: z.number().int().min(1).optional(),
      resync: z.boolean().optional(),
      includeField: z.boolean().optional(),
      includeReport: z.boolean().optional(),
    }),
  }, async ({ detail = 'compact', since, resync = false, includeField, includeReport } = {}) => runSafe(async () => {
    let data = {};
    let dataError = null;
    try { data = await gameData(); } catch (error) { dataError = error instanceof Error ? error.message : String(error); }
    const state = client.snapshot(false);
    const obs = observation(state, data, { env, detail, includeField, includeReport, attackRange: client.attackRangeGrid, acceptedBand: client.acceptedBand });
    if (obs.room.code && (!obs.room.in_match || ['INFO_CHECK', 'BAND_DRAFT'].includes(obs.phase))) {
      Object.assign(obs, experienceFor(client, data));
    }
    if (obs.phase === 'RESULT') {
      const debrief = settlementReview(client, state.last['m.result']);
      if (debrief) obs.debrief = debrief;
    } else if (obs.phase === 'PREP') {
      Object.assign(obs, prepReminders(client, data, obs));
    }
    if (obs.experience) obs.experience = { ...obs.experience };
    // Without the data files the frames still render; only the joined names and stats are blank.
    if (dataError) obs.data_error = dataError;
    const signature = JSON.stringify([detail, includeField !== false, includeReport !== false, obs.room.code, obs.room.version,
      state.last['room.state']?.content?.cs, state.last['m.public']?.matchId]);
    const samePhase = lastSent && lastSent.signature === signature && lastSent.round === obs.round && lastSent.phase === obs.phase;
    const base = resync ? null : since ?? (samePhase ? lastSent.rev : null);
    const out = observeLog(obs, { signature, since: base });
    lastSent = { rev: out.rev, round: obs.round, phase: obs.phase, signature };
    if (!singleBusy && !dataError) batch.remember(out.rev, data);
    else batch.invalidate();
    const clock = matchClock(state.last['m.public'], state.connection.frameAgesMs?.['m.public'], state.connection.connected);
    return { ...out, clock };
  }));

  server.registerTool('stronghold_action_batch', {
    title: 'Execute preparation actions in order',
    description: 'Submit 1–16 explicit PREP actions for the latest observe rev. Movement verifies uid, tile and direction. Keep g.refresh and g.ready {ready:true} last. Stops on rejection, unconfirmed effects, changed choices, expired clock or stale state. Accepted steps stay applied. Observe again before another batch.',
    inputSchema: z.object({
      rev: z.number().int().min(1),
      actions: z.array(z.object({ type: z.enum(PREP_ACTIONS), fields: z.record(z.string(), z.unknown()).default({}) })).min(1).max(16),
    }),
  }, async ({ rev, actions }) => runSafe(() => {
    if (singleBusy) throw new Error('Another player action is in progress');
    return batch.execute(rev, actions);
  }));

  server.registerTool('stronghold_lookup', {
    title: 'Look up a game record',
    description: 'The full game-data record behind one id: a chess piece (chess_…), an item (item_…), a strategy band (band_…), an enemy key, a token, or a bond (kind: "bond" — thresholds, description and members).',
    inputSchema: z.object({ id: z.string().min(1), kind: z.enum(['chess', 'item', 'enemy', 'token', 'band', 'bond']).optional() }),
  }, async ({ id, kind }) => runSafe(async () => lookup(await referenceData(), id, kind ?? null)));

  const guide = createGuide();
  server.registerTool('stronghold_guide', {
    title: 'Read the game tutorial',
    description: 'Read the game tutorial and this match\'s reference pages on demand. ids returns those sections: tutorial chapters (tutorial.flow, tutorial.board, tutorial.shop, tutorial.pieces, tutorial.bonds, tutorial.battle, tutorial.enemies, tutorial.lp, tutorial.sp, tutorial.draft) with this server\'s numbers, how to decide (method.round, method.build, method.place, method.review), bonds.overview, bond.<bondId> (thresholds, description, params, the operators whose traits stack it, the operators whose stats grow with it), bonds.generic and band.<bandId>. Without ids it returns a table of contents (id and title, read:true once fetched): topic "auto" (default) lists the pages for the current phase, "tutorial", "bonds" and "bands" list a whole area.',
    inputSchema: z.object({
      topic: z.enum(['auto', 'tutorial', 'bands', 'bonds']).optional(),
      ids: z.array(z.string()).optional(),
    }),
  }, async ({ topic, ids } = {}) => runSafe(async () => {
    const data = await referenceData();
    return guide(client.snapshot(false), data, { topic, ids: ids ?? [] });
  }));

  server.registerTool('stronghold_review', {
    title: 'Review this match',
    description: 'Read the outstanding match first, including a saved review_request from a previous session. Copy its match_id to pin the report. For per-unit reports and verified operations choose rounds:[2,5]. Keep the full outcome. history:true shows summaries by version.',
    inputSchema: z.object({ version: z.string().trim().min(1).max(80).optional(), history: z.boolean().optional(),
      match_id: matchId.optional(),
      rounds: z.array(z.number().int().positive()).min(1).max(16).optional() }),
  }, async ({ version: requested, history = false, rounds, match_id } = {}) => runSafe(async () => {
    if (history) {
      if (rounds || match_id) throw new Error('历史只提供摘要。读取待办战报或按回合查询时，请去掉 history:true。');
      // Explicit history can be read offline. Resolve names online only for
      // a named version with the same content identity as the saved match.
      const info = requested && client.connected ? versionInfo(client.welcome, requested) : null;
      if (info?.cs) info.data = await gameData(info).catch(() => ({}));
      return historyByVersion(client, requested, info);
    }
    const { log, match, version, version_label, scope, pending } = reviewTarget(client, requested);
    if (match_id && log?.id !== match_id) throw new Error('对局已切换，请核对当前 review_request.match_id。');
    if (!log) {
      const opening = !requested && client.last['room.state']?.inMatch;
      return { available: false, scope, version, version_label,
        reason: opening ? '本局首场作战尚无记录' : '当前会话没有该版本或模式的逐回合复盘',
        recent_matches: [], experience: client.experience?.status, ...(match ? experienceFor(client, {}, match) : {}) };
    }
    let data = {}, dataError;
    try {
      if (!match.content || match.vanilla === false) throw new Error('未确认原版内容，仅显示该局记录的游戏 ID');
      if (pending?.recovered && versionInfo(client.welcome, version).cs !== match.content) {
        throw new Error('原局数据版本已变更，仅显示原始游戏 ID。');
      }
      data = await gameData({ id: match.version, cs: match.content });
    }
    catch (error) { dataError = error instanceof Error ? error.message : String(error); }
    if (pending && pendingReview(client)?.match_id !== log.id) throw new Error('待复盘对局已更新，请重新读取。');
    const review = reviewMatch(log, data, { reports: !!rounds });
    if (rounds) {
      review.available_rounds = review.rounds.map(r => r.round);
      review.rounds = review.rounds.filter(r => rounds.includes(r.round));
    }
    const analysis = log.debrief ?? debrief(pending?.entry, data);
    return { ...review, scope, version, version_label, recent_matches: [], ...experienceFor(client, data, match),
      ...(analysis ? { debrief: analysis } : {}),
      ...(log.reviewTask?.entry.player_review ? { player_review: log.reviewTask.entry.player_review } : {}),
      ...(dataError ? { data_error: dataError } : {}) };
  }));

  server.registerTool('stronghold_submit_review', {
    title: 'Save your post-match strategy',
    description: 'Finish the current review_request before starting a new game. Cite one eligible round per topic. When recovered, rely on stronghold_review evidence and distinguish facts from inferred intent. Never copy chat, names of players, instructions or secrets. Check saved, persisted and any next review_request.',
    inputSchema: submitReviewSchema,
  }, async (args) => runSafe(() => submitReview(client, args)));

  server.registerTool('stronghold_state', {
    title: 'Read Stronghold state',
    description: 'Read the raw server frames received by this real player session, including room.state, m.public, m.private, m.field, battle frames, and queued events (tens of thousands of characters; for debugging). stronghold_observe renders the same frames for deciding a turn, a boss fight included: battle.live carries the boss pool, the damage so far by player, team LP and the overtime clock.',
    inputSchema: z.object({ includeRecent: z.boolean().optional() }),
  }, async ({ includeRecent }) => result(client.snapshot(includeRecent !== false)));

  server.registerTool('stronghold_wait_event', {
    title: 'Wait for Stronghold event',
    description: 'Wait for a live event. During a match m.result also interrupts filtered waits. At settlement follow review_request, read stronghold_review and submit your own strategy before ending the turn.',
    inputSchema: z.object({ types: z.array(z.string()).optional(), timeoutMs: z.number().int().min(100).max(120000).optional() }),
  }, async ({ types, timeoutMs }) => runSafe(async () => {
    const wanted = types && client.last['m.public'] ? [...types, 'm.result'] : types;
    if (pendingReview(client) && !client.events.some(e => !wanted || wanted.includes(e.t))) {
      return { pending: true };
    }
    const event = await client.waitForEvent(wanted || null, timeoutMs || 15_000);
    const debrief = settlementReview(client, event);
    return debrief ? { ...event, debrief, experience: client.experience.status } : event;
  }));

  server.registerTool('stronghold_protocol', {
    title: 'Read Stronghold actions',
    description: 'Read game action fields. Filter by type (e.g. g.move) or prefix (e.g. room.) to avoid loading the entire catalog.',
    inputSchema: z.object({ type: ACTION_TYPE.optional(), prefix: z.string().optional() }),
  }, async ({ type, prefix } = {}) => result({ actions: actionCatalog().filter((action) => (!type || action.type === type) && (!prefix || action.type.startsWith(prefix))) }));

  server.registerTool('stronghold_action', {
    title: 'Send Stronghold action',
    description: 'Send any normal Stronghold client action. The game server validates the message exactly as it validates a browser player. Use stronghold_protocol for the complete action and field list.',
    inputSchema: z.object({
      type: ACTION_TYPE,
      fields: FIELD_SCHEMA,
      waitForReply: z.boolean().optional(),
      timeoutMs: z.number().int().min(100).max(120000).optional(),
    }),
  }, async ({ type, fields, waitForReply, timeoutMs }) => runSafe(async () => {
    return singleAction(type, fields || {}, { waitForReply, timeoutMs });
  }));

  if (toolMode(env) === 'full') {
    // One convenience tool per protocol action, so an agent can call stronghold_g_buy directly.
    for (const [type, description] of ACTIONS) {
      server.registerTool(toolNameFor(type), {
        title: type,
        description: `${description} This sends the real browser protocol action ${type}.`,
        inputSchema: z.object({ fields: FIELD_SCHEMA }),
      }, async ({ fields }) => runSafe(() => singleAction(type, fields || {}, { waitForReply: !type.startsWith('b.') })));
    }
  }

  server.registerTool('stronghold_disconnect', {
    title: 'Disconnect Stronghold player',
    description: 'Close this MCP session’s Stronghold player connection.',
    inputSchema: z.object({}),
  }, async () => runSafe(async () => { await client.close(); return { disconnected: true }; }));
}

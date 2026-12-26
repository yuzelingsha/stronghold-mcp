/**
 * The game's client → server action surface, exactly as a browser sends it.
 *
 * Keeping this table in one place means the MCP tool list, the documented protocol and the Python
 * SDK's shorthand all stay in sync, and a new action only has to be added here.
 *
 * Each entry is `[type, description]`. The description is what an agent reads when it calls
 * `stronghold_protocol`, so it states the fields the game actually expects.
 */
export const ACTIONS = [
  ['ping', 'Heartbeat; fields: { c: number }.'],
  ['room.create', 'Create a room; fields: { mode: "solo"|"coop", version?: string, difficulty?: "FUNNY"|"NORMAL"|"HARD"|"ABYSS", modeId?: string, soloUnlimited?: boolean, plugins?: object[], test?: true }. Use a version id from connect. Omit version for the lobby default. train:true only works on custom training servers.'],
  ['room.proposeVersion', 'Host proposes a pre-match version change; fields: { version: string } from connect.'],
  ['room.versionVote', 'Answer room.version_vote; fields: { voteId: number, agree: boolean }.'],
  ['room.cancelVersionVote', 'Withdraw a version proposal; fields: { voteId: number }.'],
  ['room.setSoloUnlimited', 'Toggle unlimited solo preparation where supported; fields: { on: boolean }.'],
  ['room.setAiTakeover', 'Toggle AI seat takeover requests; fields: { on: boolean }.'],
  ['room.aiRequest', 'Request a bot seat; fields: { botId: string }.'],
  ['room.aiVote', 'Answer a takeover vote; fields: { voteId: string, approve: boolean }.'],
  ['room.join', 'Join a room; fields: { code: string, testAck?: true }.'],
  ['room.leave', 'Leave the current room; fields: {}.'],
  ['room.ready', 'Toggle lobby ready; fields: { ready: boolean }.'],
  ['room.setDifficulty', 'Host changes difficulty; fields: { difficulty: "FUNNY"|"NORMAL"|"HARD"|"ABYSS" }.'],
  ['room.setAiPicksLast', 'Host changes AI pick order; fields: { on: boolean }.'],
  ['room.addBot', 'Add an AI seat; fields: {}.'],
  ['room.removeBot', 'Remove an AI seat; fields: { seat: number }.'],
  ['room.kick', 'Host removes a human; fields: { seat: number, playerId: string }.'],
  ['room.start', 'Host starts the room; fields: {}.'],
  ['room.rerollSetup', 'Propose rerolling the match setup during INFO_CHECK, as observe shows it in reroll_vote; fields: { setupRevision: number } (observe setup_revision).'],
  ['room.cancelReroll', 'Cancel a reroll vote; fields: { voteId: number } (reroll_vote.id).'],
  ['room.loadout', 'Set operator loadout; fields: { entries: object, ops?: object }.'],
  ['room.skins', 'Set operator skins; fields: { skins: object }.'],
  ['room.ownership', 'Set owned operators; fields: { notOwned: string[] }.'],
  ['room.diy', 'Set custom roster before match start; fields: { picks: { [slotId]: { charId, skillIndex?, uniEquipId? } | null } }.'],
  ['room.card', 'Select profile operator; fields: { charId: string }.'],
  ['room.spectate', 'Join a spectator seat; fields: { code: string, testAck?: true }.'],
  ['room.removeSpectator', 'Host removes a spectator; fields: { playerId: string }.'],
  ['room.setPlugins', 'Host sets room plugins; fields: { plugins: object[] }.'],
  ['room.setMode', 'Host changes mode; fields: { modeId: string } from room.modes.'],
  ['room.consent', 'Accept or reject room content; fields: { cs: string, accept: boolean }.'],
  ['room.contentReady', 'Report content readiness; fields: { cs: string, ok?: boolean }.'],
  ['g.bondGroup', 'Choose a core group before confirming INFO_CHECK; fields: { idx: 0|1, setupRevision: number } from setup.bond_choice.'],
  ['g.infoReady', 'Confirm match information; fields: { setupRevision: number } from setup_revision.'],
  ['g.rerollVote', 'Answer a setup reroll vote when reroll_vote.awaiting_me is true; fields: { voteId: number, agree: boolean } (voteId is reroll_vote.id). The countdown waits for the vote: it passes when every voter agrees, and one refusal cancels it.'],
  ['g.band', 'Pick a strategy band; fields: { bandId: string }.'],
  ['g.diyBring', 'Confirm CUSTOM_CHECK; fields: { slots: string[] } of allowed custom_lineup slot ids, [] to bring none.'],
  ['g.command', 'Activate the current command; fields: { effectId: string, target: object }. Copy one command.targets entry exactly, including {} for no target.'],
  ['g.commandChoice', 'Pick a replacement command; fields: { choiceId: string, idx: number }. Use command_draft.id and the card index.'],
  ['g.bandSkip', 'Skip strategy selection; fields: {}.'],
  ['g.bandFocus', 'Focus a highlighted strategy; fields: { bandId?: string|null }.'],
  ['g.buy', 'Buy a shop slot; fields: { slot: number }.'],
  ['g.refresh', 'Refresh the shop; fields: {}.'],
  ['g.freeze', 'Freeze or unfreeze the shop; fields: {}.'],
  ['g.levelUp', 'Buy an experience level; fields: {}.'],
  ['g.sell', 'Sell a piece; fields: { uid: number }.'],
  ['g.move', 'Move or rotate; fields: { uid: number, to, dir?: "UP"|"RIGHT"|"DOWN"|"LEFT" }. Use to={area:"board",row,col}, {area:"hand",idx} or {area:"temp",idx} (separate equipment slots only). idx is required and zero-based.'],
  ['g.equip', 'Equip an item; fields: { itemUid: number, targetUid: number, replaceUid?: number|null }.'],
  ['g.art', 'Deploy an item/art; fields: { itemUid: number, row: number, col: number, dir?: "UP"|"RIGHT"|"DOWN"|"LEFT" }.'],
  ['g.destroy', 'Destroy a piece; fields: { uid: number }.'],
  ['g.unequip', 'Unequip an item only when the room rules allow it; fields: { itemUid: number }.'],
  ['g.reward', 'Choose a reward; fields: { idx: number }.'],
  ['g.choice', 'Choose a card: with choiceId, a personal choice (personal_choice.id); without it, a 机变 draft card (sp_draft.cards[].idx); fields: { idx: number, choiceId?: string }.'],
  ['g.offer', 'Choose a plugin offer; fields: { offerId: string, pluginId: string, seq: number, cardId?: string, idx: number }.'],
  ['g.offerRefresh', 'Refresh a plugin offer slot; fields: { offerId: string, pluginId: string, seq: number, cardId?: string, idx: number }.'],
  ['g.ready', 'Ready for the next phase; fields: { ready: boolean }.'],
  ['g.emote', 'Send an emote every player sees; fields: { id: string } (stronghold_guide id "emotes" lists them).'],
  ['g.watch', 'Watch a player\'s field; fields: { fieldId: string, playerId?: string }. During prep fieldId is n:<playerId> and observe shows the board in scouted. During a battle it is players[].fieldId; a Final Assault shows your own group\'s field.'],
  ['g.autoplay', 'Toggle the normal in-game autoplay control; fields: { on: boolean }.'],
  ['g.peek', 'Show or close the teammate roster for this phase; fields: { open: boolean }. See team_ops.'],
  ['g.pause', 'Pause or resume a solo battle; fields: { on: boolean }.'],
  ['g.unitStats', 'Answer a unit-stats request; fields: { seq?: number }.'],
  ['g.leave', 'Leave the current match; fields: {}.'],
  ['g.test', 'Server test-room command; fields: { cmd: string, args?: object }.'],
  ['b.progress', 'Report a client-side battle progress frame; fields: protocol-defined progress object.'],
  ['b.result', 'Report a client-side battle result; fields: protocol-defined result object.'],
  ['b.rehearsalResult', 'Answer a delegated battle rehearsal; fields: { taskId: string, choice?: number, error?: true }.'],
];

export const ACTION_TYPES = ACTIONS.map(([type]) => type);

/** `g.buy` → `stronghold_g_buy`, the MCP tool name for one action. */
export function toolNameFor(actionType) {
  return `stronghold_${String(actionType).replaceAll('.', '_')}`;
}

export function actionCatalog() {
  return ACTIONS.map(([type, description]) => ({ type, description }));
}

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { bondScalers, bondStackers, createGuide, genericStackers, guideIndex, guideSections, traitClauses } from '../mcp/guide.js';
import { CHAPTERS, EMOTES, EMOTE_MOMENTS, EMOTE_REPLIES } from '../mcp/guide-notes.js';

/** The game's g.emote whitelist with its labels, frozen from shared/constants.js EMOTE_CATALOG: CI has no game source. */
const GAME_EMOTES = JSON.parse(readFileSync(new URL('./fixtures/game-emotes.json', import.meta.url), 'utf8'));
const GAME_CONSTANTS = process.env.STRONGHOLD_SRC
  ? `${process.env.STRONGHOLD_SRC}/shared/constants.js`
  : fileURLToPath(new URL('../../work/stronghold-src/shared/constants.js', import.meta.url));

const DATA = {
  bonds: {
    kazimierzShip: { bondId: 'kazimierzShip', name: '卡西米尔', thresholds: [3, 6], countMode: 'BOARD', desc: 'k', members: ['c_a', 'c_b'] },
    egirShip: { bondId: 'egirShip', name: '阿戈尔', thresholds: [3, 5], countMode: 'BOARD', desc: 'e', members: ['c_e'] },
    investShip: { bondId: 'investShip', name: '投资人', thresholds: [3], countMode: 'BOARD_AND_DECK', desc: 'i', members: [] },
  },
  chess: {
    c_a: { chessId: 'c_a', name: '甲', tier: 1, price: 2, bonds: ['kazimierzShip'], garrisonIds: ['g_a'] },
    c_a_b: { chessId: 'c_a_b', name: '甲', tier: 1, isGolden: true, bonds: ['kazimierzShip'], garrisonIds: ['g_a'] },
    c_b: { chessId: 'c_b', name: '乙', tier: 3, price: 3, bonds: ['kazimierzShip'], garrisonIds: ['g_b'] },
    c_x: { chessId: 'c_x', name: '丙', tier: 2, price: 3, bonds: [], garrisonIds: ['g_x'] },
    c_h: { chessId: 'c_h', name: '隐', tier: 2, isHidden: true, visible: false, bonds: [], garrisonIds: ['g_x'] },
    c_e: { chessId: 'c_e', name: '丁', tier: 2, price: 3, bonds: ['egirShip'], garrisonIds: ['g_e'] },
    c_g: { chessId: 'c_g', name: '戊', tier: 1, price: 2, bonds: [], garrisonIds: ['g_g'] },
  },
  garrisons: {
    g_a: { desc: '<获得时>自身所属盟约层数+2（无需激活盟约）' },
    g_b: { desc: '<部署时>使自身已激活的盟约层数+4' },
    g_x: { desc: '<战斗开始时>使已激活的【卡西米尔】层数+1' },
    g_e: { desc: '<战斗中>自身被击倒时，使已激活的【阿戈尔】层数+3' },
    g_g: { desc: '<休整期结束时>当前激活且层数最多的盟约层数+1' },
  },
  bands: { band_mlynar: { bandId: 'band_mlynar', name: '玛恩纳', totalHp: 24, desc: 'm', bondIds: ['kazimierzShip'] } },
  enemies: {},
  config: {
    economy: { income: [0, 4, 5, 6], incomeCap: 12, refreshPrice: 1, leftoverFundsKeptByBands: ['band_mlynar'], poolCopies: { 1: 12, 3: 18 }, mergeCount: 3, rewardOffer: { count: 3, tierOffset: 1, maxTier: 6 } },
    lpCapPerRound: 10,
    dp: { init: 10, perSec: 1, max: 99 },
    hiddenCore: { single: 350, multi: 1200, minTeamLpExclusive: 1, difficulties: ['NORMAL'] },
    bandDraft: { skipsPerPlayer: 1 },
    modes: {
      m1: { type: 'SINGLE', difficulty: 'NORMAL', lastRound: 3, bossRound: 3, hiddenRound: 4, spRounds: [2], combatTimeLimit: { 1: 45, 2: 45, 3: null }, upgradePrices: [5, 8], maxShopLevel: 3, shopSlots: { 1: { chess: 3, item: 1 } } },
    },
  },
};

function state(phase, priv = {}, pub = {}) {
  return { last: { 'm.public': { phase, round: 3, disabledBonds: [], bannedChess: [], ...pub }, 'm.private': priv } };
}

describe('guide', () => {
  it('lists the emotes in a co-op room and reads them by id', () => {
    const coop = { ...state('PREP'), last: { ...state('PREP').last, 'room.state': { mode: 'coop' } } };
    assert.ok(guideIndex(coop, DATA).some((page) => page.id === 'emotes'));
    assert.equal(guideIndex(state('PREP'), DATA).some((page) => page.id === 'emotes'), false);
    const [section] = guideSections(coop, DATA, ['emotes']).sections;
    assert.equal(section.emotes.length, Object.keys(EMOTES).length);
    assert.deepEqual(section.emotes[3], { id: 'autochess_battle_thanks', label: '谢谢' });
    assert.match(section.text.join('\n'), /有含义的 18 个 id。其余 18 个是编号贴图/);
    assert.equal(Object.keys(GAME_EMOTES).length, 36);
    for (const line of section.text) assert.doesNotMatch(line, /不(?!同)|没|无|非|(?<!分)别|勿/, line);
  });

  it('names each emote exactly as the game’s whitelist does', () => {
    assert.deepEqual(Object.entries(EMOTES).filter(([id, label]) => GAME_EMOTES[id] !== label), []);
  });

  it('offers only emotes the game accepts, in the replies and the moments', () => {
    const offered = [...Object.keys(EMOTE_REPLIES), ...Object.values(EMOTE_REPLIES), ...EMOTE_MOMENTS.map(([, id]) => id)];
    assert.deepEqual(offered.filter((id) => !(id in GAME_EMOTES) || !(id in EMOTES)), []);
  });

  it('keeps the emote fixture in step with the game source', { skip: !existsSync(GAME_CONSTANTS) && 'needs the game source (STRONGHOLD_SRC)' }, async () => {
    const { EMOTE_CATALOG } = await import(pathToFileURL(GAME_CONSTANTS));
    assert.deepEqual(GAME_EMOTES, Object.fromEntries(EMOTE_CATALOG.map((emote) => [emote.id, emote.label])));
  });

  it('derives each bond’s stackers from the operators’ traits', () => {
    assert.deepEqual(bondStackers(DATA, 'kazimierzShip').map((s) => [s.name, s.triggers]), [['甲', ['获得时']], ['丙', ['战斗开始时']], ['乙', ['部署时']]]);
    assert.deepEqual(bondStackers(DATA, 'kazimierzShip', new Set(['c_x'])).map((s) => s.name), ['甲', '乙']);
    assert.deepEqual(genericStackers(DATA).map((s) => s.name), ['戊']);
  });

  it('splits a trait at its top-level triggers and keeps a granted trait with its grant', () => {
    assert.deepEqual(traitClauses('<部署时>使已激活的【卡西米尔】层数+1\n<被击倒时>使已激活的【不屈】层数+2').map((c) => c.tags), [['部署时'], ['被击倒时']]);
    assert.deepEqual(traitClauses('<进入休整期时><休整期结束时>使已激活的【远见】层数+4').map((c) => c.tags), [['进入休整期时', '休整期结束时']]);
    const grant = traitClauses('<战斗开始时>使同一行最右边一名干员获得特质“<部署时>使已激活的【卡西米尔】层数+4”');
    assert.equal(grant.length, 1);
    assert.deepEqual(grant[0].tags, ['战斗开始时']);
  });

  it('gives each bond the trigger of its own clause, and sorts out grants, neighbours and payoffs', () => {
    const data = {
      bonds: {
        k: { bondId: 'k', name: '卡西米尔', isCore: true, members: ['c_gravel'] },
        i: { bondId: 'i', name: '不屈', members: ['c_gravel'] },
        m: { bondId: 'm', name: '奇迹', members: ['c_warfarin'] },
      },
      chess: {
        c_gravel: { chessId: 'c_gravel', name: '砾', tier: 2, bonds: ['k', 'i'], garrisonIds: ['g1'] },
        c_warfarin: { chessId: 'c_warfarin', name: '华法琳', tier: 3, bonds: ['m'], garrisonIds: ['g2'] },
        c_star: { chessId: 'c_star', name: '引星棘刺', tier: 4, bonds: ['m'], garrisonIds: ['g3'] },
        c_mlynar: { chessId: 'c_mlynar', name: '玛恩纳', tier: 6, bonds: ['k'], garrisonIds: ['g4'] },
      },
      garrisons: {
        g1: { desc: '<部署时>使已激活的【卡西米尔】层数+1\n<被击倒时>使已激活的【不屈】层数+2' },
        g2: { desc: '<战斗开始时>使身前一格干员获得特质“开启技能时使自身所属已激活盟约层数+1”' },
        g3: { desc: '<休整期结束时>使自身及身前一格干员的已激活盟约分别各层数+4' },
        g4: { desc: '【卡西米尔】每叠加5层，本干员部署后100秒内基础攻击力+10' },
      },
    };
    assert.deepEqual(bondStackers(data, 'k').map((s) => s.triggers), [['部署时']]);
    assert.deepEqual(bondStackers(data, 'i').map((s) => s.triggers), [['被击倒时']]);
    // 华法琳 raises the bonds of the piece in front, not its own; 引星棘刺 raises both
    assert.deepEqual(bondStackers(data, 'm').map((s) => s.name), ['引星棘刺']);
    assert.deepEqual(genericStackers(data).map((s) => s.name), ['华法琳', '引星棘刺']);
    assert.deepEqual(bondScalers(data, 'k').map((s) => s.name), ['玛恩纳']);
  });

  it('lists the tutorial and the bond map during the draft, as a table of contents', () => {
    const closed = { ...DATA, config: { ...DATA.config, modes: { ...DATA.config?.modes, mode_off: { inactiveBondIds: ['kazimierzShip'] } } } };
    const s = state('BAND_DRAFT', {}, { modeId: 'mode_off', disabledBonds: ['kazimierzShip'] });
    const pages = guideIndex(s, closed);
    assert.deepEqual(pages.map((p) => p.id), [...CHAPTERS.map((ch) => ch.id), 'bonds.overview']);
    assert.ok(pages.every((p) => Object.keys(p).join() === 'id,title'));
    const { sections } = guideSections(s, closed, ['bonds.overview']);
    assert.deepEqual(sections[0].bonds.map((b) => b.id), ['egirShip', 'investShip']);
    assert.deepEqual(guideIndex(s, closed, 'bonds').map((p) => p.id), ['bonds.overview', 'bond.egirShip', 'bond.investShip', 'bonds.generic']);
    assert.deepEqual(guideIndex(s, DATA, 'bands').map((p) => p.id), ['band.band_mlynar']);
  });

  const TUTORIAL = CHAPTERS.map((ch) => ch.id);

  it('quotes this mode’s numbers from config.json', () => {
    const { sections } = guideSections(state('BAND_DRAFT', {}, { modeId: 'm1', difficulty: 'NORMAL', lastRound: 3, bossRound: 3, hiddenRound: 4 }), DATA, TUTORIAL);
    const text = (id) => sections.find((s) => s.id === id).text.join('\n');
    assert.match(text('tutorial.flow'), /一局共 3 回合/);
    assert.match(text('tutorial.flow'), /第 2 回合在休整期之前有机变阶段/);
    assert.match(text('tutorial.flow'), /1–2:45/);
    assert.match(text('tutorial.shop'), /依次为 4、5、6/);
    assert.match(text('tutorial.shop'), /me\.funds_after_prep.*reset.*清零.*carry.*带入下一回合.*unknown.*核对规则/);
    assert.match(text('tutorial.shop'), /基础价依次为 5、8，最高 3 级/);
    assert.match(text('tutorial.shop'), /1阶2、2阶3、3阶3/);
    assert.match(text('tutorial.lp'), /层数总和大于 350/);
    // solo: the co-op lines stay out
    assert.doesNotMatch(text('tutorial.flow'), /联防/);
  });

  it('quotes this mode\'s enemy multipliers and the leader\'s pool', () => {
    const bossState = { last: { 'm.public': { modeId: 'mode_x', difficulty: 'HARD', lastRound: 3, bossId: 'boss_x' }, 'room.state': { mode: 'solo' } } };
    const data = {
      ...DATA,
      bosses: { boss_x: { name: '假想敌', bloodPoint: { HARD: 1800000 } } },
      config: { ...DATA.config, modes: { ...DATA.config?.modes, mode_x: { type: 'SINGLE', difficulty: 'HARD', lastRound: 3, enemyScale: { 1: { hp: 1, atk: 1, speed: 1 }, 2: { hp: 1, atk: 1, speed: 1 }, 3: { hp: 2, atk: 1.5, speed: 1 } } } } },
    };
    const [section] = guideSections(bossState, data, ['tutorial.enemies']).sections;
    const text = section.text.join('\n');
    assert.match(text, /生命：1–2:1、3:2/);
    assert.match(text, /假想敌 的血池是 1800000/);
  });

  it('keeps a bond drawn for this match readable, and hides a bond the mode closes', () => {
    const data = { ...DATA, config: { ...DATA.config, modes: { ...DATA.config?.modes, mode_off: { inactiveBondIds: ['kazimierzShip'] } } } };
    const s = state('PREP', {}, { modeId: 'mode_off', disabledBonds: ['egirShip', 'kazimierzShip'], drawnDisabledBonds: ['egirShip'] });
    const { sections, unknown } = guideSections(s, data, ['bond.egirShip', 'bond.kazimierzShip', 'bonds.overview']);
    assert.deepEqual(unknown, ['bond.kazimierzShip']);
    assert.deepEqual(sections.map((x) => x.id), ['bond.egirShip', 'bonds.overview']);
    const overview = sections[1].bonds;
    assert.equal(overview.find((b) => b.id === 'egirShip').partial_pool, true);
    assert.equal(overview.some((b) => b.id === 'kazimierzShip'), false);
  });

  it('serves the method chapters by id', () => {
    const { sections, unknown } = guideSections(state(), DATA, ['method.round', 'method.build', 'method.place', 'method.review']);
    assert.deepEqual(unknown, []);
    assert.equal(sections.length, 4);
    for (const section of sections) assert.ok(section.text.length > 2, section.id);
  });

  it('keeps method chapters general: no operator, band or bond by name', () => {
    const names = [...Object.values(DATA.chess ?? {}), ...Object.values(DATA.bands ?? {}), ...Object.values(DATA.bonds ?? {})].map((r) => r?.name).filter(Boolean);
    for (const ch of CHAPTERS.filter((c) => c.id.startsWith('method.'))) {
      for (const line of ch.lines({})) for (const name of names) assert.ok(!line.includes(name), `${name} in ${ch.id}`);
    }
  });

  it('writes the tutorial as affirmative statements about things in the data', () => {
    const { sections } = guideSections(state('BAND_DRAFT', {}, { modeId: 'm1', difficulty: 'NORMAL' }), DATA, TUTORIAL);
    assert.equal(sections.length, CHAPTERS.length);
    for (const line of sections.flatMap((s) => s.text)) {
      // 不同 (different) and 分别 (each) are not negations; quoted game text is verbatim
      assert.doesNotMatch(line.replace(/“[^”]*”/g, ''), /不(?!同)|没|无(?!需激活)|非|(?<!分)别|勿/, line);
    }
  });

  it('follows what the seat can see during prep', () => {
    const priv = {
      bandId: 'band_mlynar',
      shop: { slots: [{ kind: 'chess', id: 'c_e' }, null] },
      board: [{ kind: 'chess', id: 'c_a' }],
    };
    const ids = guideIndex(state('PREP', priv), DATA).map((p) => p.id);
    assert.deepEqual(ids, ['band.band_mlynar', 'bond.kazimierzShip', 'bond.egirShip', 'bonds.generic']);
    const closed = { ...DATA, config: { ...DATA.config, modes: { ...DATA.config?.modes, mode_off: { inactiveBondIds: ['egirShip'] } } } };
    const off = guideIndex(state('PREP', priv, { modeId: 'mode_off', disabledBonds: ['egirShip'] }), closed).map((p) => p.id);
    assert.ok(!off.includes('bond.egirShip'));
    // a bond drawn for this match stays on the list: it still activates
    const drawn = guideIndex(state('PREP', priv, { disabledBonds: ['egirShip'], drawnDisabledBonds: ['egirShip'] }), DATA).map((p) => p.id);
    assert.ok(drawn.includes('bond.egirShip'));
    const [kaz] = guideSections(state('PREP', priv), DATA, ['bond.kazimierzShip']).sections;
    assert.ok(kaz.mechanics && kaz.count_mode === 'BOARD');
  });

  it('returns what is asked for and marks it read in the next table of contents', () => {
    const guide = createGuide();
    const s = state('PREP', { board: [{ kind: 'chess', id: 'c_e' }] });
    const index = guide(s, DATA);
    assert.equal(index.sections, undefined);
    assert.deepEqual(index.pages.map((p) => p.id), ['bond.egirShip', 'bonds.generic']);
    const got = guide(s, DATA, { ids: ['bond.egirShip', 'tutorial.lp', 'bond.nope', 'rules.nope'] });
    assert.deepEqual(got.sections.map((x) => x.id), ['bond.egirShip', 'tutorial.lp']);
    assert.deepEqual(got.unknown, ['bond.nope', 'rules.nope']);
    assert.deepEqual(guide(s, DATA).pages, [{ id: 'bond.egirShip', title: '盟约：阿戈尔', read: true }, { id: 'bonds.generic', title: '给其他盟约加层的干员' }]);
    // asking again always answers
    assert.deepEqual(guide(s, DATA, { ids: ['bond.egirShip'] }).sections.map((x) => x.id), ['bond.egirShip']);
  });
});

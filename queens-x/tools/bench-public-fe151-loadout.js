'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('../adapter');
const { createAdviser } = require('../belief-adviser');

function face(card) {
  return {
    n: card.n,
    suit: card.suit,
    option: card.option ?? null,
    buffs: (card.buffs || []).slice(),
    effectId: card.effectId ?? null,
    charmLevel: card.charmLevel ?? 0
  };
}

function publicMember(member) {
  return {
    life: member.life,
    maxLife: member.maxLife,
    maxMp: member.maxMp,
    mp: member.mp,
    currentAtk: member.currentAtk,
    originalAtk: member.originalAtk,
    reduceAtkPerCombo: member.reduceAtkPerCombo,
    stunTurn: member.stunTurn,
    handCount: member.hand.cards.length,
    skillIds: member.skillIds.slice(),
    buffs: member.buffState.buffs.map(buff => ({
      id: buff.master?.id ?? buff.id,
      value: buff.value,
      restTurn: buff.restTurn
    })),
    usedSkills: { ...member.usedSkillCountMap }
  };
}

function publicSnapshot(node) {
  const state = node.state;
  const tableKeys = ['payoutTable', 'payoutGrowthTable',
    'enemyPayoutTable', 'enemyPayoutGrowthTable'];
  const memory = [15, 151].includes(state.fieldEffect?.id)
    ? Object.fromEntries(tableKeys.map(key => [key,
      { ...(state.fieldEffect.memory[key] || {}) }]))
    : state.fieldEffect?.id === 14
      ? {
        ruleMap: { ...(state.fieldEffect.memory.ruleMap || {}) },
        carma: state.fieldEffect.memory.carma,
        violationCount: state.fieldEffect.memory.violationCount
      }
      : null;
  return {
    schema: 1,
    game: 'QueensX',
    observation: 'player-visible',
    chapterId: state.chapterId,
    phase: state.phase,
    turn: state.turn,
    result: state.isGameEnd() ? state.isWin() ? 'win' : 'lose' : null,
    player: publicMember(state.player),
    hand: state.player.hand.cards.map(face),
    enemy: publicMember(state.enemy),
    enemyHand: state.fieldEffect?.id === 151 ? state.enemy.hand.cards.map(face) : [],
    board: state.board.cards.map(face),
    deckCount: state.deck.cards.length,
    discardCount: state.discard.cards.length,
    breakConditions: state.enemy.breakConditions.map(condition => ({
      type: condition.type,
      count: condition.count,
      maxCount: condition.maxCount
    })),
    fieldEffectId: state.fieldEffect?.id ?? null,
    fieldEffectSkillId: state.fieldEffect?.skillId ?? null,
    fieldEffectUsedCount: state.fieldEffect?.usedCount ?? 0,
    fieldEffectMemory: memory,
    totalCardCount: state.totalCardCount,
    sendCardCountThisTurn: state.sendCardCountThisTurn,
    focusBreakLevel: state.focusBreakLevel,
    focusBreakUsed: !!state.focusBreakUsed,
    focusBreakSkillIds: state.focusBreakSkillIds.slice(),
    interaction: {
      selectingSkillTarget: !!state.uiState?.selectSkillTarget,
      selectingSkillId: state.uiState?.selectingSkillId ?? null,
      skillUsedCountThisTurn: state.uiState?.skillUsedCountThisTurn ?? 0
    }
  };
}

function findAction(adapter, node, publicAction) {
  return adapter.actions(node).find(action => {
    if (action.kind !== publicAction.kind) return false;
    if (action.kind === 'play') return action.idx === publicAction.handIndex;
    if (action.kind === 'skill' || action.kind === 'fe') {
      if (action.id !== publicAction.id) return false;
      if (!!action.enemyTarget !== !!publicAction.enemyTarget) return false;
      if (action.targetId == null) return publicAction.targetHandIndex == null;
      const targetCards = action.enemyTarget
        ? node.state.enemy.hand.cards : node.state.player.hand.cards;
      return targetCards.findIndex(card => card.id === action.targetId) === publicAction.targetHandIndex;
    }
    if (action.kind === 'focus' || action.kind === 'reward') return action.id === publicAction.id;
    return true;
  });
}

function run(seed, skills, {
  chapterId = 1506, worlds, adviserSeed, maxActions, transitionBudget = Infinity,
  adviserOptions
}) {
  const started = Date.now();
  const adapter = createAdapter({ seed, life: 50, skills });
  const recommend = createAdviser();
  let node = adapter.initial(chapterId);
  const startSnapshot = publicSnapshot(node);
  const startHash = crypto.createHash('sha256')
    .update(JSON.stringify(startSnapshot)).digest('hex');
  let actions = 0;
  let adviserTransitionEvaluations = 0;
  const trace = [];
  while (!node.state.isGameEnd() && actions < maxActions) {
    const observation = publicSnapshot(node);
    const recommendation = recommend(observation, {
      worlds,
      seed: adviserSeed,
      immediateViolationVeto: true,
      missedStopVeto: true,
      ...adviserOptions
    });
    const nextTransitionEvaluations = Number(recommendation.transitionEvaluations || 0);
    if (adviserTransitionEvaluations + nextTransitionEvaluations > transitionBudget) {
      return {
        result: 'SEARCH_BUDGET_LIMIT',
        startHash,
        actions,
        adviserTransitionEvaluations,
        attemptedTransitionEvaluations: nextTransitionEvaluations,
        elapsedMs: Date.now() - started,
        trace
      };
    }
    adviserTransitionEvaluations += nextTransitionEvaluations;
    if (!recommendation.action) {
      return {
        result: 'POLICY_ABSTAIN',
        reason: recommendation.reason,
        startHash,
        actions,
        adviserTransitionEvaluations,
        elapsedMs: Date.now() - started,
        trace
      };
    }
    const action = findAction(adapter, node, recommendation.action);
    if (!action) {
      throw new Error(`No legal action matches public recommendation: ${JSON.stringify(recommendation.action)}`);
    }
    const before = {
      turn: node.state.turn,
      life: node.state.player.life,
      objective: node.state.enemy.breakConditions[0]?.count ?? 0,
      hand: observation.hand.map(card => `${card.n}${card.suit}`),
      enemyHand: observation.enemyHand.map(card => `${card.n}${card.suit}`)
    };
    node = adapter.apply(node, action);
    actions++;
    trace.push({
      actionNumber: actions,
      description: recommendation.description,
      before,
      after: {
        turn: node.state.turn,
        phase: node.state.phase,
        life: node.state.player.life,
        objective: node.state.enemy.breakConditions[0]?.count ?? 0,
        result: node.state.isGameEnd() ? node.state.isWin() ? 'WIN' : 'LOSE' : null
      }
    });
  }
  return {
    result: node.state.isGameEnd() ? node.state.isWin() ? 'WIN' : 'LOSE' : 'ACTION_LIMIT',
    startHash,
    actions,
    adviserTransitionEvaluations,
    finalLife: node.state.player.life,
    finalObjective: node.state.enemy.breakConditions[0]?.count ?? 0,
    turns: node.state.turn,
    elapsedMs: Date.now() - started,
    trace
  };
}

function parseList(value, fallback) {
  if (value == null || value.trim() === '') return fallback;
  return value.split(',').map(part => Number(part.trim())).filter(Number.isFinite);
}

function sourceHashes() {
  const files = {
    adapter: path.join(__dirname, '..', 'adapter.js'),
    adviser: path.join(__dirname, '..', 'belief-adviser.js'),
    engine: path.join(__dirname, '..', 'engine.js'),
    bridge: path.join(__dirname, '..', 'bridge.js'),
    bundle: path.join(__dirname, '..', 'upstream/out/renderer/assets/index-D0Mq3l6q.js'),
    benchmark: __filename
  };
  return Object.fromEntries(Object.entries(files).map(([name, file]) =>
    [name, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')]));
}

function main() {
  const seeds = parseList(process.env.QX_PUBLIC_LOADOUT_SEEDS, [1, 2, 3, 4, 5, 6]);
  const chapters = parseList(process.env.QX_PUBLIC_LOADOUT_CHAPTERS, [1503, 1504, 1505, 1506]);
  const worlds = Number(process.env.QX_PUBLIC_LOADOUT_WORLDS || 8);
  const adviserSeed = Number(process.env.QX_PUBLIC_LOADOUT_ADVISER_SEED || 0x51a770);
  const maxActions = Number(process.env.QX_PUBLIC_LOADOUT_MAX_ACTIONS || 400);
  const transitionBudget = Number(process.env.QX_PUBLIC_LOADOUT_TRANSITION_BUDGET || 120000);
  const pokerAware = process.env.QX_PUBLIC_LOADOUT_POKER_AWARE === 'true';
  const pokerObjectiveFirst = process.env.QX_PUBLIC_LOADOUT_POKER_OBJECTIVE === 'true';
  const loadouts = {
    current: [501, 101, 104, 110],
    pokerDraw: [101, 102, 104, 110],
    library: [101, 102, 104, 110],
    flameDraw: [101, 104, 110, 203],
    fairQuintet: [101, 104, 514, 515],
    quintetOverflow: [101, 104, 512, 515],
    doubleQuintet: [101, 104, 512, 514],
    pokerHybrid: [101, 102, 104, 203],
    currentPlusImmortal: [501, 101, 104, 513],
    saved: [501, 203, 301, 305],
    drawEngine: [501, 101, 102, 104],
    fairQuintet: [101, 104, 514, 515],
    immortalDrawNoSpecs: [101, 513, 514, 515],
    immortalNoSqueeze: [501, 513, 514, 515],
    immortalCandidate: [510, 513, 514, 515]
  };
  const selectedLoadoutNames = process.env.QX_PUBLIC_LOADOUT_SET
    ? process.env.QX_PUBLIC_LOADOUT_SET.split(',').map(name => name.trim()).filter(Boolean)
    : Object.keys(loadouts);
  for (const name of selectedLoadoutNames) {
    if (!loadouts[name]) throw new Error(`Unknown public loadout ${name}`);
  }
  const adviserOptions = pokerAware ? {
    fe151ObjectiveFirst: pokerObjectiveFirst,
    fe151MarginFirst: !pokerObjectiveFirst,
    fe151Horizon: 12,
    fe151LifeSlack: 12,
    fe151SequenceSearch: true,
    fe151SequenceDepth: 12,
    fe151SequenceBeam: 2,
    fe151SequenceBudget: 2048,
    fe151PositiveMarginVeto: true
  } : {};
  const config = { worlds, adviserSeed, maxActions, transitionBudget, adviserOptions };
  const master = createAdapter({ seed: 1 }).engine.md;
  const loadoutNames = Object.fromEntries(selectedLoadoutNames.map(name => [name,
    loadouts[name].map(id => {
      const skill = master.get('skills', id);
      return {
        id,
        name: skill?.['name-zh_cn'] || skill?.['name-en_us'] || skill?.name || `skill ${id}`
      };
    })]));
  const sourceSha256 = sourceHashes();
  console.log(JSON.stringify({
    type: 'run-start',
    chapters,
    seeds,
    worlds,
    adviserSeed,
    maxActions,
    transitionBudget,
    pokerAware,
    pokerObjectiveFirst,
    adviserOptions,
    loadouts: Object.fromEntries(selectedLoadoutNames.map(name => [name, loadouts[name]])),
    loadoutNames,
    policy: 'public-observation-only; ordered deck and engine RNG omitted',
    fe151Posterior: 'visible enemy hand; uniform hidden deck/discard partition; enemy hand selection history unconditioned',
    sourceSha256
  }));

  const pairs = [];
  for (const chapterId of chapters) {
    for (const seed of seeds) {
      const results = Object.fromEntries(selectedLoadoutNames.map(name =>
        [name, run(seed, loadouts[name], { ...config, chapterId })]));
      pairs.push({ chapterId, seed, results });
      console.log(JSON.stringify({
        type: 'pair',
        chapterId,
        seed,
        results: Object.fromEntries(selectedLoadoutNames.map(name => [name, {
          startHash: results[name].startHash,
          result: results[name].result,
          actions: results[name].actions,
          adviserTransitionEvaluations: results[name].adviserTransitionEvaluations,
          finalLife: results[name].finalLife,
          finalObjective: results[name].finalObjective,
          turns: results[name].turns,
          elapsedMs: results[name].elapsedMs
        }]))
      }));
    }
  }
  console.log(JSON.stringify({
    type: 'summary',
    chapters,
    worlds,
    adviserSeed,
    transitionBudget,
    pokerAware,
    pokerObjectiveFirst,
    adviserOptions,
    loadouts: Object.fromEntries(selectedLoadoutNames.map(name => [name, loadouts[name]])),
    loadoutNames,
    summary: Object.fromEntries(selectedLoadoutNames.map(name => {
      const results = pairs.map(pair => pair.results[name]);
      return [name, {
        games: results.length,
        wins: results.filter(result => result.result === 'WIN').length,
        losses: results.filter(result => result.result === 'LOSE').length,
        actions: results.reduce((sum, result) => sum + result.actions, 0),
        adviserTransitionEvaluations: results.reduce((sum, result) =>
          sum + result.adviserTransitionEvaluations, 0),
        finalLifeSum: results.reduce((sum, result) => sum + Number(result.finalLife ?? 0), 0),
        finalObjectiveSum: results.reduce((sum, result) => sum + Number(result.finalObjective ?? 0), 0),
        elapsedMs: results.reduce((sum, result) => sum + result.elapsedMs, 0)
      }];
    }))
  }));
}

if (require.main === module) main();
module.exports = { publicSnapshot, run, findAction };

'use strict';

const assert = require('node:assert/strict');
const { createAdapter, cloneGraph } = require('./adapter');
const {
  recommend, createAdviser, buildPublicRoot, knownInitialPool, chooseByImmediateViolationRisk,
  applyFe151PositiveMarginVeto, getShowdownMargin, canReachSharedLegalStop
} = require('./belief-adviser');

function face(card) {
  return {
    n: card.n,
    suit: card.suit,
    option: card.option,
    buffs: card.buffs.slice(),
    effectId: card.effectId,
    charmLevel: card.charmLevel
  };
}

function member(value) {
  return {
    life: value.life,
    maxLife: value.maxLife,
    maxMp: value.maxMp,
    mp: value.mp,
    currentAtk: value.currentAtk,
    originalAtk: value.originalAtk,
    reduceAtkPerCombo: value.reduceAtkPerCombo,
    stunTurn: value.stunTurn,
    handCount: value.hand.cards.length,
    skillIds: value.skillIds.slice(),
    buffs: value.buffState.buffs.map(buff => ({
      id: buff.id,
      value: buff.value,
      restTurn: buff.restTurn
    })),
    usedSkills: { ...value.usedSkillCountMap }
  };
}

function publicSnapshotFromNode(node) {
  const state = node.state;
  return {
    schema: 1,
    game: 'QueensX',
    observation: 'player-visible',
    capturedAt: 'fixture',
    chapterId: state.chapterId,
    phase: state.phase,
    turn: state.turn,
    result: state.isGameEnd() ? state.isWin() ? 'win' : 'lose' : null,
    player: member(state.player),
    hand: state.player.hand.cards.map(face),
    enemy: member(state.enemy),
    enemyHand: state.fieldEffect?.id === 151 ? state.enemy.hand.cards.map(face) : [],
    board: state.board.cards.map(face),
    deckCount: state.deck.cards.length,
    discardCount: state.discard.cards.length,
    breakConditions: state.enemy.breakConditions.map(condition => ({
      type: condition.type,
      count: condition.count,
      maxCount: condition.maxCount
    })),
    fieldEffectId: state.fieldEffect.id,
    fieldEffectSkillId: state.fieldEffect.skillId,
    fieldEffectUsedCount: state.fieldEffect.usedCount,
    fieldEffectMemory: state.fieldEffect.id === 14 ? {
      ruleMap: { ...state.fieldEffect.memory.ruleMap },
      carma: state.fieldEffect.memory.carma,
      violationCount: state.fieldEffect.memory.violationCount
    } : {
      payoutTable: { ...state.fieldEffect.memory.payoutTable },
      payoutGrowthTable: { ...state.fieldEffect.memory.payoutGrowthTable },
      enemyPayoutTable: { ...state.fieldEffect.memory.enemyPayoutTable },
      enemyPayoutGrowthTable: { ...state.fieldEffect.memory.enemyPayoutGrowthTable }
    },
    totalCardCount: state.totalCardCount,
    sendCardCountThisTurn: state.sendCardCountThisTurn,
    focusBreakLevel: state.focusBreakLevel,
    focusBreakUsed: state.focusBreakUsed,
    focusBreakSkillIds: state.focusBreakSkillIds.slice(),
    interaction: {
      selectingSkillTarget: false,
      selectingSkillId: null,
      skillUsedCountThisTurn: 0
    }
  };
}

const adapter = createAdapter({ seed: 7, life: 50, skills: [501, 101, 104, 110] });
const node = adapter.initial(1401);
const state = node.state;
const allCards = [...state.player.hand.cards, ...state.deck.cards];
const hand = [];
for (const [n, suit, option] of [[0, 'u', 'square'], [0, 'u', 'square'], [6, 'h', null], [7, 'd', null]]) {
  const index = allCards.findIndex(card => card.n === n && card.suit === suit && card.option === option);
  assert.notEqual(index, -1);
  hand.push(face(allCards.splice(index, 1)[0]));
}

state.turn = 3;
state.totalCardCount = 9;
state.player.life = 15;
state.player.mp = 14;
state.player.usedSkillCountMap = { 101: 1 };
state.enemy.mp = 9;
state.enemy.currentAtk = 70;
state.enemy.breakConditions.forEach((condition, index) => { condition.count = index === 0 ? 3 : 12; });
state.fieldEffect.memory.carma = 40;
state.fieldEffect.memory.violationCount = 2;

const snapshot = {
  schema: 1,
  game: 'QueensX',
  observation: 'player-visible',
  capturedAt: 'fixture',
  chapterId: 1401,
  phase: 'player_select',
  turn: 3,
  result: null,
  player: member(state.player),
  hand,
  enemy: member(state.enemy),
  board: [],
  deckCount: 36,
  discardCount: 0,
  breakConditions: state.enemy.breakConditions.map(condition => ({
    type: condition.type,
    count: condition.count,
    maxCount: condition.maxCount
  })),
  fieldEffectId: 14,
  fieldEffectSkillId: 703,
  fieldEffectUsedCount: 0,
  fieldEffectMemory: {
    ruleMap: { ...state.fieldEffect.memory.ruleMap },
    carma: 40,
    violationCount: 2
  },
  totalCardCount: 9,
  sendCardCountThisTurn: 0,
  focusBreakLevel: 0,
  focusBreakUsed: false,
  focusBreakSkillIds: [805, 803, 804],
  interaction: {
    selectingSkillTarget: false,
    selectingSkillId: null,
    skillUsedCountThisTurn: 0
  }
};

const result = recommend(snapshot, { worlds: 8, seed: 0x51a770 });
assert.ok(result.action);
assert.equal(result.action.kind, 'play');
assert.ok(Number.isInteger(result.action.handIndex));
assert.equal(result.worlds, 8);
assert.equal(result.alternatives.some(row => row.action.kind === 'fe' && row.action.id === 703), false,
  'FE14 Through Eyes is a hint-only skill and must not consume MP in the solver policy');
assert.match(result.posterior, /public history is incomplete/);
assert.equal(Object.hasOwn(result.action, 'cardId'), false);
assert.equal(Object.hasOwn(result.action, 'id'), false);
assert.deepEqual(recommend({ ...snapshot, capturedAt: 'changed' },
  { worlds: 8, seed: 0x51a770 }).action, result.action);

const riskCandidates = [
  { name: 'risky-high-score', score: { wins: 1 }, immediateViolationDeltas: [0, 1] },
  { name: 'safe-lower-score', score: { wins: 0 }, immediateViolationDeltas: [0, 0] }
];
const guardedChoice = chooseByImmediateViolationRisk(riskCandidates, true);
assert.equal(guardedChoice.selected.name, 'safe-lower-score');
assert.equal(guardedChoice.applied, true);
assert.equal(guardedChoice.vetoed, 1);
const pokerProgressChoice = chooseByImmediateViolationRisk([
  { name: 'survival-only', score: {
    wins: 0, losses: 0, minObjectives: 300, meanObjectives: 300, minLife: 40
  }, immediateViolationDeltas: [0, 0] },
  { name: 'showdown-progress', score: {
    wins: 0, losses: 0, minObjectives: 280, meanObjectives: 290, minLife: 32
  }, immediateViolationDeltas: [0, 0] }
], false, { prioritizePokerObjective: true });
assert.equal(pokerProgressChoice.selected.name, 'showdown-progress',
  'FE151 should prefer public objective progress after filtering terminal losses');
const pokerExpectedProgressChoice = chooseByImmediateViolationRisk([
  { name: 'single-lucky-world', score: {
    wins: 0, losses: 0, minObjectives: 100, meanObjectives: 298, minLife: 35
  }, immediateViolationDeltas: [0] },
  { name: 'repeatable-progress', score: {
    wins: 0, losses: 0, minObjectives: 280, meanObjectives: 290, minLife: 32
  }, immediateViolationDeltas: [0] }
], false, { prioritizePokerObjective: true });
assert.equal(pokerExpectedProgressChoice.selected.name, 'repeatable-progress',
  'FE151 should rank expected progress before a single extreme particle');
const pokerLifeGateChoice = chooseByImmediateViolationRisk([
  { name: 'unsafe-progress', score: {
    wins: 0, losses: 0, minObjectives: 250, meanObjectives: 270, minLife: 20
  }, immediateViolationDeltas: [0] },
  { name: 'safe-progress', score: {
    wins: 0, losses: 0, minObjectives: 280, meanObjectives: 290, minLife: 35
  }, immediateViolationDeltas: [0] },
  { name: 'safest', score: {
    wins: 0, losses: 0, minObjectives: 300, meanObjectives: 300, minLife: 40
  }, immediateViolationDeltas: [0] }
], false, { prioritizePokerObjective: true, pokerLifeSlack: 8 });
assert.equal(pokerLifeGateChoice.selected.name, 'safe-progress');
assert.equal(pokerLifeGateChoice.pokerLifeGateApplied, true,
  'A progress route outside the survival slack must be excluded');
const pokerLossGateChoice = chooseByImmediateViolationRisk([
  { name: 'progress-but-loses', score: {
    wins: 0, losses: 1, minObjectives: 250, meanObjectives: 270, minLife: -10
  }, immediateViolationDeltas: [0] },
  { name: 'survives', score: {
    wins: 0, losses: 0, minObjectives: 300, meanObjectives: 300, minLife: 20
  }, immediateViolationDeltas: [0] }
], false, { prioritizePokerObjective: true });
assert.equal(pokerLossGateChoice.selected.name, 'survives',
  'FE151 objective ordering must still reject predicted terminal losses first');
const pokerMarginChoice = chooseByImmediateViolationRisk([
  { name: 'more-objective-progress', score: {
    wins: 0, losses: 0, meanPokerMargin: -270, q25PokerMargin: -280,
    minPokerMargin: -290, minLife: 20
  }, immediateViolationDeltas: [0] },
  { name: 'balanced-resource', score: {
    wins: 0, losses: 0, meanPokerMargin: -250, q25PokerMargin: -260,
    minPokerMargin: -270, minLife: 32
  }, immediateViolationDeltas: [0] }
], false, { prioritizePokerMargin: true, pokerLifeSlack: 12 });
assert.equal(pokerMarginChoice.selected.name, 'balanced-resource',
  'FE151 margin ranking should price life lost and objective progress on the same scale');
const positiveMarginVeto = applyFe151PositiveMarginVeto([
  { action: { kind: 'endTurn' }, score: { meanPokerMargin: -10, minLife: 30 } },
  { action: { kind: 'play' }, score: { meanPokerMargin: 8, minLife: 25 } }
], 8);
assert.equal(positiveMarginVeto.applied, true);
assert.equal(positiveMarginVeto.rows.length, 1);
const noPositiveMarginVeto = applyFe151PositiveMarginVeto([
  { action: { kind: 'endTurn' }, score: { meanPokerMargin: -10, minLife: 30 } },
  { action: { kind: 'play' }, score: { meanPokerMargin: -2, minPokerMargin: -8, minLife: 25 } }
], 8);
assert.equal(noPositiveMarginVeto.applied, false,
  'Negative alternatives must leave the original end-turn available');
const mixedWorldMarginVeto = applyFe151PositiveMarginVeto([
  { action: { kind: 'endTurn' }, score: { meanPokerMargin: -10, minPokerMargin: -30, minLife: 30 } },
  { action: { kind: 'play' }, score: { meanPokerMargin: 12, minPokerMargin: -3, minLife: 28 } }
], 8, { requireAllWorldsPositive: true });
assert.equal(mixedWorldMarginVeto.applied, false,
  'Positive mean margin must not veto when any public particle still loses the showdown');
const allWorldMarginVeto = applyFe151PositiveMarginVeto([
  { action: { kind: 'endTurn' }, score: { meanPokerMargin: -10, minPokerMargin: -30, minLife: 30 } },
  { action: { kind: 'play' }, score: { meanPokerMargin: 12, minPokerMargin: 2, minLife: 28 } }
], 8, { requireAllWorldsPositive: true });
assert.equal(allWorldMarginVeto.applied, true);
const fallbackChoice = chooseByImmediateViolationRisk([
  { name: 'risky', score: { wins: 1 }, immediateViolationDeltas: [1, 0] },
  { name: 'also-risky', score: { wins: 0 }, immediateViolationDeltas: [0, 2] }
], true);
assert.equal(fallbackChoice.selected.name, 'risky',
  'The veto must fall back to the existing ranking when no all-world safe action exists');
assert.equal(fallbackChoice.applied, false);

const guarded = new Proxy(snapshot, {
  get(target, key, receiver) {
    if (['deck', 'rng', 'enemyHandCards', 'cardIds'].includes(key)) {
      throw new Error(`Hidden-state access: ${String(key)}`);
    }
    return Reflect.get(target, key, receiver);
  }
});
assert.deepEqual(recommend(guarded, { worlds: 8, seed: 0x51a770 }).action, result.action);

const otherSamples = recommend(snapshot, { worlds: 8, seed: 0x13579 });
assert.ok(otherSamples.action);
assert.equal(Object.hasOwn(otherSamples.action, 'cardId'), false);
const protectedResult = recommend(snapshot, { worlds: 8, seed: 0x51a770, immediateViolationVeto: true });
assert.ok(protectedResult.action);
assert.equal(protectedResult.immediateViolationVeto.enabled, true);

function makeRule6Node(boardCards, handCards, chapterId = 1404) {
  const fe14Adapter = createAdapter({ seed: chapterId, life: 50, skills: [501, 101, 104, 110] });
  const fe14Node = fe14Adapter.initial(chapterId);
  const pool = [...fe14Node.state.player.hand.cards, ...fe14Node.state.deck.cards];
  const take = ([n, suit, option = null]) => {
    const index = pool.findIndex(card => card.n === n && card.suit === suit &&
      (card.option ?? null) === option);
    assert.notEqual(index, -1, `Missing fixture card ${n}${suit}`);
    return pool.splice(index, 1)[0];
  };
  fe14Node.state.board.cards = boardCards.map(take);
  fe14Node.state.player.hand.cards = handCards.map(take);
  fe14Node.state.deck.cards = pool;
  fe14Node.state.turn = 2;
  fe14Node.state.player.mp = 0;
  fe14Node.state.fieldEffect.memory.carma = 0;
  fe14Node.state.fieldEffect.memory.violationCount = 0;
  return { adapter: fe14Adapter, node: fe14Node };
}

const reachableStop = makeRule6Node(
  [[1, 'c'], [2, 's'], [3, 'd']],
  [[4, 'h']]
);
const shuffledStopWorld = cloneGraph(reachableStop.node);
shuffledStopWorld.state.deck.cards.reverse();
shuffledStopWorld.rng = (shuffledStopWorld.rng ^ 0x55aa55aa) >>> 0 || 1;
assert.equal(canReachSharedLegalStop(reachableStop.adapter,
  [reachableStop.node, shuffledStopWorld]), true,
  'The same public play must reach a legal FE14 stop in every sampled hidden order');
const reachableStopResult = recommend(publicSnapshotFromNode(reachableStop.node),
  { worlds: 8, seed: 0x51a770, immediateViolationVeto: true, missedStopVeto: true });
assert.equal(reachableStopResult.missedStopVeto.applied, true);
assert.equal(reachableStopResult.alternatives
  .find(row => row.action.kind === 'endTurn')?.vetoedMissedStop, true,
  'Ending before a shared zero-violation combo-4 route must be removed');

const equalCostStop = makeRule6Node(
  [[1, 'c'], [2, 's'], [7, 'h']],
  [[6, 'h']]
);
assert.equal(canReachSharedLegalStop(equalCostStop.adapter, [equalCostStop.node]), false,
  'A route that incurs one violation is not zero-violation reachable');
assert.equal(canReachSharedLegalStop(equalCostStop.adapter, [equalCostStop.node],
  { violationBudgets: [1] }), true,
  'A public route may spend the same single violation as ending early');
const equalCostResult = recommend(publicSnapshotFromNode(equalCostStop.node),
  { worlds: 8, seed: 0x51a770, immediateViolationVeto: true, missedStopVeto: true });
assert.equal(equalCostResult.missedStopVeto.applied, true,
  'Equal-cost card violation followed by a legal stop should beat the early end-turn');
assert.equal(equalCostResult.alternatives
  .find(row => row.action.kind === 'endTurn')?.vetoedMissedStop, true);

const forcedStop = makeRule6Node([[3, 'd']], [[2, 'c']]);
assert.equal(canReachSharedLegalStop(forcedStop.adapter, [forcedStop.node]), false,
  'A publicly forced end must not be labelled a missed stop');
const forcedStopResult = recommend(publicSnapshotFromNode(forcedStop.node),
  { worlds: 8, seed: 0x51a770, immediateViolationVeto: true, missedStopVeto: true });
assert.equal(forcedStopResult.action.kind, 'endTurn');
assert.equal(forcedStopResult.missedStopVeto.applied, false,
  'The guard must preserve the original action when no safe shared route exists');

const violationGoal = makeRule6Node([[4, 's'], [5, 's']],
  [[6, 's'], [2, 'c'], [7, 'd']], 1406);
violationGoal.node.state.turn = 2;
const violationGoalSnapshot = publicSnapshotFromNode(violationGoal.node);
const violationGoalResult = recommend(violationGoalSnapshot,
  { worlds: 8, seed: 0x51a770, immediateViolationVeto: true, missedStopVeto: true });
assert.equal(violationGoalResult.objectiveSelection, 'sephyRuleViolation-survival-then-progress');
assert.equal(violationGoalResult.immediateViolationVeto.enabled, false,
  'FE14 violations are the explicit objective in chapter 1406');
assert.equal(violationGoalResult.missedStopVeto.enabled, false,
  'The legal-stop veto must not suppress the chapter 1406 violation objective');
const violationGoalAction = violationGoalResult.action;
assert.equal(violationGoalAction.kind, 'play');
assert.equal(violationGoalAction.handIndex, 0,
  'The public 6s play is the only legal send that advances the sephy violation objective');
const violationGoalCandidate = violationGoalResult.alternatives.find(row =>
  actionKeyForTest(row.action) === actionKeyForTest(violationGoalAction));
assert.ok(violationGoalCandidate);
assert.ok(violationGoalCandidate.immediateViolationDeltas.every(delta => delta === 1));
assert.ok(violationGoalCandidate.score.meanViolationObjectiveRemaining <
  violationGoalResult.alternatives.find(row => row.action.kind === 'endTurn').score.meanViolationObjectiveRemaining,
  'Intentional violation progress must outrank avoiding the objective it is supposed to complete');

const noMinorViolationSnapshot = {
  ...snapshot,
  chapterId: 1402,
  turn: 1,
  hand: [snapshot.hand[0], snapshot.hand[1], snapshot.hand[2]],
  board: [snapshot.hand[3]],
  player: { ...snapshot.player, handCount: 3 },
  fieldEffectMemory: {
    ...snapshot.fieldEffectMemory,
    ruleMap: { ...snapshot.fieldEffectMemory.ruleMap, mp50: true }
  },
  totalCardCount: 1,
  sendCardCountThisTurn: 1
};
const noMinorBase = recommend(noMinorViolationSnapshot, { worlds: 8, seed: 0x51a770 });
const noMinorProtected = recommend(noMinorViolationSnapshot,
  { worlds: 8, seed: 0x51a770, immediateViolationVeto: true });
const lowerCard = noMinorBase.alternatives.find(row =>
  row.description.includes('6h') && row.action.kind === 'play');
assert.ok(lowerCard);
assert.ok(lowerCard.immediateViolationDeltas.every(delta => delta === 1),
  'The lower card should trigger the visible FE14 rule in every synthetic world');
assert.equal(noMinorProtected.immediateViolationVeto.applied, true);
assert.ok(noMinorProtected.immediateViolationVeto.rejectedRootActions > 0);
const protectedRoot = noMinorProtected.alternatives.find(row =>
  actionKeyForTest(row.action) === actionKeyForTest(noMinorProtected.action));
assert.ok(protectedRoot);
assert.ok(protectedRoot.immediateViolationDeltas.every(delta => delta <= 0),
  'When an all-world zero-violation action exists, the veto selects from that set');

const publicMidTurn = {
  ...snapshot,
  hand: snapshot.hand.slice(1),
  board: [snapshot.hand[0]],
  player: { ...snapshot.player, handCount: 3 },
  breakConditions: snapshot.breakConditions.map((condition, index) => ({
    ...condition, count: index === 0 ? 2 : 12
  })),
  totalCardCount: 10,
  sendCardCountThisTurn: 1
};
const midTurnRecommendation = recommend(publicMidTurn, { worlds: 8, seed: 0x51a770 });
assert.ok(midTurnRecommendation.action, 'Visible board cards must be incorporated into the rule-known pool');

const afterObjective = {
  ...publicMidTurn,
  hand: publicMidTurn.hand.slice(1),
  board: [...publicMidTurn.board, publicMidTurn.hand[0]],
  player: { ...snapshot.player, handCount: 2 },
  breakConditions: snapshot.breakConditions.slice(1),
  totalCardCount: 11,
  sendCardCountThisTurn: 2
};
const nextObjectiveRecommendation = recommend(afterObjective, { worlds: 8, seed: 0x51a770 });
assert.ok(nextObjectiveRecommendation.action,
  'Completed public objectives must be removed before rebuilding the next decision');

const quintetAdapter = createAdapter({
  seed: 23, life: 50, skills: [501, 101, 104, 515]
});
const quintetNode = quintetAdapter.initial(1506);
quintetNode.state.player.hand.addMany(['s', 'd', 'c', 'h', 'x'].map(suit =>
  new quintetAdapter.engine.X.Card(1, suit)));
quintetNode.state.player.usedSkillCountMap = { 515: 1 };
const quintetSnapshot = publicSnapshotFromNode(quintetNode);
assert.equal(quintetSnapshot.deckCount + quintetSnapshot.hand.length +
  quintetSnapshot.board.length + quintetSnapshot.enemyHand.length +
  quintetSnapshot.discardCount, 45);
const quintetRecommendation = recommend(quintetSnapshot, { worlds: 8, seed: 0x51a770 });
assert.ok(quintetRecommendation.action,
  'FE151 public reconstruction must include the five visible Quintet-generated cards');
const guardedQuintetSnapshot = new Proxy(quintetSnapshot, {
  get(target, key, receiver) {
    if (['deck', 'rng', 'enemyHandCards', 'cardIds', 'pokerState', 'plannedCardIds'].includes(key)) {
      throw new Error(`Hidden-state access: ${String(key)}`);
    }
    return Reflect.get(target, key, receiver);
  }
});
assert.deepEqual(recommend(guardedQuintetSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  quintetRecommendation.action,
  'Quintet reconstruction must still use only the public snapshot');
assert.throws(() => recommend({
  ...quintetSnapshot,
  player: { ...quintetSnapshot.player, usedSkills: {} }
}, { worlds: 8 }), /card zones|card counts|pool|Quintet history/i,
  'An unexplained extra card must not be silently absorbed into the public model');
const squareAdapter = createAdapter({
  seed: 27, life: 50, skills: [101, 104, 105]
});
const squareNode = squareAdapter.initial(1506);
squareNode.state.player.hand.add(new squareAdapter.engine.X.Card(0, 'u', 'square'));
squareNode.state.player.usedSkillCountMap = { 105: 1 };
const squareSnapshot = publicSnapshotFromNode(squareNode);
const squareRoot = buildPublicRoot(squareAdapter, squareSnapshot,
  knownInitialPool(squareAdapter, squareSnapshot.chapterId));
assert.equal(squareRoot.state.player.hand.cards.filter(card => card.option === 'square').length,
  squareSnapshot.hand.filter(card => card.option === 'square').length);
assert.ok(recommend(squareSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  'The public one-square skill must reconstruct its known generated card');
assert.throws(() => recommend({
  ...squareSnapshot,
  player: { ...squareSnapshot.player, usedSkills: {} }
}, { worlds: 8 }), /card zones|card counts|pool|Square history/i,
  'An unexplained generated square must not be absorbed into the public model');
const guardedSquareSnapshot = new Proxy(squareSnapshot, {
  get(target, key, receiver) {
    if (['deck', 'rng', 'cardIds', 'plannedCardIds'].includes(key)) {
      throw new Error(`Hidden-state access: ${String(key)}`);
    }
    return Reflect.get(target, key, receiver);
  }
});
assert.ok(recommend(guardedSquareSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  'Square reconstruction must use only public state');
const petitMagicAdapter = createAdapter({
  seed: 28, life: 50, skills: [101, 104, 609]
});
const petitMagicNode = petitMagicAdapter.initial(1506);
petitMagicNode.state.player.hand.add(new petitMagicAdapter.engine.X.Card(0, 'u', 'square'));
petitMagicNode.state.player.usedSkillCountMap = { 609: 1 };
const petitMagicSnapshot = publicSnapshotFromNode(petitMagicNode);
assert.ok(recommend(petitMagicSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  'Petit Magic must reconstruct its fixed public square and preserve drawn cards');
assert.throws(() => recommend({
  ...petitMagicSnapshot,
  player: { ...petitMagicSnapshot.player, usedSkills: {} }
}, { worlds: 8 }), /card zones|card counts|pool|Petit Magic history/i,
  'An unexplained Petit Magic square must not be absorbed into the public model');
const fe14QuintetAdapter = createAdapter({
  seed: 29, life: 50, skills: [501, 101, 104, 515]
});
const fe14QuintetNode = fe14QuintetAdapter.initial(1406);
fe14QuintetNode.state.player.hand.addMany(['s', 'd', 'c', 'h', 'x'].map(suit =>
  new fe14QuintetAdapter.engine.X.Card(1, suit)));
fe14QuintetNode.state.player.usedSkillCountMap = { 515: 1 };
const fe14QuintetSnapshot = publicSnapshotFromNode(fe14QuintetNode);
assert.equal(fe14QuintetSnapshot.fieldEffectId, 14);
assert.ok(recommend(fe14QuintetSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  'FE14 public reconstruction must also account for visible Quintet-generated cards');
const fe14SquareAdapter = createAdapter({
  seed: 30, life: 50, skills: [101, 104, 105]
});
const fe14SquareNode = fe14SquareAdapter.initial(1406);
fe14SquareNode.state.player.hand.add(new fe14SquareAdapter.engine.X.Card(0, 'u', 'square'));
fe14SquareNode.state.player.usedSkillCountMap = { 105: 1 };
const fe14SquareSnapshot = publicSnapshotFromNode(fe14SquareNode);
assert.equal(fe14SquareSnapshot.fieldEffectId, 14);
assert.ok(recommend(fe14SquareSnapshot, { worlds: 8, seed: 0x51a770 }).action,
  'FE14 public reconstruction must also account for the known square skill');

const chapter1402 = {
  ...snapshot,
  chapterId: 1402,
  fieldEffectMemory: {
    ...snapshot.fieldEffectMemory,
    ruleMap: { ...snapshot.fieldEffectMemory.ruleMap, mp50: true }
  }
};
assert.ok(recommend(chapter1402, { worlds: 8 }).action,
  'Adjacent FE14 chapter rules should be reconstructed from their public chapter setup');
const pokerAdapter = createAdapter({ seed: 19, life: 50, skills: [501, 101, 104, 110] });
const { publicSnapshot: benchmarkSnapshot } = require('./tools/bench-public-fe151-loadout');
for (const chapter of [1501, 1502]) {
  const opening = pokerAdapter.initial(chapter);
  const visible = benchmarkSnapshot(opening);
  assert.deepEqual(visible.fieldEffectMemory, publicSnapshotFromNode(opening).fieldEffectMemory);
  assert.deepEqual(visible.enemyHand, [], 'FE15 must not expose hidden enemy cards');
}
const pokerSnapshot = publicSnapshotFromNode(pokerAdapter.initial(1501));
const pokerRecommendation = recommend(pokerSnapshot, { worlds: 8, seed: 0x51a770 });
assert.ok(pokerRecommendation.action, 'FE15 1501 opening should have a public rule model');
assert.equal(pokerRecommendation.objectiveSelection, 'default');
const showdownSnapshot = publicSnapshotFromNode(pokerAdapter.initial(1503));
assert.equal(showdownSnapshot.enemyHand.length, showdownSnapshot.enemy.handCount);
assert.equal(showdownSnapshot.enemyHand.length, 6);
const charged = { ...showdownSnapshot, focusBreakLevel: pokerAdapter.initial(1503).state.focusBreakMax,
  focusBreakSkillIds: [801, 803, 804] };
const includesFocus = proposal => proposal.alternatives.some(option => option.action.kind === 'focus');
assert.ok(includesFocus(recommend(charged, { worlds: 2 })));
assert.equal(includesFocus(recommend(charged, { worlds: 2, allowFocus: false })), false);
const showdownBaselineRecommendation = recommend(showdownSnapshot,
  { worlds: 8, seed: 0x51a770 });
assert.equal(showdownBaselineRecommendation.sequenceSearch.enabled, false,
  'FE151 sequence search must remain disabled in the baseline policy');
assert.equal(showdownBaselineRecommendation.maxContinuationActionsPerWorld, 6);
const showdownRecommendation = recommend(showdownSnapshot, {
  worlds: 8,
  seed: 0x51a770,
  fe151ObjectiveFirst: true,
  fe151Horizon: 12,
  fe151LifeSlack: 12
});
assert.ok(showdownRecommendation.action, 'FE151 can use the fully visible opponent hand');
assert.match(showdownRecommendation.posterior, /visible FE151 enemy hand/);
assert.equal(showdownRecommendation.objectiveSelection, 'FE151-pokatoro-progress-life-slack-12');
assert.equal(showdownRecommendation.maxContinuationActionsPerWorld, 12);
const showdownRoot = buildPublicRoot(pokerAdapter, showdownSnapshot,
  knownInitialPool(pokerAdapter, showdownSnapshot.chapterId));
const expectedMargin = new pokerAdapter.engine.X.Pokatoro()
  .eval(showdownRoot.state.board.cards, showdownRoot.state.fieldEffect.memory.payoutTable, null).score -
  new pokerAdapter.engine.X.Pokatoro()
    .eval(showdownRoot.state.enemy.hand.cards,
      showdownRoot.state.fieldEffect.memory.enemyPayoutTable, null).score;
assert.equal(getShowdownMargin(pokerAdapter, showdownRoot), expectedMargin,
  'FE151 margin is computed from the visible player board and enemy hand');
const scored = pokerAdapter.cloneNode(showdownRoot);
const cachedScores = { ...pokerAdapter, handScores: new Map() };
const Card = pokerAdapter.engine.X.Card;
scored.state.board.cards = [new Card(4, 'd'), new Card(4, 's')];
scored.state.enemy.hand.cards = [];
scored.state.fieldEffect.memory.payoutTable = { onePair: 200 };
assert.equal(getShowdownMargin(cachedScores, scored), 16);
scored.state.fieldEffect.memory.payoutTable.onePair = 300;
assert.equal(getShowdownMargin(cachedScores, scored), 24);
scored.state.board.cards[1].option = 'square';
assert.equal(getShowdownMargin(cachedScores, scored), 4);
scored.state.board.cards[1] = new Card(4, 's');
for (let payout = 100; payout <= 620; payout++) {
  scored.state.fieldEffect.memory.payoutTable.onePair = payout;
  assert.equal(getShowdownMargin(cachedScores, scored), getShowdownMargin(pokerAdapter, scored),
    `Caching must not change the score at payout ${payout}, even after saturation`);
}
assert.equal(cachedScores.handScores.size, 512, 'The score cache is bounded per decision');
assert.equal(getShowdownMargin(pokerAdapter, showdownRoot), expectedMargin,
  'Changes to a particle must not mutate cards or payout tables in the public root');
const sequenceOptions = {
  worlds: 4,
  seed: 0x51a770,
  fe151MarginFirst: true,
  fe151LifeSlack: 12,
  fe151SequenceSearch: true,
  fe151SequenceDepth: 8,
  fe151SequenceBeam: 1,
  fe151SequenceBudget: 128,
  fe151PositiveMarginVeto: true
};
const sequenceRecommendation = recommend(showdownSnapshot, sequenceOptions);
assert.equal(sequenceRecommendation.sequenceSearch.enabled, true);
assert.ok(sequenceRecommendation.transitionEvaluations <= 7 * (4 + 128),
  'FE151 sequence search must respect the shared total expansion budget');
assert.ok(sequenceRecommendation.sequenceSearch.budgetPerRootAction <= 128,
  'FE151 sequence budget must be divided across root actions');
assert.equal(sequenceRecommendation.posterior, showdownRecommendation.posterior,
  'Sequence search uses the same public-only approximation boundary');
const showdownMarginRecommendation = recommend(showdownSnapshot, {
  worlds: 8,
  seed: 0x51a770,
  fe151MarginFirst: true,
  fe151Horizon: 12,
  fe151LifeSlack: 12
});
assert.equal(showdownMarginRecommendation.objectiveSelection,
  'FE151-showdown-margin-life-slack-12');
assert.ok(Number.isFinite(showdownMarginRecommendation.estimate.meanPokerMargin));
const cappedAdapter = createAdapter({ seed: 31, life: 50, skills: [501, 101, 104, 110] });
const cappedNode = cappedAdapter.initial(1506);
const cappedPool = [...cappedNode.state.player.hand.cards, ...cappedNode.state.deck.cards];
cappedNode.state.board.cards = cappedPool.splice(0, 7);
cappedNode.state.player.hand.cards = [cappedPool.splice(0, 1)[0]];
cappedNode.state.deck.cards = cappedPool;
cappedNode.state.turn = 1;
cappedNode.state.phase = 'player_select';
cappedNode.state.totalCardCount = 7;
cappedNode.state.sendCardCountThisTurn = 7;
cappedNode.state.fieldEffect.usedCount = 2;
cappedNode.state.player.usedSkillCountMap = { 101: 1, 104: 3, 110: 3, 704: 2 };
assert.deepEqual(cappedAdapter.actions(cappedNode).map(action => action.kind), ['play', 'endTurn']);
const cappedSnapshot = publicSnapshotFromNode(cappedNode);
const cappedTemplate = knownInitialPool(cappedAdapter, 1506);
const cappedRoot = buildPublicRoot(cappedAdapter, cappedSnapshot, cappedTemplate);
const directEndMargin = getShowdownMargin(cappedAdapter, cappedRoot);
const playAction = cappedAdapter.actions(cappedRoot).find(action => action.kind === 'play');
const afterPlay = cappedAdapter.apply(cappedRoot, playAction);
const playThenEndMargin = getShowdownMargin(cappedAdapter, afterPlay);
const cappedSequenceResult = recommend(cappedSnapshot, {
  worlds: 4,
  seed: 0x51a770,
  fe151MarginFirst: true,
  fe151LifeSlack: 100,
  fe151SequenceSearch: true,
  fe151SequenceDepth: 8,
  fe151SequenceBeam: 1,
  fe151SequenceBudget: 128
});
const directEndRow = cappedSequenceResult.alternatives.find(row => row.action.kind === 'endTurn');
const playSequenceRow = cappedSequenceResult.alternatives.find(row => row.action.kind === 'play');
assert.equal(directEndRow.score.meanPokerMargin, directEndMargin,
  'An immediate endTurn must preserve the exact pre-transition public showdown margin');
assert.equal(playSequenceRow.score.meanPokerMargin, playThenEndMargin,
  'A future endTurn margin must survive the recursive transition into the next turn');
const showdownWithHiddenDiscard = {
  ...showdownSnapshot,
  deckCount: showdownSnapshot.deckCount - 2,
  discardCount: 2
};
const discardRoot = buildPublicRoot(pokerAdapter, showdownWithHiddenDiscard,
  knownInitialPool(pokerAdapter, showdownSnapshot.chapterId));
assert.equal(discardRoot.state.deck.cards.length,
  showdownWithHiddenDiscard.deckCount + showdownWithHiddenDiscard.discardCount);
assert.equal(discardRoot.hiddenDiscardCount, 2,
  'Unknown FE151 discard faces are deferred for per-world partitioning');
const discardRecommendation = recommend(showdownWithHiddenDiscard,
  { worlds: 8, seed: 0x51a770 });
assert.ok(discardRecommendation.action,
  'FE151 remains usable when only a hidden discard count is public');
const incompleteShowdown = { ...showdownSnapshot };
delete incompleteShowdown.enemyHand;
assert.throws(() => recommend(incompleteShowdown, { worlds: 8 }),
  /complete player-visible enemy hand/);
assert.throws(() => recommend({
  ...showdownSnapshot,
  enemyHand: showdownSnapshot.enemyHand.slice(1)
}, { worlds: 8 }), /complete player-visible enemy hand/);
const guardedShowdown = new Proxy(showdownSnapshot, {
  get(target, key, receiver) {
    if (['deck', 'rng', 'enemyHandCards', 'cardIds', 'pokerState'].includes(key)) {
      throw new Error(`Hidden-state access: ${String(key)}`);
    }
    return Reflect.get(target, key, receiver);
  }
});
assert.deepEqual(recommend(guardedShowdown, { worlds: 8, seed: 0x51a770 }).action,
  showdownRecommendation.action);
// A reused engine must not carry over public cards, generated cards, MP, legal
// actions or the simulated RNG, even if a decision in the middle was rejected.
const session = createAdviser();
assert.deepEqual(session(guardedShowdown, sequenceOptions), sequenceRecommendation);
assert.throws(() => session(incompleteShowdown, sequenceOptions), /complete player-visible enemy hand/);
assert.equal(includesFocus(session(charged, { ...sequenceOptions, allowFocus: false })), false);
assert.deepEqual(session(guardedShowdown, sequenceOptions), sequenceRecommendation);
const generatedOptions = { ...sequenceOptions, seed: 73 };
const generatedExpected = recommend(quintetSnapshot, generatedOptions);
assert.deepEqual(session(guardedQuintetSnapshot, generatedOptions), generatedExpected);
assert.deepEqual(session(cappedSnapshot, generatedOptions), recommend(cappedSnapshot, generatedOptions));
assert.deepEqual(session(guardedQuintetSnapshot, generatedOptions), generatedExpected);
assert.deepEqual(session(guardedShowdown, sequenceOptions), sequenceRecommendation);
assert.throws(() => recommend({ ...snapshot, chapterId: 1101 }, { worlds: 8 }),
  /No fair model/);
assert.throws(() => recommend({ ...showdownSnapshot, chapterId: 11501 },
  { worlds: 8 }), /No fair model/);

function assertNoInternalCardIds(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.notEqual(key, 'cardId');
    assert.notEqual(key, 'targetId');
    assertNoInternalCardIds(child);
  }
}
assertNoInternalCardIds(result);

function actionKeyForTest(action) {
  return action.kind === 'play' ? `play:${action.handIndex}` : action.kind;
}

console.log(JSON.stringify({
  passed: true,
  action: result.action,
  worlds: result.worlds,
  checks: [
    'chapter 1401 public pool reconstruction',
    'public board and hand rebuild the same total card pool',
    'cleared public objectives advance to the remaining objective list',
    'shared public action evaluation',
    'shared legal-stop guard blocks only a fully reachable zero-violation route',
    'forced FE14 end-turn keeps the fallback action',
    'immediate violation veto uses only public-world outcomes',
    'FE14 lower-card example triggers the all-world violation gate',
    '1406 violation-goal scoring rewards public objective progress',
    'no-safe-action fallback preserves the existing ranker',
    'adjacent FE14 chapter setup',
    'FE15 1501 opening public pool reconstruction',
    'FE151 public enemy hand reconstruction',
    'FE151 visible Quintet-generated card reconstruction',
    'FE14/FE151 public Square and Petit Magic reconstruction',
    'FE151 score cache respects payout changes, special cards and the 512-entry limit',
    'reused adviser matches fresh recommendations across rejected inputs and changed setups',
    'FE151 incomplete enemy hand abstention',
    'no hidden deck/RNG reads',
    'no internal card ids in recommendation',
    'unsupported chapter abstention'
  ]
}, null, 2));

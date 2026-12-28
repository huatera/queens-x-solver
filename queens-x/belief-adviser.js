'use strict';

const crypto = require('node:crypto');
const { createAdapter } = require('./adapter');
const { describeAction } = require('./search');

const SUPPORTED_FIELD_EFFECTS = new Set([14, 15, 151]);
const SUPPORTED_FE151_CHAPTERS = new Set([1503, 1504, 1505, 1506]);
const STANDARD_SUITS = ['s', 'd', 'c', 'h', 'x'];
const WORLD_SEED_SALT = 0x51a770;

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
}

function observationKey(snapshot) {
  const { capturedAt, ...publicState } = snapshot;
  return crypto.createHash('sha256').update(JSON.stringify(stable(publicState))).digest('hex');
}

function xorshift(seed) {
  let value = (Number(seed) >>> 0) || 1;
  return () => {
    value ^= value << 13;
    value ^= value >>> 17;
    value ^= value << 5;
    return (value >>> 0) / 0x100000000;
  };
}

function seedFor(base, lane) {
  return ((base >>> 0) + Math.imul(lane + 1, 0x9e3779b1)) >>> 0 || 1;
}

function shuffle(cards, random) {
  for (let index = cards.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [cards[index], cards[other]] = [cards[other], cards[index]];
  }
  return cards;
}

function cardKey(card) {
  return JSON.stringify([card.n, card.suit, card.option ?? null]);
}

function publicActionKey(action, node) {
  switch (action.kind) {
    case 'play': return `play:${action.idx}`;
    case 'skill':
    case 'fe': {
      const targetHand = action.enemyTarget ? node.state.enemy.hand.cards : node.state.player.hand.cards;
      const targetIndex = action.targetId == null ? '' :
        `${action.enemyTarget ? 'enemy' : 'player'}:${targetHand.findIndex(card => card.id === action.targetId)}`;
      return `${action.kind}:${action.id}:${targetIndex}`;
    }
    case 'focus': return `focus:${action.id}`;
    case 'endTurn': return 'endTurn';
    case 'bigMagic': return 'bigMagic';
    case 'reward': return `reward:${action.id ?? ''}`;
    default: return JSON.stringify(action);
  }
}

function publicAction(action, node) {
  if (action.kind === 'play') return { kind: 'play', handIndex: action.idx };
  if ((action.kind === 'skill' || action.kind === 'fe') && action.targetId != null) {
    const targetHand = action.enemyTarget ? node.state.enemy.hand.cards : node.state.player.hand.cards;
    const targetHandIndex = targetHand.findIndex(card => card.id === action.targetId);
    if (targetHandIndex < 0) throw new Error('Skill target is outside the public hand');
    return { kind: action.kind, id: action.id, enemyTarget: !!action.enemyTarget,
      targetHandIndex };
  }
  if (action.kind === 'skill' || action.kind === 'fe' || action.kind === 'focus' ||
      action.kind === 'reward') return { kind: action.kind, id: action.id };
  return { kind: action.kind };
}

function policyActions(adapter, node) {
  const actions = adapter.actions(node);
  if (node.state.fieldEffect?.id === 14) {
    return actions.filter(action => !(action.kind === 'fe' && action.id === 703));
  }
  return actions;
}

function cardBuffsMatch(template, observed) {
  return JSON.stringify(template.buffs || []) === JSON.stringify(observed.buffs || []);
}

function knownInitialPool(adapter, chapterId, setup) {
  const node = adapter.initial(chapterId, setup);
  const { state } = node;
  if (!SUPPORTED_FIELD_EFFECTS.has(state.fieldEffect?.id)) {
    throw new Error('Unsupported starting field effect');
  }
  const cards = [...state.player.hand.cards, ...state.deck.cards, ...state.enemy.hand.cards];
  if (cards.length !== 40) throw new Error('Unexpected supported chapter starting card count');
  const counts = new Map();
  for (const card of cards) counts.set(cardKey(card), (counts.get(cardKey(card)) || 0) + 1);
  const expectedSuits = state.fieldEffect.id === 14 ? STANDARD_SUITS.slice(0, 4) : STANDARD_SUITS;
  const squareCount = state.fieldEffect.id === 14 ? 8 : 0;
  if ((counts.get(JSON.stringify([0, 'u', 'square'])) || 0) !== squareCount) {
    throw new Error('Supported field-effect starting-card transformation mismatch');
  }
  for (const suit of expectedSuits) {
    for (let number = 1; number <= 8; number++) {
      if (counts.get(JSON.stringify([number, suit, null])) !== 1) {
        throw new Error(`Unexpected standard-card pool at ${number}${suit}`);
      }
    }
  }
  return { node, cards };
}

function overwriteBuffs(adapter, member, buffs) {
  const originalById = new Map(member.buffState.buffs.map(buff => [buff.id ?? buff.master?.id, buff]));
  const next = [];
  for (const observed of buffs) {
    if (!Number.isInteger(observed.id) || !Number.isFinite(observed.value) ||
        !Number.isFinite(observed.restTurn)) throw new Error('Unsupported public buff observation');
    const buff = originalById.get(observed.id) || new adapter.engine.X.Buff(observed.id,
      observed.value, observed.restTurn);
    buff.value = observed.value;
    buff.restTurn = observed.restTurn;
    next.push(buff);
  }
  member.buffState.buffs = next;
}

function buildPublicRoot(adapter, snapshot, cardTemplates) {
  const chapter = adapter.engine.md.get('chapters', snapshot.chapterId);
  if (!chapter || !SUPPORTED_FIELD_EFFECTS.has(chapter.fieldEffectId) ||
      snapshot.fieldEffectId !== chapter.fieldEffectId || snapshot.observation !== 'player-visible') {
    throw new Error('No fair model for this chapter/state');
  }
  const fieldEffectId = chapter.fieldEffectId;
  if (fieldEffectId === 151 && !SUPPORTED_FE151_CHAPTERS.has(snapshot.chapterId)) {
    throw new Error('No fair model for this chapter/state');
  }
  const enemyHand = Array.isArray(snapshot.enemyHand) ? snapshot.enemyHand : [];
  if (fieldEffectId === 151 &&
      (enemyHand.length !== snapshot.enemy?.handCount || enemyHand.length === 0)) {
    throw new Error('FE151 requires the complete player-visible enemy hand');
  }
  if (fieldEffectId !== 151 && enemyHand.length !== 0) {
    throw new Error('Unexpected enemy hand in this public model');
  }
  if (!['player_select', 'level_up'].includes(snapshot.phase) || snapshot.result ||
      snapshot.interaction?.selectingSkillTarget) throw new Error('Current phase requires a different adviser');
  const squareUses = Number(snapshot.player?.usedSkills?.[105] || 0);
  if (!Number.isInteger(squareUses) || squareUses < 0 || squareUses > 3 ||
      (squareUses > 0 && !snapshot.player?.skillIds?.includes(105))) {
    throw new Error('Unsupported public Square history');
  }
  const petitMagicUses = Number(snapshot.player?.usedSkills?.[609] || 0);
  if (!Number.isSafeInteger(petitMagicUses) || petitMagicUses < 0 ||
      (petitMagicUses > 0 && !snapshot.player?.skillIds?.includes(609))) {
    throw new Error('Unsupported public Petit Magic history');
  }
  const quintetUses = Number(snapshot.player?.usedSkills?.[515] || 0);
  if (!Number.isInteger(quintetUses) || quintetUses < 0 || quintetUses > 3 ||
      (quintetUses > 0 && !snapshot.player?.skillIds?.includes(515))) {
    throw new Error('Unsupported public FE151 Quintet history');
  }
  const generatedSquareCardCount = squareUses + petitMagicUses;
  const generatedQuintetCardCount = quintetUses * STANDARD_SUITS.length;
  if (snapshot.enemy.handCount !== enemyHand.length ||
      snapshot.deckCount + snapshot.hand.length + snapshot.board.length +
        enemyHand.length + snapshot.discardCount !==
          40 + generatedSquareCardCount + generatedQuintetCardCount) {
    throw new Error('Current card zones are outside the public model');
  }
  if (!Array.isArray(snapshot.player.skillIds) || !Array.isArray(snapshot.player.buffs) ||
      !Array.isArray(snapshot.enemy.buffs) || !Array.isArray(snapshot.breakConditions)) {
    throw new Error('Public observation is missing model inputs');
  }

  const node = adapter.cloneNode(cardTemplates.node);
  const state = node.state;
  const remaining = cardTemplates.cards.slice();
  for (let use = 0; use < generatedSquareCardCount; use++) {
    remaining.push(new adapter.engine.X.Card(0, 'u', 'square'));
  }
  for (let use = 0; use < quintetUses; use++) {
    for (const suit of STANDARD_SUITS) {
      remaining.push(new adapter.engine.X.Card(1, suit));
    }
  }
  const takeObservedCards = observations => observations.map(observed => {
    const index = remaining.findIndex(card => cardKey(card) === cardKey(observed) &&
      cardBuffsMatch(card, observed));
    if (index < 0) throw new Error(`Observed card is not in the known pool: ${cardKey(observed)}`);
    const card = remaining.splice(index, 1)[0];
    card.effectId = observed.effectId ?? null;
    card.charmLevel = observed.charmLevel ?? 0;
    return card;
  });
  const board = takeObservedCards(snapshot.board);
  const hand = takeObservedCards(snapshot.hand);
  const observedEnemyHand = takeObservedCards(enemyHand);
  if (remaining.length !== snapshot.deckCount + snapshot.discardCount) {
    throw new Error('Public card counts do not balance');
  }

  const setMember = (member, observed) => {
    for (const key of ['life', 'maxLife', 'maxMp', 'mp', 'currentAtk', 'originalAtk',
      'reduceAtkPerCombo', 'stunTurn']) {
      if (!Number.isFinite(observed[key])) throw new Error(`Missing public member value: ${key}`);
      member[key] = observed[key];
    }
    member.skillIds = observed.skillIds.slice();
    member.usedSkillCountMap = { ...observed.usedSkills };
    overwriteBuffs(adapter, member, observed.buffs);
  };
  setMember(state.player, snapshot.player);
  setMember(state.enemy, snapshot.enemy);
  state.player.hand.cards = hand;
  state.enemy.hand.cards = observedEnemyHand;
  state.deck.cards = remaining;
  state.board.cards = board;
  state.discard.cards = [];
  node.hiddenDiscardCount = snapshot.discardCount;
  state.phase = snapshot.phase;
  state.turn = snapshot.turn;
  state.totalCardCount = snapshot.totalCardCount;
  state.sendCardCountThisTurn = snapshot.sendCardCountThisTurn;
  state.focusBreakLevel = snapshot.focusBreakLevel;
  state.focusBreakUsed = snapshot.focusBreakUsed;
  state.focusBreakSkillIds = snapshot.focusBreakSkillIds.slice();
  state.uiState.selectSkillTarget = snapshot.interaction.selectingSkillTarget;
  state.uiState.selectingSkillId = snapshot.interaction.selectingSkillId;
  state.uiState.skillUsedCountThisTurn = snapshot.interaction.skillUsedCountThisTurn;

  const remainingConditions = [];
  let conditionCursor = 0;
  for (const observed of snapshot.breakConditions) {
    const index = state.enemy.breakConditions.findIndex((condition, candidateIndex) =>
      candidateIndex >= conditionCursor && observed.type === condition.type &&
      observed.maxCount === condition.maxCount);
    if (index < 0 || !Number.isFinite(observed.count)) {
      throw new Error('Public objective is outside the pinned model');
    }
    const condition = state.enemy.breakConditions[index];
    condition.count = observed.count;
    remainingConditions.push(condition);
    conditionCursor = index + 1;
  }
  state.enemy.breakConditions = remainingConditions;
  if (state.fieldEffect.id !== fieldEffectId || snapshot.fieldEffectMemory == null) {
    throw new Error('Public field-effect state is incomplete');
  }
  state.fieldEffect.usedCount = snapshot.fieldEffectUsedCount;
  if (fieldEffectId === 14) {
    if (snapshot.fieldEffectMemory.ruleMap == null) throw new Error('Public FE14 rule map is incomplete');
    state.fieldEffect.memory.ruleMap = { ...snapshot.fieldEffectMemory.ruleMap };
    state.fieldEffect.memory.carma = snapshot.fieldEffectMemory.carma;
    state.fieldEffect.memory.violationCount = snapshot.fieldEffectMemory.violationCount;
  } else {
    for (const key of ['payoutTable', 'payoutGrowthTable', 'enemyPayoutTable', 'enemyPayoutGrowthTable']) {
      const table = snapshot.fieldEffectMemory[key];
      if (!table || typeof table !== 'object' ||
          Object.values(table).some(value => !Number.isFinite(value))) {
        throw new Error(`Public FE15 table is incomplete: ${key}`);
      }
      state.fieldEffect.memory[key] = { ...table };
    }
  }
  if (state.fieldEffect.skillId !== snapshot.fieldEffectSkillId) {
    throw new Error('Public field-effect skill does not match the pinned chapter');
  }
  return node;
}

function getShowdownMargin(adapter, node) {
  if (node.state.fieldEffect?.id !== 151) return null;
  const { board, enemy, fieldEffect: { memory } } = node.state;
  function score(cards, table) {
    const cache = adapter.handScores;
    // In the pinned Pokatoro.eval(..., null) only non-special ranks/suits
    // and payout values enter the score. Keep order and special-card status.
    const key = cache && JSON.stringify([table, cards.map(c => [c.n, c.suit, c.isSpecialCard()])]);
    if (cache?.has(key)) return cache.get(key);
    const value = new adapter.engine.X.Pokatoro().eval(cards, table, null).score;
    if (cache && cache.size < 512) cache.set(key, value);
    return value;
  }
  return score(board.cards, memory.payoutTable) - score(enemy.hand.cards, memory.enemyPayoutTable);
}

function summarize(adapter, node) {
  const state = node.state;
  const conditions = state.enemy.breakConditions.map(condition => condition.count);
  const showdownMargin = getShowdownMargin(adapter, node);
  const violationObjectiveRemaining = state.enemy.breakConditions
    .filter(condition => condition.type === 'sephyRuleViolation')
    .reduce((sum, condition) => sum + condition.count, 0);
  return {
    status: state.isWin() && !state.isLose() ? 'WIN' : state.isLose() ? 'LOSE' : 'OPEN',
    life: state.player.life,
    mp: state.player.mp,
    objectives: conditions.reduce((sum, count) => sum + count, 0),
    activeObjective: conditions[0] ?? 0,
    handCount: state.player.hand.cards.length,
    boardCount: state.board.cards.length,
    enemyAtk: state.enemy.currentAtk,
    pokerMargin: showdownMargin,
    violations: Number(state.fieldEffect?.memory?.violationCount || 0),
    violationObjectiveRemaining,
    nextLegalActionCount: state.isGameEnd() ? 0 : adapter.actions(node).length
  };
}

function publicDecisionKey(node) {
  const state = node.state;
  const card = value => [value.n, value.suit, value.option ?? null, value.buffs || [],
    value.effectId ?? null, value.charmLevel ?? 0];
  const member = value => ({
    life: value.life,
    maxLife: value.maxLife,
    mp: value.mp,
    currentAtk: value.currentAtk,
    stunTurn: value.stunTurn,
    skills: value.skillIds,
    usedSkills: value.usedSkillCountMap,
    buffs: value.buffState.buffs.map(buff => [buff.id, buff.value, buff.restTurn]),
    hand: value.hand.cards.map(card)
  });
  return JSON.stringify({
    chapterId: state.chapterId,
    phase: state.phase,
    turn: state.turn,
    player: member(state.player),
    enemy: member(state.enemy),
    board: state.board.cards.map(card),
    objectives: state.enemy.breakConditions.map(condition =>
      [condition.type, condition.count, condition.maxCount]),
    fieldEffect: state.fieldEffect ? {
      id: state.fieldEffect.id,
      skillId: state.fieldEffect.skillId,
      usedCount: state.fieldEffect.usedCount,
      memory: state.fieldEffect.id === 14 ? {
        ruleMap: state.fieldEffect.memory.ruleMap,
        carma: state.fieldEffect.memory.carma,
        violationCount: state.fieldEffect.memory.violationCount
      } : state.fieldEffect.id === 15 || state.fieldEffect.id === 151 ? {
        payoutTable: state.fieldEffect.memory.payoutTable,
        payoutGrowthTable: state.fieldEffect.memory.payoutGrowthTable,
        enemyPayoutTable: state.fieldEffect.memory.enemyPayoutTable,
        enemyPayoutGrowthTable: state.fieldEffect.memory.enemyPayoutGrowthTable
      } : null
    } : null,
    totalCardCount: state.totalCardCount,
    sendCardCountThisTurn: state.sendCardCountThisTurn,
    deckCount: state.deck.cards.length,
    discardCount: state.discard.cards.length,
    focus: [state.focusBreakLevel, state.focusBreakUsed, state.focusBreakSkillIds],
    interaction: [!!state.uiState?.selectSkillTarget, state.uiState?.selectingSkillId,
      state.uiState?.skillUsedCountThisTurn]
  });
}

function canReachSharedLegalStop(adapter, nodes, {
  maxExpanded = 256,
  maxDepth = 8,
  violationBudgets = null
} = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) return false;
  const initialBudgets = violationBudgets || nodes.map(() => 0);
  if (initialBudgets.length !== nodes.length ||
      initialBudgets.some(value => !Number.isFinite(value) || value < 0)) return false;
  let expanded = 0;
  let capped = false;
  const memo = new Map();

  function partitionByObservation(entries) {
    const partitions = new Map();
    for (const entry of entries) {
      const { node } = entry;
      const key = publicDecisionKey(node);
      if (!partitions.has(key)) partitions.set(key, []);
      partitions.get(key).push(entry);
    }
    return [...partitions.values()];
  }

  function groupCanReach(entries, depth) {
    if (entries.every(({ node }) => [4, 8].includes(node.state.board.cards.length))) return true;
    if (entries.some(({ node }) => node.state.isGameEnd() || node.state.phase !== 'player_select' ||
        node.state.board.cards.length > 8)) return false;
    if (depth >= maxDepth) return false;

    const memoKey = `${depth}|${entries.map(({ node, budget }) =>
      `${adapter.key(node)}#${budget}`).sort().join('|')}`;
    if (memo.has(memoKey)) return memo.get(memoKey);

    const actionLists = entries.map(({ node }) => policyActions(adapter, node)
      .filter(action => action.kind === 'play'));
    if (actionLists.some(actions => actions.length === 0)) {
      memo.set(memoKey, false);
      return false;
    }
    const labels = actionLists.map((actions, index) =>
      actions.map(action => publicActionKey(action, entries[index].node)));
    const commonLabels = labels[0].filter(label => labels.every(row => row.includes(label)));
    let unknown = false;
    for (const label of commonLabels) {
      if (expanded + entries.length > maxExpanded) {
        capped = true;
        unknown = true;
        break;
      }
      const successors = [];
      let safe = true;
      for (let index = 0; index < entries.length; index++) {
        const { node, budget } = entries[index];
        const beforeViolation = Number(node.state.fieldEffect?.memory?.violationCount || 0);
        const action = actionLists[index].find(candidate =>
          publicActionKey(candidate, node) === label);
        const next = adapter.apply(node, action);
        expanded++;
        const afterViolation = Number(next?.state.fieldEffect?.memory?.violationCount || 0);
        const remainingBudget = budget - (afterViolation - beforeViolation);
        if (!next || next.state.isLose() ||
            remainingBudget < 0) {
          safe = false;
          break;
        }
        successors.push({ node: next, budget: remainingBudget });
      }
      if (!safe) continue;
      if (successors.every(({ node }) => [4, 8].includes(node.state.board.cards.length))) {
        memo.set(memoKey, true);
        return true;
      }
      const outcomes = partitionByObservation(successors).map(partition =>
        groupCanReach(partition, depth + 1));
      if (outcomes.every(value => value === true)) {
        memo.set(memoKey, true);
        return true;
      }
      if (outcomes.some(value => value === null)) unknown = true;
    }
    if (unknown || capped) return null;
    memo.set(memoKey, false);
    return false;
  }

  const entries = nodes.map((node, index) => ({ node, budget: initialBudgets[index] }));
  const outcomes = partitionByObservation(entries).map(group => groupCanReach(group, 0));
  if (outcomes.every(value => value === true)) return true;
  if (outcomes.some(value => value === null)) return null;
  return false;
}

function chooseByImmediateViolationRisk(candidates, enabled, options = {}) {
  let eligible = candidates.slice();
  let pokerLifeGateApplied = false;
  if ((options.prioritizePokerObjective || options.prioritizePokerMargin) &&
      Number.isFinite(options.pokerLifeSlack) &&
      eligible.length > 1) {
    const bestMinimumLife = Math.max(...eligible.map(candidate =>
      Number(candidate.score?.minLife ?? -Infinity)));
    const withinLifeSlack = eligible.filter(candidate =>
      Number(candidate.score?.minLife ?? -Infinity) >= bestMinimumLife - options.pokerLifeSlack);
    if (withinLifeSlack.length > 0 && withinLifeSlack.length < eligible.length) {
      eligible = withinLifeSlack;
      pokerLifeGateApplied = true;
    }
  }
  const safe = eligible.filter(candidate =>
    candidate.immediateViolationDeltas.every(delta => delta <= 0));
  const violationGateApplied = enabled && !options.prioritizeViolationObjective &&
    safe.length > 0 && safe.length < eligible.length;
  if (violationGateApplied) eligible = safe;
  eligible.sort((a, b) => compare(b.score, a.score, options) ||
    candidates.indexOf(a) - candidates.indexOf(b));
  return {
    selected: eligible[0] || null,
    applied: pokerLifeGateApplied || violationGateApplied,
    pokerLifeGateApplied,
    vetoed: violationGateApplied ? candidates.length - safe.length : 0,
    riskGated: pokerLifeGateApplied ? candidates.length - eligible.length : 0
  };
}

function applyFe151PositiveMarginVeto(rows, lifeSlack = 0, {
  requireAllWorldsPositive = false
} = {}) {
  const endTurn = rows.find(row => row.action.kind === 'endTurn');
  if (!endTurn || !Number.isFinite(endTurn.score?.meanPokerMargin)) {
    return { rows: rows.slice(), applied: false, rejected: 0 };
  }
  const endMargin = endTurn.score.meanPokerMargin;
  const endLife = Number(endTurn.score.minLife ?? -Infinity);
  const alternative = rows.find(row =>
    row.action.kind !== 'endTurn' &&
    Number(row.score?.meanPokerMargin) > 0 &&
    (!requireAllWorldsPositive || Number(row.score?.minPokerMargin) > 0) &&
    Number(row.score?.meanPokerMargin) > endMargin &&
    Number(row.score?.minLife ?? -Infinity) >= endLife - lifeSlack);
  if (!alternative) return { rows: rows.slice(), applied: false, rejected: 0 };
  return {
    rows: rows.filter(row => row.action.kind !== 'endTurn'),
    applied: true,
    rejected: 1
  };
}

function chooseSharedAction(adapter, nodes, options = {}) {
  const actionLists = nodes.map(node => policyActions(adapter, node));
  const labels = actionLists.map((actions, index) =>
    actions.map(action => publicActionKey(action, nodes[index])));
  if (!labels.length || !labels[0].length) return null;
  if (labels.some(row => JSON.stringify(row) !== JSON.stringify(labels[0]))) {
    throw new Error('Legal actions diverged inside one public-observation group');
  }
  const candidates = actionLists[0].map((action, index) => {
    const beforeViolations = nodes.map(node => Number(node.state.fieldEffect?.memory?.violationCount || 0));
    const successors = nodes.map((node, lane) => {
      const laneAction = actionLists[lane].find(candidate =>
        publicActionKey(candidate, node) === labels[0][index]);
      return adapter.apply(node, laneAction);
    });
    const immediateViolationDeltas = successors.map((node, lane) =>
      Number(node.state.fieldEffect?.memory?.violationCount || 0) - beforeViolations[lane]);
    return { action, label: labels[0][index], successors,
      immediateViolationDeltas,
      score: aggregate(successors.map(node => summarize(adapter, node))) };
  });
  let missedStopVetoApplied = false;
  const state = nodes[0].state;
  if (options.missedStopVeto && state.fieldEffect?.id === 14 &&
      state.fieldEffect.memory.ruleMap.noTurnEndExcept4 === true &&
      ![4, 8].includes(state.board.cards.length) &&
      candidates.some(candidate => candidate.action.kind === 'endTurn')) {
    const endTurnCandidate = candidates.find(candidate => candidate.action.kind === 'endTurn');
    const safeAlternativeExists = candidates.some(candidate =>
      candidate.action.kind !== 'endTurn' &&
      candidate.immediateViolationDeltas.every((delta, index) =>
        delta <= endTurnCandidate.immediateViolationDeltas[index]) &&
      canReachSharedLegalStop(adapter, candidate.successors, {
        ...options,
        violationBudgets: endTurnCandidate.immediateViolationDeltas.map((delta, index) =>
          delta - candidate.immediateViolationDeltas[index])
      }) === true);
    if (safeAlternativeExists) {
      for (let index = candidates.length - 1; index >= 0; index--) {
        if (candidates[index].action.kind === 'endTurn') candidates.splice(index, 1);
      }
      missedStopVetoApplied = true;
    }
  }
  const selected = chooseByImmediateViolationRisk(candidates, !!options.immediateViolationVeto, options);
  return selected.selected ? {
    ...selected.selected,
    veto: selected,
    missedStopVetoApplied,
    transitionEvaluations: nodes.length * candidates.length
  } : null;
}

function rolloutCurrentTurn(adapter, roots, startTurn, options = {}, maxSteps = 6) {
  const states = roots.slice();
  let active = roots.map(() => true);
  let transitionEvaluations = 0;
  const showdownMargins = roots.map(() => null);
  for (let step = 0; step < maxSteps; step++) {
    const grouped = new Map();
    for (let lane = 0; lane < states.length; lane++) {
      const state = states[lane].state;
      if (!active[lane] || state.isGameEnd() || state.turn !== startTurn ||
          state.phase !== 'player_select') {
        active[lane] = false;
        continue;
      }
      const key = publicDecisionKey(states[lane]);
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(lane);
    }
    if (grouped.size === 0) break;
    for (const lanes of grouped.values()) {
      const nodes = lanes.map(lane => states[lane]);
      const choice = chooseSharedAction(adapter, nodes, options);
      if (!choice) {
        for (const lane of lanes) active[lane] = false;
        continue;
      }
      transitionEvaluations += choice.transitionEvaluations;
      if (choice.action?.kind === 'endTurn') {
        lanes.forEach(lane => { showdownMargins[lane] = getShowdownMargin(adapter, states[lane]); });
      }
      for (let offset = 0; offset < lanes.length; offset++) states[lanes[offset]] = choice.successors[offset];
    }
  }
  return { states, transitionEvaluations, showdownMargins };
}

function rolloutCurrentTurnSequence(adapter, roots, startTurn, options = {}, {
  maxDepth = 12,
  beamWidth = 2,
  maxExpanded = 2048,
  initialShowdownMargins = roots.map(() => null)
} = {}) {
  const budget = { remaining: maxExpanded, used: 0, capped: false };

  function evaluateGroup(nodes, depth, knownMargins) {
    if (nodes.length === 0 || nodes.some(node => node.state.isGameEnd() ||
        node.state.turn !== startTurn || node.state.phase !== 'player_select') ||
        depth >= maxDepth || budget.remaining <= 0) {
      if (budget.remaining <= 0) budget.capped = true;
      return { states: nodes, showdownMargins: knownMargins };
    }
    const actions = nodes.map(node => policyActions(adapter, node));
    const legalLabels = actions.map((list, i) => list.map(action => publicActionKey(action, nodes[i])));
    const labels = legalLabels[0];
    const commonLabels = labels.filter(label => legalLabels.every(row => row.includes(label)));
    if (!commonLabels.length) return { states: nodes, showdownMargins: knownMargins };
    const candidates = [];
    for (const label of commonLabels) {
      if (budget.remaining < nodes.length) {
        budget.capped = true;
        break;
      }
      const laneActions = actions.map((list, i) => list[legalLabels[i].indexOf(label)]);
      const candidateMargins = nodes.map((node, index) =>
        laneActions[index]?.kind === 'endTurn'
          ? getShowdownMargin(adapter, node) : knownMargins[index]);
      const successors = nodes.map((node, index) => {
        const action = laneActions[index];
        budget.remaining--;
        budget.used++;
        return adapter.apply(node, action);
      });
      candidates.push({
        label,
        successors,
        showdownMargins: candidateMargins,
        score: aggregate(successors.map(node => summarize(adapter, node)))
      });
    }
    candidates.sort((a, b) => compare(b.score, a.score, options));
    let best = null;
    // Release rejected branches before descending. Retaining all siblings in
    // each frame pinned whole state graphs until the recursive search returned.
    candidates.length = Math.min(candidates.length, Math.max(1, beamWidth));
    for (const candidate of candidates) {
      const output = new Array(candidate.successors.length);
      const outputMargins = candidate.showdownMargins.slice();
      const partitions = new Map();
      candidate.successors.forEach((node, index) => {
        const key = publicDecisionKey(node);
        if (!partitions.has(key)) partitions.set(key, []);
        partitions.get(key).push({ node, index, margin: candidate.showdownMargins[index] });
      });
      for (const entries of partitions.values()) {
        const result = evaluateGroup(entries.map(entry => entry.node), depth + 1,
          entries.map(entry => entry.margin));
        result.states.forEach((node, offset) => { output[entries[offset].index] = node; });
        result.showdownMargins.forEach((margin, offset) => {
          if (Number.isFinite(margin)) outputMargins[entries[offset].index] = margin;
        });
      }
      const outcomes = output.map((node, index) => {
        const outcome = summarize(adapter, node);
        if (Number.isFinite(outputMargins[index])) outcome.pokerMargin = outputMargins[index];
        return outcome;
      });
      const score = aggregate(outcomes);
      if (!best || compare(score, best.score, options) > 0) {
        best = { states: output, score, showdownMargins: outputMargins };
      }
      if (budget.remaining <= 0) break;
    }
    return best || { states: nodes, showdownMargins: knownMargins };
  }

  const result = evaluateGroup(roots.slice(), 0, initialShowdownMargins.slice());
  return {
    states: result.states,
    transitionEvaluations: budget.used,
    capped: budget.capped,
    showdownMargins: result.showdownMargins
  };
}

function percentile(values, fraction) {
  const sorted = values.slice().sort((a, b) => a - b);
  return sorted[Math.max(0, Math.min(sorted.length - 1,
    Math.floor((sorted.length - 1) * fraction)))];
}

function aggregate(rows) {
  const mean = key => rows.reduce((sum, row) => sum + row[key], 0) / rows.length;
  const margins = rows.map(row => row.pokerMargin).filter(Number.isFinite);
  return {
    wins: rows.filter(row => row.status === 'WIN').length,
    losses: rows.filter(row => row.status === 'LOSE').length,
    minLife: Math.min(...rows.map(row => row.life)),
    q25Life: percentile(rows.map(row => row.life), 0.25),
    medianLife: percentile(rows.map(row => row.life), 0.5),
    minObjectives: Math.min(...rows.map(row => row.objectives)),
    meanObjectives: mean('objectives'),
    minActiveObjective: Math.min(...rows.map(row => row.activeObjective)),
    meanActiveObjective: mean('activeObjective'),
    minPokerMargin: margins.length ? Math.min(...margins) : null,
    q25PokerMargin: margins.length ? percentile(margins, 0.25) : null,
    meanPokerMargin: margins.length
      ? margins.reduce((sum, value) => sum + value, 0) / margins.length : null,
    maxViolations: Math.max(...rows.map(row => row.violations)),
    meanViolations: mean('violations'),
    minViolationObjectiveRemaining: Math.min(...rows.map(row => row.violationObjectiveRemaining)),
    meanViolationObjectiveRemaining: mean('violationObjectiveRemaining'),
    meanMp: mean('mp'),
    meanHandCount: mean('handCount'),
    meanBoardCount: mean('boardCount'),
    minNextLegalActions: Math.min(...rows.map(row => row.nextLegalActionCount)),
    meanNextLegalActions: mean('nextLegalActionCount')
  };
}

function compare(a, b, options = {}) {
  if (a.wins !== b.wins) return a.wins - b.wins;
  if (a.losses !== b.losses) return b.losses - a.losses;
  if (options.prioritizePokerMargin) {
    const order = [
      ['meanPokerMargin', 1], ['q25PokerMargin', 1], ['minPokerMargin', 1],
      ['minLife', 1], ['q25Life', 1], ['medianLife', 1],
      ['meanObjectives', -1], ['minObjectives', -1],
      ['meanMp', 1], ['meanHandCount', 1],
      ['minNextLegalActions', 1], ['meanNextLegalActions', 1], ['meanBoardCount', 1]
    ];
    for (const [key, direction] of order) {
      const aValue = Number(a[key] ?? 0), bValue = Number(b[key] ?? 0);
      if (aValue !== bValue) return (aValue - bValue) * direction;
    }
    return 0;
  }
  if (options.prioritizePokerObjective) {
    const order = [
      ['meanObjectives', -1], ['minObjectives', -1],
      ['meanActiveObjective', -1], ['minActiveObjective', -1],
      ['minLife', 1], ['q25Life', 1], ['medianLife', 1],
      ['meanMp', 1], ['meanHandCount', 1],
      ['minNextLegalActions', 1], ['meanNextLegalActions', 1], ['meanBoardCount', 1]
    ];
    for (const [key, direction] of order) {
      const aValue = Number(a[key] ?? 0), bValue = Number(b[key] ?? 0);
      if (aValue !== bValue) return (aValue - bValue) * direction;
    }
    return 0;
  }
  if (options.prioritizeViolationObjective) {
    if (a.minLife !== b.minLife) return a.minLife - b.minLife;
    if (a.q25Life !== b.q25Life) return a.q25Life - b.q25Life;
    if (a.medianLife !== b.medianLife) return a.medianLife - b.medianLife;
    if (a.minViolationObjectiveRemaining !== b.minViolationObjectiveRemaining) {
      return b.minViolationObjectiveRemaining - a.minViolationObjectiveRemaining;
    }
    if (a.meanViolationObjectiveRemaining !== b.meanViolationObjectiveRemaining) {
      return b.meanViolationObjectiveRemaining - a.meanViolationObjectiveRemaining;
    }
  }
  const order = [
    ['maxViolations', -1], ['meanViolations', -1],
    ['minLife', 1], ['q25Life', 1], ['medianLife', 1],
    ['minObjectives', -1], ['meanObjectives', -1],
    ['minActiveObjective', -1], ['meanActiveObjective', -1], ['meanMp', 1],
    ['meanHandCount', 1], ['minNextLegalActions', 1],
    ['meanNextLegalActions', 1], ['meanBoardCount', 1]
  ];
  for (const [key, direction] of order) {
    const aValue = Number(a[key] ?? 0), bValue = Number(b[key] ?? 0);
    if (aValue !== bValue) return (aValue - bValue) * direction;
  }
  return 0;
}

// Keep at most one local rules VM per run, never a previous observation,
// reconstructed card pool, or search tree. Reinitialize the simulation RNG
// before making synthetic cards; initial() itself uses a scoped RNG.
function createAdviser() {
  let current;
  function acquire(chapterId, seed) {
    if (!current || current.seed !== seed || current.chapterId !== chapterId) {
      const game = createAdapter({ seed });
      current = { game, seed, chapterId, initialRng: game.engine.getRng() };
    }
    current.game.engine.setRng(current.initialRng);
    return current.game;
  }
  return (snapshot, options) => plan(snapshot, options, acquire);
}

function recommend(snapshot, options) {
  return createAdviser()(snapshot, options);
}

function plan(snapshot, {
  worlds = 16,
  seed = WORLD_SEED_SALT,
  allowFocus = true,
  immediateViolationVeto = false,
  missedStopVeto = true,
  stopReachabilityMaxExpanded = 256,
  fe151ObjectiveFirst = false,
  fe151MarginFirst = false,
  fe151Horizon = 6,
  fe151LifeSlack = 0,
  fe151SequenceSearch = false,
  fe151SequenceDepth = 12,
  fe151SequenceBeam = 2,
  fe151SequenceBudget = 2048,
  fe151PositiveMarginVeto = false,
  fe151PositiveMarginAllWorlds = false
} = {}, acquire) {
  if (!Number.isInteger(worlds) || worlds < 2 || worlds > 128) {
    throw new Error('worlds must be between 2 and 128');
  }
  if (!Number.isInteger(fe151Horizon) || fe151Horizon < 6 || fe151Horizon > 16) {
    throw new Error('fe151Horizon must be between 6 and 16');
  }
  if (!Number.isFinite(fe151LifeSlack) || fe151LifeSlack < 0 || fe151LifeSlack > 100) {
    throw new Error('fe151LifeSlack must be between 0 and 100');
  }
  if (!Number.isInteger(fe151SequenceDepth) || fe151SequenceDepth < 6 || fe151SequenceDepth > 16 ||
      !Number.isInteger(fe151SequenceBeam) || fe151SequenceBeam < 1 || fe151SequenceBeam > 8 ||
      !Number.isInteger(fe151SequenceBudget) || fe151SequenceBudget < 64 || fe151SequenceBudget > 20000) {
    throw new Error('invalid FE151 sequence-search parameters');
  }
  const gameAdapter = acquire(snapshot.chapterId, seed || WORLD_SEED_SALT);
  // Nodes are immutable after construction: apply() clones before advancing.
  // Dropping the map after this decision prevents stale moves across turns.
  const moves = new WeakMap();
  const adapter = {
    ...gameAdapter,
    handScores: new Map(),
    actions(node) {
      if (!moves.has(node)) {
        const legal = gameAdapter.actions(node);
        moves.set(node, allowFocus ? legal : legal.filter(action => action.kind !== 'focus'));
      }
      return moves.get(node);
    }
  };
  const chapter = adapter.engine.md.get('chapters', snapshot.chapterId);
  if (!chapter || !SUPPORTED_FIELD_EFFECTS.has(chapter.fieldEffectId) ||
      snapshot.fieldEffectId !== chapter.fieldEffectId) {
    throw new Error('No fair model for this chapter/state');
  }
  if (chapter.fieldEffectId === 151 && !SUPPORTED_FE151_CHAPTERS.has(snapshot.chapterId)) {
    throw new Error('No fair model for this chapter/state');
  }
  if (chapter.fieldEffectId === 151 &&
      (!Array.isArray(snapshot.enemyHand) ||
        snapshot.enemyHand.length !== snapshot.enemy?.handCount ||
        snapshot.enemyHand.length === 0)) {
    throw new Error('FE151 requires the complete player-visible enemy hand');
  }
  const pool = knownInitialPool(adapter, snapshot.chapterId, {
    life: snapshot.player?.maxLife, skills: snapshot.player?.skillIds || []
  });
  const root = buildPublicRoot(adapter, snapshot, pool);
  const fieldEffectId = root.state.fieldEffect?.id;
  const prioritizeViolationObjective =
    root.state.enemy.breakConditions[0]?.type === 'sephyRuleViolation';
  const prioritizePokerObjective = fieldEffectId === 151 && !!fe151ObjectiveFirst;
  const prioritizePokerMargin = fieldEffectId === 151 && !!fe151MarginFirst;
  const useImmediateViolationVeto = !!immediateViolationVeto && !prioritizeViolationObjective;
  const useMissedStopVeto = !!missedStopVeto && !prioritizeViolationObjective;
  const fingerprint = observationKey(snapshot);
  const baseSeed = Number.parseInt(fingerprint.slice(0, 8), 16) >>> 0;
  const particles = [];
  for (let lane = 0; lane < worlds; lane++) {
    const node = adapter.cloneNode(root);
    node.rng = seedFor(seedFor(baseSeed, lane), seed);
    const shuffled = shuffle(node.state.deck.cards.slice(), xorshift(seedFor(baseSeed ^ seed, lane)));
    const hiddenDiscardCount = Number(node.hiddenDiscardCount || 0);
    node.state.discard.cards = shuffled.slice(0, hiddenDiscardCount);
    node.state.deck.cards = shuffled.slice(hiddenDiscardCount);
    delete node.hiddenDiscardCount;
    particles.push(node);
  }

  const rootActions = policyActions(adapter, particles[0]);
  const labels = rootActions.map(action => publicActionKey(action, particles[0]));
  if (!labels.length) return { action: null, reason: 'no-legal-actions', worlds };
  const legal = particles.map(node => policyActions(adapter, node).map(action => publicActionKey(action, node)));
  if (legal.some(actions => JSON.stringify(actions) !== JSON.stringify(labels))) {
    return { action: null, reason: 'legal-actions-vary-across-publicly-identical-worlds', worlds };
  }

  const sequenceBudgetPerRootAction = fe151SequenceSearch
    ? Math.max(1, Math.floor(fe151SequenceBudget / rootActions.length))
    : 0;
  let sequenceTransitionEvaluations = 0;
  let sequenceBudgetCapped = false;
  let transitionEvaluations = 0;
  const rows = rootActions.map((action, index) => {
    const beforeViolations = particles.map(node =>
      Number(node.state.fieldEffect?.memory?.violationCount || 0));
    const rootShowdownMargins = action.kind === 'endTurn'
      ? particles.map(node => getShowdownMargin(adapter, node))
      : null;
    const perWorld = particles.map(node => {
      const laneAction = policyActions(adapter, node).find(candidate => publicActionKey(candidate, node) === labels[index]);
      if (!laneAction) throw new Error('A shared public action was absent from a latent world');
      return adapter.apply(node, laneAction);
    });
    const immediateViolationDeltas = perWorld.map((node, lane) =>
      Number(node.state.fieldEffect?.memory?.violationCount || 0) - beforeViolations[lane]);
    const maxContinuationActionsPerWorld = fieldEffectId === 151 ? fe151Horizon : 6;
    const rolloutOptions = {
      immediateViolationVeto: useImmediateViolationVeto,
      missedStopVeto: useMissedStopVeto,
      prioritizeViolationObjective,
      prioritizePokerObjective,
      prioritizePokerMargin,
      pokerLifeSlack: fe151LifeSlack,
      maxExpanded: stopReachabilityMaxExpanded
    };
    const rolled = fieldEffectId === 151 && fe151SequenceSearch
      ? rolloutCurrentTurnSequence(adapter, perWorld, snapshot.turn, rolloutOptions, {
        maxDepth: fe151SequenceDepth,
        beamWidth: fe151SequenceBeam,
        maxExpanded: sequenceBudgetPerRootAction,
        initialShowdownMargins: rootShowdownMargins || perWorld.map(() => null)
      })
      : rolloutCurrentTurn(adapter, perWorld, snapshot.turn, rolloutOptions,
        maxContinuationActionsPerWorld);
    if (fieldEffectId === 151 && fe151SequenceSearch) {
      sequenceTransitionEvaluations += rolled.transitionEvaluations;
      sequenceBudgetCapped ||= !!rolled.capped;
    }
    transitionEvaluations += perWorld.length + rolled.transitionEvaluations;
    const outcomes = rolled.states.map((node, lane) => {
      const outcome = summarize(adapter, node);
      const pokerMargin = Number.isFinite(rootShowdownMargins?.[lane])
        ? rootShowdownMargins[lane] : rolled.showdownMargins?.[lane];
      if (Number.isFinite(pokerMargin)) {
        outcome.pokerMargin = pokerMargin;
      }
      return outcome;
    });
    return {
      label: labels[index],
      action: publicAction(action, particles[0]),
      description: describeAction(action, particles[0], adapter.engine.md),
      immediateViolationDeltas,
      rootSuccessors: perWorld,
      aggregate: aggregate(outcomes),
      worlds: outcomes
    };
  });
  const eligibleRows = rows.slice();
  let missedStopVetoApplied = false;
  const rootState = particles[0].state;
  if (useMissedStopVeto && rootState.fieldEffect?.id === 14 &&
      rootState.fieldEffect.memory.ruleMap.noTurnEndExcept4 === true &&
      ![4, 8].includes(rootState.board.cards.length) &&
      eligibleRows.some(row => row.action.kind === 'endTurn')) {
    const endTurnRow = eligibleRows.find(row => row.action.kind === 'endTurn');
    const safeAlternativeExists = eligibleRows.some(row =>
      row.action.kind !== 'endTurn' &&
      row.immediateViolationDeltas.every((delta, index) =>
        delta <= endTurnRow.immediateViolationDeltas[index]) &&
      canReachSharedLegalStop(adapter, row.rootSuccessors, {
        maxExpanded: stopReachabilityMaxExpanded,
        violationBudgets: endTurnRow.immediateViolationDeltas.map((delta, index) =>
          delta - row.immediateViolationDeltas[index])
      }) === true);
    if (safeAlternativeExists) {
      for (let index = eligibleRows.length - 1; index >= 0; index--) {
        if (eligibleRows[index].action.kind === 'endTurn') eligibleRows.splice(index, 1);
      }
      missedStopVetoApplied = true;
    }
  }
  let pokerMarginVetoApplied = false;
  let pokerMarginVetoRejected = 0;
  if (fieldEffectId === 151 && fe151PositiveMarginVeto) {
    const veto = applyFe151PositiveMarginVeto(eligibleRows, fe151LifeSlack, {
      requireAllWorldsPositive: fe151PositiveMarginAllWorlds
    });
    eligibleRows.splice(0, eligibleRows.length, ...veto.rows);
    pokerMarginVetoApplied = veto.applied;
    pokerMarginVetoRejected = veto.rejected;
  }
  const selectedRoot = chooseByImmediateViolationRisk(eligibleRows.map(row => ({
    ...row,
    score: row.aggregate
  })), useImmediateViolationVeto, {
    prioritizeViolationObjective,
    prioritizePokerObjective,
    prioritizePokerMargin,
    pokerLifeSlack: fe151LifeSlack
  });
  const selected = selectedRoot.selected;
  return {
    action: selected.action,
    description: selected.description,
    chapterId: snapshot.chapterId,
    turn: snapshot.turn,
    worlds,
    transitionEvaluations,
    policy: 'shared observation-branching rollout within the current turn',
    posterior: snapshot.fieldEffectId === 151
      ? 'visible FE151 enemy hand; hidden deck/discard partition is uniform; enemy-hand selection bias and prior draws are not conditioned'
      : 'unconditioned-uniform-remaining-multiset; public history is incomplete',
    maxContinuationActionsPerWorld: fieldEffectId === 151 ? fe151Horizon : 6,
    sequenceSearch: fieldEffectId === 151 && fe151SequenceSearch ? {
      enabled: true,
      depth: fe151SequenceDepth,
      beam: fe151SequenceBeam,
      budget: fe151SequenceBudget,
      budgetPerRootAction: sequenceBudgetPerRootAction,
      transitionEvaluations: sequenceTransitionEvaluations,
      capped: sequenceBudgetCapped
    } : { enabled: false },
    immediateViolationVeto: {
      enabled: useImmediateViolationVeto,
      applied: selectedRoot.applied,
      rejectedRootActions: selectedRoot.vetoed
    },
    pokerLifeGate: {
      enabled: prioritizePokerObjective || prioritizePokerMargin,
      lifeSlack: fe151LifeSlack,
      applied: !!selectedRoot.pokerLifeGateApplied,
      rejectedRootActions: selectedRoot.riskGated
    },
    pokerMarginVeto: {
      enabled: fieldEffectId === 151 && fe151PositiveMarginVeto,
      requireAllWorldsPositive: fe151PositiveMarginAllWorlds,
      applied: pokerMarginVetoApplied,
      rejectedRootActions: pokerMarginVetoRejected
    },
    missedStopVeto: {
      enabled: useMissedStopVeto,
      applied: missedStopVetoApplied,
      maxExpanded: stopReachabilityMaxExpanded
    },
    objectiveSelection: prioritizeViolationObjective
      ? 'sephyRuleViolation-survival-then-progress'
      : prioritizePokerMargin ? `FE151-showdown-margin-life-slack-${fe151LifeSlack}`
        : prioritizePokerObjective ? `FE151-pokatoro-progress-life-slack-${fe151LifeSlack}` : 'default',
    estimate: selected.aggregate,
    alternatives: rows.map(({ action, description, aggregate: score, immediateViolationDeltas }) => ({
      action,
      description,
      score,
      immediateViolationDeltas,
      vetoedMissedStop: missedStopVetoApplied && action.kind === 'endTurn',
      vetoed: !!immediateViolationVeto && selectedRoot.applied &&
        !immediateViolationDeltas.every(delta => delta <= 0)
    }))
  };
}

module.exports = {
  createAdviser,
  recommend,
  observationKey,
  buildPublicRoot,
  knownInitialPool,
  getShowdownMargin,
  chooseByImmediateViolationRisk,
  applyFe151PositiveMarginVeto,
  canReachSharedLegalStop
};

'use strict';
// This function is evaluated through the local debugger. It never patches the game archive.
function installBridge(encodeGraph) {
  function rootInstance() {
    const container = document.querySelector('#window');
    return container?._vnode?.component || container?.__vue_app__?._instance;
  }
  function findBattle() {
    const visited = new Set();
    function visit(v) {
      if (!v || visited.has(v)) return null;
      visited.add(v);
      if (Array.isArray(v)) { for (const x of v) { const found = visit(x); if (found) return found; } return null; }
      const instance = v.component || (v.proxy ? v : null);
      if (instance?.proxy && typeof instance.proxy.loadGame === 'function' && instance.proxy.state) return instance.proxy;
      return visit(instance?.subTree) || visit(v.children) || visit(v.suspense?.activeBranch);
    }
    return visit(rootInstance());
  }
  function gameStore() {
    const app = document.querySelector('#window')?.__vue_app__;
    const provides = app?._context?.provides || {};
    for (const k of Reflect.ownKeys(provides)) {
      const value = provides[k];
      const globalStore = value?._s?.get?.('global');
      if (globalStore) return globalStore;
    }
    const battle = findBattle();
    if (battle?.store) return battle.store;
    throw new Error('Mounted Queens X Pinia store not found');
  }
  function checkedState() {
    const battle = findBattle();
    if (!battle || battle.state !== window.state) throw new Error('No mounted battle bound to window.state');
    return battle.state;
  }
  function snapshot() {
    const state = checkedState();
    return { schema: 1, game: 'QueensX', viewBound: true, capturedAt: new Date().toISOString(),
      chapterId: state.chapterId, phase: state.phase, turn: state.turn,
      result: state.isGameEnd() ? state.isWin() ? 'win' : 'lose' : null,
      graph: encodeGraph(state) };
  }
  function publicSnapshot() {
    const state = checkedState();
    const primitive = value => ['string', 'number', 'boolean'].includes(typeof value) ? value : null;
    const card = value => ({
      n: value.n,
      suit: value.suit,
      option: primitive(value.option),
      buffs: Array.isArray(value.buffs) ? value.buffs.map(primitive) : [],
      effectId: primitive(value.effectId),
      charmLevel: value.charmLevel ?? null
    });
    const member = value => value ? {
      life: value.life ?? null,
      maxLife: value.maxLife ?? null,
      maxMp: value.maxMp ?? null,
      mp: value.mp ?? null,
      currentAtk: value.currentAtk ?? null,
      originalAtk: value.originalAtk ?? null,
      reduceAtkPerCombo: value.reduceAtkPerCombo ?? null,
      stunTurn: value.stunTurn ?? null,
      handCount: Array.isArray(value.hand?.cards) ? value.hand.cards.length : null,
      skillIds: (value.skillIds || []).slice(),
      buffs: value.buffState.buffs.map(buff => ({
        id: buff.master?.id ?? buff.id ?? null,
        value: primitive(buff.value),
        restTurn: primitive(buff.restTurn)
      })),
      usedSkills: { ...(value.usedSkillCountMap || {}) }
    } : null;
    const fieldEffect = state.fieldEffect;
    let publicFieldMemory = null;
    if (fieldEffect?.id === 14) {
      publicFieldMemory = {
        ruleMap: { ...fieldEffect.memory.ruleMap },
        carma: primitive(fieldEffect.memory.carma),
        violationCount: primitive(fieldEffect.memory.violationCount)
      };
    } else if (fieldEffect?.id === 15) {
      const numericTable = table => Object.fromEntries(
        Object.entries(table || {}).filter(([, value]) => Number.isFinite(value)));
      publicFieldMemory = {
        payoutTable: numericTable(fieldEffect.memory.payoutTable),
        payoutGrowthTable: numericTable(fieldEffect.memory.payoutGrowthTable),
        enemyPayoutTable: numericTable(fieldEffect.memory.enemyPayoutTable),
        enemyPayoutGrowthTable: numericTable(fieldEffect.memory.enemyPayoutGrowthTable)
      };
    } else if (fieldEffect?.id === 151) {
      const numericTable = table => Object.fromEntries(
        Object.entries(table || {}).filter(([, value]) => Number.isFinite(value)));
      publicFieldMemory = {
        payoutTable: numericTable(fieldEffect.memory.payoutTable),
        payoutGrowthTable: numericTable(fieldEffect.memory.payoutGrowthTable),
        enemyPayoutTable: numericTable(fieldEffect.memory.enemyPayoutTable),
        enemyPayoutGrowthTable: numericTable(fieldEffect.memory.enemyPayoutGrowthTable)
      };
    }
    return {
      schema: 1,
      game: 'QueensX',
      observation: 'player-visible',
      capturedAt: new Date().toISOString(),
      chapterId: state.chapterId,
      phase: state.phase,
      turn: state.turn,
      result: state.isGameEnd() ? state.isWin() ? 'win' : 'lose' : null,
      player: member(state.player),
      hand: state.player.hand.cards.map(card),
      enemy: member(state.enemy),
      enemyHand: fieldEffect?.id === 151 ? state.enemy.hand.cards.map(card) : [],
      board: state.board.cards.map(card),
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
      fieldEffectMemory: publicFieldMemory,
      totalCardCount: state.totalCardCount,
      sendCardCountThisTurn: state.sendCardCountThisTurn,
      focusBreakLevel: state.focusBreakLevel,
      focusBreakUsed: !!state.focusBreakUsed,
      focusBreakSkillIds: (state.focusBreakSkillIds || []).slice(),
      interaction: {
        selectingSkillTarget: !!state.uiState?.selectSkillTarget,
        selectingSkillId: state.uiState?.selectingSkillId ?? null,
        skillUsedCountThisTurn: state.uiState?.skillUsedCountThisTurn ?? 0
      }
    };
  }
  function stateFingerprint(state) {
    const member = m => ({ life: m.life, maxLife: m.maxLife, mp: m.mp,
      hand: m.hand.cards.map(c => [c.id, c.n, c.suit, c.option, c.buffs, c.charmLevel]),
      buffs: m.buffState.buffs.map(b => [b.master?.id, b.value, b.restTurn]), used: m.usedSkillCountMap });
    return JSON.stringify({ phase: state.phase, turn: state.turn, player: member(state.player), enemy: member(state.enemy),
      board: state.board.cards.map(c => c.id), deck: state.deck.cards.map(c => c.id),
      conds: state.enemy.breakConditions.map(c => [c.type, c.count]),
      fe: [state.fieldEffect?.skillId, state.fieldEffect?.usedCount, encodeGraph(state.fieldEffect?.memory)],
      focus: [state.focusBreakLevel, state.focusBreakUsed] });
  }
  function publicFingerprint() {
    const { capturedAt, ...visible } = publicSnapshot();
    return JSON.stringify(visible);
  }
  function exec(action, expected, fingerprint = stateFingerprint) {
    const state = checkedState();
    if (expected && (state.chapterId !== expected.chapterId || state.epoch !== expected.epoch ||
        state.actionCount !== expected.actionCount || state.turn !== expected.turn || state.phase !== expected.phase ||
        state.player.life !== expected.life || state.player.mp !== expected.mp)) {
      throw new Error('Battle changed after planning; read a new snapshot');
    }
    if (state.isGameEnd()) throw new Error('Battle already ended');
    if (state.uiState?.selectSkillTarget) throw new Error('Finish or cancel the pending skill-target selection first');
    const before = fingerprint(state);
    switch (action.kind) {
      case 'play': {
        const card = state.player.hand.cards.find(c => c.id === action.cardId);
        if (!card) throw new Error('Planned card is no longer in hand');
        state.controller.operate('selectCardByCardId', card.id, false); break;
      }
      case 'skill': case 'fe':
        state.controller.operate('invokeSkill', action.id, action.targetId); break;
      case 'endTurn': state.controller.operate('manualNextPhase'); break;
      case 'reward': state.controller.operate('decideLevelUpReward', action.id); break;
      case 'bigMagic': state.controller.operate('invokeBigMagic'); break;
      case 'focus': state.controller.operate('invokeFocusBreakSkill', action.id); break;
      default: throw new Error('Unsupported live action: ' + action.kind);
    }
    return { dispatched: fingerprint(state) !== before, phase: state.phase, turn: state.turn };
  }
  function execPublic(action, expectedPublicState) {
    const state = checkedState();
    if (!action || !Number.isInteger(action.handIndex) && action.kind === 'play') {
      throw new Error('Public play actions require a hand index');
    }
    const current = publicSnapshot();
    delete current.capturedAt;
    if (JSON.stringify(current) !== JSON.stringify(expectedPublicState)) {
      throw new Error('Visible battle changed after planning; read a new observation');
    }
    const internalGuard = {
      chapterId: state.chapterId,
      epoch: state.epoch,
      actionCount: state.actionCount,
      phase: state.phase,
      turn: state.turn,
      life: state.player.life,
      mp: state.player.mp
    };
    let engineAction = action;
    if (action.kind === 'play') {
      const card = state.player.hand.cards[action.handIndex];
      if (!card) throw new Error('Visible hand index is no longer available');
      engineAction = { kind: 'play', cardId: card.id };
    } else if ((action.kind === 'skill' || action.kind === 'fe') && Number.isInteger(action.targetHandIndex)) {
      const targetHand = action.enemyTarget ? state.enemy.hand.cards : state.player.hand.cards;
      const target = targetHand[action.targetHandIndex];
      if (!target) throw new Error('Visible skill target index is no longer available');
      engineAction = { kind: action.kind, id: action.id, targetId: target.id };
    }
    return exec(engineAction, internalGuard, publicFingerprint);
  }
  async function load(chapterId) {
    if (!Number.isSafeInteger(chapterId)) throw new Error('Invalid chapter ID');
    const store = gameStore();
    // Remount through the real scene, including when retrying the same chapter.
    if (store.scene === 'inGame') { store.setScene('menu'); await new Promise(r => setTimeout(r, 150)); }
    store.setScene('inGame', { chapterId });
    await new Promise(r => setTimeout(r, 700));
    const battle = findBattle();
    if (!battle || battle.state.chapterId !== chapterId || battle.state !== window.state) throw new Error('Requested battle did not mount');
    if (battle.state.phase === 'unstarted') battle.startGame();
    return { loaded: chapterId, viewBound: true };
  }
  window.__qxBridge = { snapshot, publicSnapshot, exec, execPublic, load,
    status: () => ({ title: document.title, scene: gameStore().scene, battle: !!findBattle() }) };
  return window.__qxBridge.status();
}
module.exports = { installBridge };

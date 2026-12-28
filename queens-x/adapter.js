'use strict';

const { createEngine } = require('./engine');

const DECISION_PHASES = new Set(['player_select', 'level_up']);
const MAX_PHASE_TRANSITIONS = 128;
const MAX_CONTINUE_TICKS = 512;
const COSMETIC_STATE_KEYS = new Set([
  'soundManager', 'fragmentManager', 'achievement', 'uiState', 'actionCount', 'epoch'
]);

function unsupported(message) {
  const error = new Error(`Unsupported Queens X state/action: ${message}`);
  error.code = 'QUEENS_X_UNSUPPORTED';
  return error;
}

// Clone a complete model graph while retaining Queens X prototypes, aliases and
// cycles. Functions/prototypes belong to the isolated engine realm and are
// intentionally shared; all mutable instance data is copied.
//
// The copy uses plain assignment instead of descriptor copying because every
// own data property in these graphs is writable, configurable and enumerable,
// and the only non-enumerable own property is Array#length, which the array
// allocation already reproduces. bench-clone.js re-checks that claim on each
// state it measures and proves the result is graph- and key-identical.
//
// Anything non-extensible (frozen or sealed, object or array) still goes through
// the original descriptor copy. Assignment would silently loosen its
// writable/configurable flags — that regression was caught by
// test-clone-paths.js for frozen arrays and is now covered for both shapes.
// Note the copy is a new extensible object either way, exactly as before: the
// fallback reproduces per-property flags, not the source's extensibility.
const OBJECT_TO_STRING = Object.prototype.toString;
const hasOwn = Object.prototype.hasOwnProperty;

function cloneGraph(root, sharedReadonly = null) {
  const seen = new Map();

  function cloneDescriptors(value, target) {
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === 'length') continue;
      if (ArrayBuffer.isView(value) && typeof key === 'string' && /^\d+$/.test(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (hasOwn.call(descriptor, 'value')) descriptor.value = clone(descriptor.value);
      try {
        Object.defineProperty(target, key, descriptor);
      } catch (error) {
        if (!(ArrayBuffer.isView(value) && typeof key === 'string' && /^\d+$/.test(key))) throw error;
      }
    }
  }

  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (sharedReadonly && sharedReadonly.has(value)) return value;
    const memo = seen.get(value);
    if (memo !== undefined) return memo;

    if (Array.isArray(value)) {
      const length = value.length;
      const target = new Array(length);
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Array.prototype) Object.setPrototypeOf(target, prototype);
      seen.set(value, target);
      // A frozen/sealed array has non-writable index descriptors. Assignment
      // would silently loosen them, so keep the descriptor copy for those.
      if (!Object.isExtensible(value)) {
        cloneDescriptors(value, target);
        return target;
      }
      const keys = Object.keys(value);
      // Object.keys lists canonical integer indices first, ascending, then any
      // other string keys. Requiring the count to equal length and the endpoints
      // to be "0" and String(length-1) therefore proves the indices are exactly
      // 0..length-1 with no holes and no extra own enumerable keys.
      if (keys.length === length && (length === 0 || (keys[0] === '0' && keys[length - 1] === String(length - 1)))) {
        for (let index = 0; index < length; index++) target[index] = clone(value[index]);
        return target;
      }
      for (let index = 0; index < keys.length; index++) {
        const key = keys[index];
        if (key === '__proto__') {
          Object.defineProperty(target, key, {
            value: clone(value[key]), enumerable: true, writable: true, configurable: true
          });
        } else {
          target[key] = clone(value[key]);
        }
      }
      return target;
    }

    const tag = OBJECT_TO_STRING.call(value);
    let target;
    if (tag === '[object Map]') {
      target = new value.constructor();
      seen.set(value, target);
      for (const [key, entry] of value.entries()) target.set(clone(key), clone(entry));
      return target;
    }
    if (tag === '[object Set]') {
      target = new value.constructor();
      seen.set(value, target);
      for (const entry of value.values()) target.add(clone(entry));
      return target;
    }
    if (tag === '[object Date]') {
      target = new value.constructor(value.getTime());
    } else if (tag === '[object RegExp]') {
      target = new value.constructor(value.source, value.flags);
      target.lastIndex = value.lastIndex;
    } else if (tag === '[object ArrayBuffer]') {
      target = value.slice(0);
    } else if (tag === '[object DataView]') {
      const buffer = clone(value.buffer);
      target = new value.constructor(buffer, value.byteOffset, value.byteLength);
    } else if (ArrayBuffer.isView(value)) {
      return new value.constructor(value);
    } else {
      target = Object.create(Object.getPrototypeOf(value));
    }
    seen.set(value, target);

    if (tag !== '[object Object]' || !Object.isExtensible(value)) {
      cloneDescriptors(value, target);
      return target;
    }
    const keys = Object.keys(value);
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index];
      if (key === '__proto__') {
        Object.defineProperty(target, key, {
          value: clone(value[key]), enumerable: true, writable: true, configurable: true
        });
      } else {
        target[key] = clone(value[key]);
      }
    }
    return target;
  }
  return clone(root);
}

function safeJsonValue(value, seen = new Set()) {
  if (value === null || value === undefined) return value === undefined ? null : null;
  const type = typeof value;
  if (type === 'string' || type === 'number' || type === 'boolean') return value;
  if (type === 'bigint') return String(value);
  if (type === 'function' || type === 'symbol') return undefined;
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  let result;
  if (Array.isArray(value)) {
    result = value.map(item => {
      const next = safeJsonValue(item, seen);
      return next === undefined ? null : next;
    });
  } else if (Object.prototype.toString.call(value) === '[object Map]') {
    result = Array.from(value.entries(), ([key, item]) => [safeJsonValue(key, seen), safeJsonValue(item, seen)]);
  } else if (Object.prototype.toString.call(value) === '[object Set]') {
    result = Array.from(value.values(), item => safeJsonValue(item, seen));
  } else {
    result = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) continue;
      const next = safeJsonValue(descriptor.value, seen);
      if (next !== undefined) result[key] = next;
    }
  }
  seen.delete(value);
  return result;
}

function cardView(card) {
  return {
    id: card.id,
    n: card.n,
    suit: card.suit,
    option: card.option,
    buffs: Array.isArray(card.buffs) ? card.buffs.slice() : [],
    effectId: card.effectId,
    charmLevel: card.charmLevel
  };
}

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
  return out;
}

// MEASURED AND REVERTED: a hand-written canonical serializer (recursive string building that
// skipped `stable`'s intermediate clone) produced byte-identical keys but was SLOWER --
// 0.402 ms/call vs 0.296 ms/call, whole game 13.59 s -> 15.67 s. V8's JSON.stringify plus a
// sorted clone beats manual string concatenation here; this repeats the earlier "single-pass
// serializer" result (STATE_COPY_PERF). Do not re-propose it without new evidence.

function createAdapter({ seed = 1, life = 100, skills = [] } = {}) {
  const engine = createEngine(seed);
  const X = engine.X;
  const md = engine.md;
  // The original Achievement index is built once and only read by judge modules.
  // Share only this deeply frozen metadata; cards, counters and rule tables still clone.
  const sharedReadonly = new WeakSet();
  function registerAchievementIndex(state) {
    const index = state.achievement && state.achievement.typeToKeysMap;
    if (!index || sharedReadonly.has(index)) return;
    const rows = Object.values(index);
    if (!rows.every(row => Array.isArray(row) && row.every(key => key === null || typeof key !== 'object' && typeof key !== 'function'))) {
      throw unsupported('unexpected Achievement metadata shape');
    }
    for (const row of rows) { Object.freeze(row); sharedReadonly.add(row); }
    Object.freeze(index);
    sharedReadonly.add(index);
  }
  const classes = X.__classes || X;
  const getClass = name => classes[name] || X[name];
  function assertInstance(value, className, where) {
    const Ctor = getClass(className);
    if (typeof Ctor === 'function' && !(value instanceof Ctor)) {
      throw unsupported(`${where} is not an original ${className} instance`);
    }
  }
  function assertStateGraph(state, where = 'state') {
    assertInstance(state, 'State', where);
    assertInstance(state.controller, 'Controller', `${where}.controller`);
    assertInstance(state.player, 'Member', `${where}.player`);
    assertInstance(state.enemy, 'Member', `${where}.enemy`);
    for (const [name, field] of [['deck', state.deck], ['discard', state.discard], ['board', state.board],
      ['player.hand', state.player.hand], ['enemy.hand', state.enemy.hand]]) {
      assertInstance(field, 'Field', `${where}.${name}`);
      for (const [idx, card] of field.cards.entries()) assertInstance(card, 'Card', `${where}.${name}.cards[${idx}]`);
    }
    for (const [idx, condition] of state.enemy.breakConditions.entries()) {
      assertInstance(condition, 'BreakCondition', `${where}.enemy.breakConditions[${idx}]`);
    }
    if (state.fieldEffect) assertInstance(state.fieldEffect, 'FieldEffect', `${where}.fieldEffect`);
  }
  const initialSeed = (Number(seed) >>> 0) || 1;

  function withRng(rng, fn) {
    const previous = engine.getRng();
    engine.setRng(rng);
    try {
      const value = fn();
      return { value, rng: engine.getRng() };
    } catch (error) {
      try { error.engineRng = engine.getRng(); } catch (_) {}
      throw error;
    } finally {
      engine.setRng(previous);
    }
  }

  function clearCosmetics(state) {
    if (state.fragmentManager && Array.isArray(state.fragmentManager.fragments)) {
      state.fragmentManager.fragments.length = 0;
    }
    if (state.soundManager && typeof state.soundManager.flush === 'function') state.soundManager.flush();
  }

  function diagnose(error, state, action) {
    const detail = error && error.message ? error.message : String(error);
    const phase = state && state.phase ? state.phase : 'unknown';
    const wrapped = new Error(`Queens X ${action || 'transition'} failed in phase ${phase}: ${detail}`);
    wrapped.code = error && error.code ? error.code : 'QUEENS_X_ENGINE_ERROR';
    wrapped.cause = error;
    wrapped.diagnostics = {
      phase,
      engineRng: error && error.engineRng != null ? error.engineRng : engine.getRng(),
      engineMessages: engine.messages.slice(),
      bundleSha256: engine.sha256
    };
    return wrapped;
  }

  function advanceToDecision(state) {
    const psm = new X.PhaseStateMachine();
    for (let transition = 0; transition < MAX_PHASE_TRANSITIONS; transition++) {
      if (state.isGameEnd()) return state;
      if (DECISION_PHASES.has(state.phase)) return state;
      const startingPhase = state.phase;
      const module = psm.getPhaseModule(startingPhase);
      if (!module) throw unsupported(`no original phase module for phase "${startingPhase}"`);

      if (typeof module.needsContinue === 'function') {
        if (typeof module.continue !== 'function') {
          throw unsupported(`phase "${startingPhase}" needs continuation but has no original continue()`);
        }
        // Mirror the original PhaseMover exactly:
        //   onUpdatePhase: needsContinue(state, 1) ? schedule continue(1) : nextPhase
        //   continue(tick): continue(tick) THEN needsContinue(state, tick) schedules tick+1
        // So the gate is only consulted once, at the entry, for tick 1. Later ticks are
        // reached because the previous tick asked to continue. PhaseShowdown applies its
        // damage inside tick 5 while needsContinue(5) is already false; treating
        // needsContinue as a per-tick entry gate would silently drop every showdown
        // (confirmed against the real game: 1503 objective 200 -> 185).
        let tick = 1;
        let ticks = 0;
        if (module.needsContinue(state, 1)) {
          for (;;) {
            if (state.phase !== startingPhase) break;
            if (++ticks > MAX_CONTINUE_TICKS) {
              throw unsupported(`phase "${startingPhase}" exceeded ${MAX_CONTINUE_TICKS} original continue ticks`);
            }
            const result = module.continue(state, state.controller, tick);
            void result;
            if (state.isGameEnd() || state.phase !== startingPhase) break;
            if (!module.needsContinue(state, tick)) break;
            tick += 1;
          }
        }
      }

      if (state.isGameEnd()) return state;
      if (DECISION_PHASES.has(state.phase)) return state;
      if (state.phase !== startingPhase) continue;
      if (typeof module.nextPhase !== 'function') {
        throw unsupported(`phase "${startingPhase}" has no original nextPhase()`);
      }

      state.controller.operate('autoNextPhase');
      if (state.phase === startingPhase) {
        throw unsupported(`original controller did not advance phase "${startingPhase}"`);
      }
    }
    throw unsupported(`more than ${MAX_PHASE_TRANSITIONS} phase transitions before a decision`);
  }

  function initial(chapterId, overrides = {}) {
    const customBundle = overrides.customBundle || null;
    const effectiveChapterId = customBundle && customBundle.chapter && customBundle.chapter.id != null
      ? customBundle.chapter.id : chapterId;
    if (!customBundle && !md.get('chapters', effectiveChapterId)) {
      throw unsupported(`unknown chapter id ${String(effectiveChapterId)}`);
    }
    if (customBundle && (!customBundle.chapter || customBundle.chapter.id == null)) {
      throw unsupported('customBundle must contain chapter.id and a complete original chapter record');
    }
    const effectiveLife = overrides.life == null
      ? (customBundle && customBundle.life != null ? customBundle.life : life)
      : overrides.life;
    const effectiveSkills = overrides.skills == null
      ? (customBundle && Array.isArray(customBundle.playerSkillIds) && customBundle.playerSkillIds.length
        ? customBundle.playerSkillIds : skills)
      : overrides.skills;
    if (!Array.isArray(effectiveSkills)) throw unsupported('overrides.skills must be an array');

    let stateForDiagnostics = null;
    try {
      const result = withRng(initialSeed, () => {
        const state = new X.State(effectiveChapterId, effectiveSkills.slice(), effectiveLife, customBundle);
        stateForDiagnostics = state;
        assertInstance(state, 'State', 'initial state');
        assertInstance(state.controller, 'Controller', 'state.controller');
        state.controller.operate('setup');
        advanceToDecision(state);
        assertStateGraph(state, 'initialized state');
        registerAchievementIndex(state);
        clearCosmetics(state);
        return state;
      });
      return { state: result.value, rng: result.rng };
    } catch (error) {
      throw diagnose(error, stateForDiagnostics, `initial(${String(effectiveChapterId)})`);
    }
  }

  function resolveSkillTargets(state, skill, kind) {
    const candidates = [];
    if (!state.skillFacade.canInvoke(state, state.player, skill.id, null)) return candidates;
    if (skill.hasReference) {
      const enemyTarget = !!skill.isSelectEnemyCard;
      const hand = enemyTarget ? state.enemy.hand.cards : state.player.hand.cards;
      for (let idx = 0; idx < hand.length; idx++) {
        const card = hand[idx];
        if (state.skillFacade.canInvoke(state, state.player, skill.id, card.id)) {
          candidates.push(kind === 'fe'
            ? { kind, id: skill.id, targetId: card.id }
            : { kind, id: skill.id, targetId: card.id, enemyTarget });
        }
      }
      return candidates;
    }
    if (state.skillFacade.canInvoke(state, state.player, skill.id, null)) {
      candidates.push({ kind, id: skill.id });
    }
    return candidates;
  }

  function listActions(state) {
    if (state.isGameEnd()) return [];
    if (state.phase === 'player_select') {
      if (state.uiState?.selectSkillTarget) {
        throw unsupported('finish or cancel the pending skill-target selection before planning');
      }
      const actions = [];
      const hand = state.player.hand.cards;
      const stack = new X.Stack();
      for (let idx = 0; idx < hand.length; idx++) {
        const card = hand[idx];
        if (stack.isValid(state, card)) actions.push({ kind: 'play', cardId: card.id, idx });
      }
      actions.push({ kind: 'endTurn' });

      const playerSkillIds = Array.from(new Set(state.player.skillIds || []));
      for (const id of playerSkillIds) {
        const skill = md.get('skills', id);
        if (!skill || skill.isInstant || skill.isFieldEffect || skill.isBigMagic) continue;
        actions.push(...resolveSkillTargets(state, skill, 'skill'));
      }

      const fe = state.fieldEffect;
      if (fe && fe.skillId) {
        const skill = md.get('skills', fe.skillId);
        if (skill && skill.isFieldEffect && fe.restActivateCount(state) > 0) {
          actions.push(...resolveSkillTargets(state, skill, 'fe'));
        }
      }

      const module = fe && fe.module;
      if (module && typeof module.currentBigMagicSkillOrder === 'function' &&
          typeof module.currentBigMagicMaxInvokeCount === 'function' &&
          typeof module.currentBigMagicCost === 'function' &&
          typeof module.invokeBigMagic === 'function') {
        const order = module.currentBigMagicSkillOrder(state);
        const maxCount = module.currentBigMagicMaxInvokeCount(state);
        const usedCount = fe.memory && Number(fe.memory.invokedBigMagicThisTurnCount || 0);
        const cost = module.currentBigMagicCost(state);
        // A zero-cost spell is available even with negative MP (skill 503).
        if (Array.isArray(order) && order.length > 0 && usedCount < maxCount && (cost <= 0 || cost <= state.player.mp)) {
          actions.push({ kind: 'bigMagic' });
        }
      }

      if (state.focusBreakLevel >= state.focusBreakMax) {
        const actor = fe && fe.id === 55 ? state.enemy : state.player;
        for (const id of state.focusBreakSkillIds || []) {
          const skill = md.get('skills', id);
          if (skill && state.skillFacade.canInvoke(state, actor, id, null)) {
            actions.push({ kind: 'focus', id });
          }
        }
      }
      return actions;
    }

    if (state.phase === 'level_up') {
      const ids = state.fieldEffect && state.fieldEffect.memory
        ? (state.fieldEffect.memory.currentLevelUpRewardIds || []) : [];
      return [...ids.map(id => ({ kind: 'reward', id })), { kind: 'reward', id: null }];
    }
    throw unsupported(`actions requested in non-decision phase "${state.phase}"`);
  }

  function sameAction(candidate, requested) {
    if (!candidate || !requested || candidate.kind !== requested.kind) return false;
    switch (candidate.kind) {
      case 'play':
        return (requested.cardId == null || candidate.cardId === requested.cardId) &&
          (requested.idx == null || candidate.idx === requested.idx);
      case 'skill':
      case 'fe':
        return candidate.id === requested.id && candidate.targetId === requested.targetId &&
          !!candidate.enemyTarget === !!requested.enemyTarget;
      case 'focus':
        return candidate.id === requested.id;
      case 'reward':
        return candidate.id === (requested.id == null ? null : requested.id);
      case 'endTurn':
      case 'bigMagic':
        return true;
      default:
        return false;
    }
  }

  function actions(node) {
    if (!node || !node.state) throw unsupported('actions requires a {state,rng} node');
    try {
      assertStateGraph(node.state, 'actions node');
      const result = withRng(node.rng, () => listActions(node.state));
      return result.value;
    } catch (error) {
      throw diagnose(error, node.state, 'actions');
    }
  }

  function apply(node, action) {
    if (!node || !node.state) throw unsupported('apply requires a {state,rng} node');
    if (!action || typeof action.kind !== 'string') throw unsupported('action.kind is required');
    const state = cloneGraph(node.state, sharedReadonly);
    try {
      assertStateGraph(state, 'cloned apply node');
      const legal = withRng(node.rng, () => listActions(state)).value;
      if (!legal.some(candidate => sameAction(candidate, action))) {
        throw unsupported(`action ${JSON.stringify(action)} is not legal in phase "${state.phase}"`);
      }
      const result = withRng(node.rng, () => {
        const controller = state.controller;
        switch (action.kind) {
          case 'play': {
            const card = action.cardId == null ? state.player.hand.cards[action.idx] : state.player.hand.findByCardId(action.cardId);
            if (!card) throw unsupported(`play card not found (cardId=${String(action.cardId)}, idx=${String(action.idx)})`);
            controller.operate('selectCardByCardId', card.id, false);
            break;
          }
          case 'skill':
          case 'fe':
            // The targeted UI flow ends at Controller.invokeSkill. Calling that
            // original endpoint directly avoids modeling its transient card-selection UI.
            // It still runs SkillFacade.invoke, including FE counts/effects.
            controller.operate('invokeSkill', action.id, action.targetId == null ? null : action.targetId);
            break;
          case 'endTurn':
            controller.operate('manualNextPhase');
            break;
          case 'reward':
            controller.operate('decideLevelUpReward', action.id == null ? null : action.id);
            break;
          case 'bigMagic':
            controller.operate('invokeBigMagic');
            break;
          case 'focus':
            controller.operate('invokeFocusBreakSkill', action.id);
            break;
          default:
            throw unsupported(`unknown action kind "${action.kind}"`);
        }
        advanceToDecision(state);
        registerAchievementIndex(state);
        clearCosmetics(state);
        return state;
      });
      return { state: result.value, rng: result.rng };
    } catch (error) {
      throw diagnose(error, state, `apply(${action.kind})`);
    }
  }

  function view(node) {
    if (!node || !node.state) throw unsupported('view requires a {state,rng} node');
    const state = node.state;
    assertStateGraph(state, 'view node');
    const player = state.player;
    const enemy = state.enemy;
    const fe = state.fieldEffect;
    const skillsOut = (player.skillIds || []).map(id => {
      const skill = md.get('skills', id);
      return skill ? { id: skill.id, name: skill.name, cost: skill.cost, isFieldEffect: !!skill.isFieldEffect,
        isBigMagic: !!skill.isBigMagic, isCharacter: !!skill.isCharacter } : { id, name: null };
    });
    return {
      chapterId: state.chapterId,
      phase: state.phase,
      turn: state.turn,
      life: player.life,
      maxLife: player.maxLife,
      mp: player.mp,
      enemyMp: enemy.mp,
      enemyAtk: enemy.currentAtk,
      hand: player.hand.cards.map(cardView),
      board: state.board.cards.map(cardView),
      deck: state.deck.cards.map(cardView),
      discard: state.discard.cards.map(cardView),
      conds: enemy.breakConditions.map(condition => ({ type: condition.type, count: condition.count,
        maxCount: condition.maxCount, params: safeJsonValue(condition.params) })),
      fe: fe ? { id: fe.id, skillId: fe.skillId, usedCount: fe.usedCount,
        memory: safeJsonValue(fe.memory) } : null,
      skills: skillsOut,
      usedSkills: safeJsonValue(player.usedSkillCountMap || {})
    };
  }

  function key(node) {
    if (!node || !node.state) throw unsupported('key requires a {state,rng} node');
    // MEASURED, NO GAIN: memoizing key per node (WeakMap) was tried; the key-call volume barely
    // moved (13.3k calls, same 0.295 ms/call) because almost every call is on a distinct node.
    // Removed rather than left in as unexplained complexity.
    const state = node.state;
    assertStateGraph(state, 'key node');
    const idToLocation = new Map();
    function addCards(cards, label) {
      if (!Array.isArray(cards)) return;
      cards.forEach((card, idx) => {
        if (card && card.id != null && !idToLocation.has(card.id)) idToLocation.set(card.id, `${label}:${idx}`);
      });
    }
    addCards(state.deck && state.deck.cards, 'deck');
    addCards(state.discard && state.discard.cards, 'discard');
    addCards(state.board && state.board.cards, 'board');
    addCards(state.player && state.player.hand && state.player.hand.cards, 'player');
    addCards(state.enemy && state.enemy.hand && state.enemy.hand.cards, 'enemy');
    if (state.pokerState) {
      for (const [name, cards] of Object.entries(state.pokerState.pokatoroTurnCards || {})) addCards(cards, `poker:${name}`);
    }

    const cardSemantic = card => ({ n: card.n, suit: card.suit, option: card.option,
      buffs: Array.isArray(card.buffs) ? card.buffs.slice() : [], effectId: card.effectId, charmLevel: card.charmLevel });
    function anySemantic(value, seen = new Map(), parentKey = '') {
      if ((parentKey === 'cardId' || /cardId$/i.test(parentKey)) && idToLocation.has(value)) {
        return { cardRef: idToLocation.get(value) };
      }
      if (value == null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
      if (typeof value === 'function' || typeof value === 'symbol') return undefined;
      if (typeof value === 'bigint') return String(value);
      if (Array.isArray(value)) {
        if (parentKey === 'plannedCardIds') {
          return value.map(id => idToLocation.has(id) ? { cardRef: idToLocation.get(id) } : { cardRef: 'not-in-known-zone' });
        }
        return value.map(item => anySemantic(item, seen)).map(item => item === undefined ? null : item);
      }
      if (typeof value !== 'object') return String(value);
      if (Array.isArray(value.buffs) && typeof value.n === 'number' && typeof value.suit === 'string') return cardSemantic(value);
      if (seen.has(value)) return { ref: seen.get(value) };
      const path = `o${seen.size}`;
      seen.set(value, path);
      const tag = Object.prototype.toString.call(value);
      if (tag === '[object Map]') return Array.from(value.entries(), ([k, v]) => [anySemantic(k, seen), anySemantic(v, seen)]);
      if (tag === '[object Set]') return Array.from(value.values(), v => anySemantic(v, seen));
      const output = {};
      for (const property of Reflect.ownKeys(value)) {
        if (typeof property !== 'string' || COSMETIC_STATE_KEYS.has(property)) continue;
        if (property === 'uniqueId' || property === 'icon' || property === 'master' || property === 'conditionModule') continue;
        const descriptor = Object.getOwnPropertyDescriptor(value, property);
        if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, 'value')) continue;
        const child = anySemantic(descriptor.value, seen, property);
        if (child !== undefined) output[property] = child;
      }
      return output;
    }

    const memberSemantic = member => ({
      life: member.life, maxLife: member.maxLife, mp: member.mp, maxMp: member.maxMp,
      currentAtk: member.currentAtk, originalAtk: member.originalAtk, reduceAtkPerCombo: member.reduceAtkPerCombo,
      stunTurn: member.stunTurn, isCharacterSkillUsed: member.isCharacterSkillUsed,
      skills: (member.skillIds || []).slice(), usedSkills: { ...(member.usedSkillCountMap || {}) },
      skillCostOverrides: anySemantic(member.skillCostOverrides || {}),
      skillLimitOverrides: anySemantic(member.skillLimitOverrides || {}),
      hand: (member.hand.cards || []).map(cardSemantic),
      buffs: (member.buffState.buffs || []).map(buff => ({
        id: buff.master && buff.master.id != null ? buff.master.id :
          (buff.id != null ? buff.id : null),
        key: buff.master && buff.master.key != null ? buff.master.key :
          (buff.key != null ? buff.key : (buff.id != null ? md.get('buffs', buff.id)?.key : null)),
        value: buff.value,
        restTurn: buff.restTurn,
        stackable: buff.stackable
      }))
    });
    const chapter = state.chapter || {};
    const chapterSemantic = {};
    for (const field of ['id', 'characterId', 'fieldEffectId', 'fieldEffectParams', 'skillIds', 'atk',
      'reduceAtkPerCombo', 'puzzleLessonCategory', 'puzzleLessonLife', 'puzzleLessonMp', 'puzzleLessonDeck',
      'puzzleLessonSkillIds', 'puzzleLessonFirstHandSize']) {
      if (chapter[field] !== undefined) chapterSemantic[field] = anySemantic(chapter[field]);
    }
    const customBundle = state.customBundle ? {
      chapter: chapterSemantic,
      playerSkillIds: anySemantic(state.customBundle.playerSkillIds || []),
      life: state.customBundle.life,
      playerMp: state.customBundle.playerMp,
      breakConditions: anySemantic(state.customBundle.breakConditions || []),
      fieldEffectSkillId: state.customBundle.fieldEffectSkillId,
      skillCostOverrides: anySemantic(state.customBundle.skillCostOverrides || {}),
      skillLimitOverrides: anySemantic(state.customBundle.skillLimitOverrides || {}),
      initialBuffs: anySemantic(state.customBundle.initialBuffs || {})
    } : null;
    const semanticState = {
      chapterId: state.chapterId,
      chapter: chapterSemantic,
      customBundle,
      phase: state.phase,
      turn: state.turn,
      totalCardCount: state.totalCardCount,
      sendCardCountThisTurn: state.sendCardCountThisTurn,
      life: memberSemantic(state.player),
      enemy: memberSemantic(state.enemy),
      board: state.board.cards.map(cardSemantic),
      deck: state.deck.cards.map(cardSemantic),
      discard: state.discard.cards.map(cardSemantic),
      conditions: state.enemy.breakConditions.map(condition => ({ type: condition.type, count: condition.count,
        maxCount: condition.maxCount, params: anySemantic(condition.params) })),
      fe: state.fieldEffect ? { id: state.fieldEffect.id, skillId: state.fieldEffect.skillId,
        usedCount: state.fieldEffect.usedCount,
        maxActivateCount: state.fieldEffect.maxActivateCount(state),
        master: state.fieldEffect.master ? {
          id: state.fieldEffect.master.id,
          activeSkillId: state.fieldEffect.master.activeSkillId,
          activeSkillCountPerTurn: state.fieldEffect.master.activeSkillCountPerTurn,
          focusBreakSkillIds: anySemantic(state.fieldEffect.master.focusBreakSkillIds || [])
        } : null,
        memory: anySemantic(state.fieldEffect.memory) } : null,
      achievements: state.achievementState ? {
        turn: anySemantic(state.achievementState.turn || {}),
        entire: anySemantic(state.achievementState.entire || {})
      } : null,
      interaction: state.uiState ? {
        skillUsedCountThisTurn: state.uiState.skillUsedCountThisTurn,
        selectSkillTarget: !!state.uiState.selectSkillTarget,
        selectingSkillId: state.uiState.selectingSkillId,
        isFieldEffect: !!state.uiState.isFieldEffect,
        isSelectEnemyCard: !!state.uiState.isSelectEnemyCard,
        isTouchMode: !!state.uiState.isTouchMode,
        enemyComboCount: state.uiState.enemyComboCount
      } : null,
      touchHistory: (state.touchHistory || []).slice(),
      focusBreak: { level: state.focusBreakLevel, max: state.focusBreakMax, used: state.focusBreakUsed,
        skills: (state.focusBreakSkillIds || []).slice() },
      poker: anySemantic(state.pokerState || {}),
      rng: Number(node.rng) >>> 0
    };
    return JSON.stringify(stable(semanticState));
  }

  // Public-state reconstruction and its particles can share the same explicitly
  // registered frozen metadata as apply(). Mutable cards and rule data still copy.
  return { engine, initial, actions, apply, view, key,
    cloneNode: node => cloneGraph(node, sharedReadonly) };
}

module.exports = { createAdapter, cloneGraph };

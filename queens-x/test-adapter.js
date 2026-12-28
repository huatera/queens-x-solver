'use strict';

const assert = require('node:assert/strict');
const { createAdapter } = require('./adapter');

function run() {
  const adapter = createAdapter({ seed: 0x12345678, life: 100, skills: [] });
  const chapters = adapter.engine.md.getAll('chapters');
  const failures = [];
  const initials = new Map();

  for (const chapter of chapters) {
    try {
      const node = adapter.initial(chapter.id);
      assert.equal(node.state.chapterId, chapter.id, `chapter ${chapter.id}: chapter id`);
      assert.ok(['player_select', 'level_up'].includes(node.state.phase) || node.state.isGameEnd(),
        `chapter ${chapter.id}: expected decision or terminal phase, got ${node.state.phase}`);
      assert.equal(node.state.controller.state, node.state, `chapter ${chapter.id}: controller back-reference`);
      assert.equal(node.state.fragmentManager.fragments.length, 0, `chapter ${chapter.id}: cosmetic fragments cleared`);
      initials.set(chapter.id, node);
    } catch (error) {
      failures.push({ chapterId: chapter.id, message: error.message,
        code: error.code, phase: error.diagnostics && error.diagnostics.phase,
        cause: error.cause && error.cause.stack });
    }
  }
  if (failures.length) {
    console.error(JSON.stringify({ tested: chapters.length, failures }, null, 2));
    assert.fail(`${failures.length} of ${chapters.length} chapter initializations failed; full diagnostics printed above`);
  }
  assert.equal(initials.size, 89, 'all 89 original chapters should initialize');

  // Same seed, same chapter: byte-for-byte reproducible including card ids and RNG.
  const again = createAdapter({ seed: 0x12345678, life: 100, skills: [] });
  const replay = again.initial(1101);
  assert.equal(JSON.stringify(again.view(replay)), JSON.stringify(adapter.view(initials.get(1101))));
  assert.equal(again.key(replay), adapter.key(initials.get(1101)));
  assert.equal(replay.rng, initials.get(1101).rng);

  // Exercise a legal original Controller action while proving the parent graph is untouched.
  const parent = initials.get(1101);
  const beforeView = adapter.view(parent);
  const beforeKey = adapter.key(parent);
  const beforeRng = parent.rng;
  const parentController = parent.state.controller;
  const parentHand = parent.state.player.hand.cards;
  const play = adapter.actions(parent).find(action => action.kind === 'play');
  assert.ok(play, 'chapter 1101 should have a legal opening card');
  const child = adapter.apply(parent, play);
  assert.notEqual(child.state, parent.state);
  assert.notEqual(child.state.controller, parentController);
  assert.equal(child.state.controller.state, child.state);
  assert.equal(parent.state.controller, parentController);
  assert.equal(parent.state.player.hand.cards, parentHand);
  assert.equal(parent.rng, beforeRng);
  assert.deepEqual(adapter.view(parent), beforeView);
  assert.equal(adapter.key(parent), beforeKey);
  assert.ok(child.state.board.cards.length >= 1 || child.state.isGameEnd(), 'play should reach a stable result');
  assert.equal(adapter.actions(child).every(action => action.kind !== 'focus'), true,
    'focus actions must not be offered below their actual threshold');

  // Custom chapter, custom life/MP, and explicit adapter overrides.
  const baseChapter = adapter.engine.md.get('chapters', 1101);
  const customBundle = {
    chapter: { ...baseChapter, mp: 12 },
    life: 120,
    playerSkillIds: [605],
    playerMp: 30,
    fieldEffectSkillId: 701,
    breakConditions: [{ type: 'count', count: 25, params: [] }],
    skillCostOverrides: { player: { 605: 0 }, enemy: {} },
    skillLimitOverrides: { player: { 605: -1 }, enemy: {} },
    initialBuffs: { player: [], enemy: [] }
  };
  const customDefault = adapter.initial(null, { customBundle });
  assert.equal(customDefault.state.player.life, 120);
  assert.deepEqual(Array.from(customDefault.state.player.skillIds), [605]);
  const customOverride = adapter.initial(null, { customBundle, life: 77, skills: [] });
  assert.equal(customOverride.state.player.life, 77);
  assert.deepEqual(Array.from(customOverride.state.player.skillIds), []);
  assert.equal(customOverride.state.player.mp, 30);

  // Focus the continuations and exceptional effects called out for integration.
  for (const feId of [31, 53, 151]) {
    const chapter = chapters.find(row => row.fieldEffectId === feId);
    assert.ok(chapter, `fixture for FE ${feId}`);
    const node = initials.get(chapter.id);
    assert.ok(node, `FE ${feId} initial node`);
    assert.equal(node.state.fieldEffect.id, feId);
    assert.ok(['player_select', 'level_up'].includes(node.state.phase) || node.state.isGameEnd(),
      `FE ${feId} should finish automatic phases before returning`);
    if (feId === 151 && !node.state.isGameEnd()) {
      assert.equal(node.state.pokerState.enemyDraw, null, 'FE151 enemy draw continuation completed');
      assert.equal(node.state.enemy.hand.cards.length, 6, 'FE151 enemy has its original six-card hand');
    }
    if (feId === 53 && !node.state.isGameEnd()) {
      assert.equal(node.state.fieldEffect.memory.pirikaDrawState, null, 'FE53 draw continuation completed');
    }
  }

  // Exercise FE31's original interrupt path instead of only checking its initial phase.
  const fe31Chapter = chapters.find(row => row.fieldEffectId === 31);
  const fe31Parent = adapter.initial(fe31Chapter.id);
  const fe31Module = fe31Parent.state.fieldEffect.module;
  const punishmentCard = fe31Module.nextPunishmentCard(fe31Parent.state);
  const fe31Play = adapter.actions(fe31Parent).find(action => {
    if (action.kind !== 'play') return false;
    const card = fe31Parent.state.player.hand.cards[action.idx];
    return punishmentCard && fe31Module.canEnemySendCard(fe31Parent.state, punishmentCard, card) &&
      !fe31Module.willStunBySendCard(fe31Parent.state, card);
  });
  assert.ok(fe31Play, 'FE31 fixture should expose a legal card that triggers Eclair interrupt');
  const fe31Child = adapter.apply(fe31Parent, fe31Play);
  assert.ok(fe31Child.state.board.cards.length >= 2 || fe31Child.state.isGameEnd(),
    'FE31 interrupt must resolve Eclair original card play before returning');
  assert.equal(fe31Child.state.fieldEffect.memory.pendingInterrupt, null,
    'FE31 pending interrupt must be cleared after original continuation');
  assert.equal(fe31Child.state.phase === 'player_select' || fe31Child.state.phase === 'level_up' || fe31Child.state.isGameEnd(), true,
    'FE31 continuation must stop at a decision or terminal phase');

  // A no-cost reward at negative MP must be usable in both the UI and the adapter.
  const spellAdapter = createAdapter({ seed: 1, life: 210, skills: [503, 101, 104, 202] });
  const spellStart = spellAdapter.initial(5202);
  const spellMemory = spellStart.state.fieldEffect.memory;
  spellMemory.currentLevelUpRewardIds = [17, 6, 30];
  const spellReady = spellAdapter.apply(spellStart, { kind: 'reward', id: 17 });
  const spellPaid = spellAdapter.apply(spellStart, { kind: 'reward', id: 6 });
  for (const spell of [spellReady,spellPaid]) {
    const state=spell.state;
    assert.ok(state.player.mp < 0);
    assert.equal(spellAdapter.actions(spell).some(a=>a.kind==='bigMagic'),state.fieldEffect.module.canInvokeBigMagic(state));
  }
  const cast = spellAdapter.apply(spellReady, { kind: 'bigMagic' });
  assert.equal(cast.state.player.mp,spellReady.state.player.mp + 5);
  assert.ok(!spellAdapter.actions(cast).some(a=>a.kind==='bigMagic'));

  // Skill 605 (Steal) targets the enemy hand and uses the original skill facade.
  const targetAdapter = createAdapter({ seed: 17, life: 100, skills: [605] });
  let targetParent = targetAdapter.initial(5301);
  targetParent = targetAdapter.apply(targetParent, { kind: 'endTurn' });
  const stealActions = targetAdapter.actions(targetParent).filter(action => action.kind === 'skill' && action.id === 605);
  assert.ok(stealActions.length > 0, 'SkillFacade.canInvoke should enumerate enemy card targets when affordable');
  assert.ok(stealActions.every(action => action.enemyTarget === true && action.targetId != null));
  const steal = stealActions[0];
  const targetParentView = JSON.stringify(targetAdapter.view(targetParent));
  const targetParentRng = targetParent.rng;
  const targetChild = targetAdapter.apply(targetParent, steal);
  assert.equal(targetChild.state.enemy.hand.cards.length, targetParent.state.enemy.hand.cards.length - 1);
  assert.equal(targetChild.state.player.hand.cards.length, targetParent.state.player.hand.cards.length + 1);
  assert.equal(targetParent.rng, targetParentRng, 'targeted skill must not consume parent RNG');
  assert.equal(JSON.stringify(targetAdapter.view(targetParent)), targetParentView, 'targeted skill must not mutate its parent');

  // Original FE action respects the original FieldEffect activation budget.
  const feNode = initials.get(1101);
  const feAction = adapter.actions(feNode).find(action => action.kind === 'fe');
  if (feAction) {
    const feChild = adapter.apply(feNode, feAction);
    assert.equal(feChild.state.fieldEffect.usedCount, feNode.state.fieldEffect.usedCount + 1,
      'FE action must consume original FieldEffect activation count');
    assert.equal(feNode.state.fieldEffect.usedCount, 0, 'FE action must not mutate parent counter');
  }

  console.log(JSON.stringify({
    ok: true,
    chapters: chapters.length,
    initialized: initials.size,
    specialFieldEffects: [31, 53, 151],
    legalOpeningActions: adapter.actions(parent).length,
    bundleSha256: adapter.engine.sha256
  }, null, 2));
}

try {
  run();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  if (error && error.diagnostics) console.error(JSON.stringify(error.diagnostics, null, 2));
  process.exitCode = 1;
}

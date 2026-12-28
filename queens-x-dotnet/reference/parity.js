'use strict';

// Shared signature builder for Node/ClearScript parity checks.
//
// WHY THIS FILE EXISTS
// Earlier parity work compared a handful of hand-picked chapters with ad-hoc
// summary objects written in C#. That proved the embedding works, but it could
// not answer the question that actually matters for a rule-engine host swap:
// "does every chapter initialize and transition identically in both hosts?"
// A hand-written summary on only one side would also silently drift from the
// other side, so the signature must be produced by ONE piece of code that both
// hosts execute. This module is that single source of truth: the .NET fork loads
// it into ClearScript V8 and tools/compare-sweep.js require()s it in Node.
//
// The signature keeps the discriminating fields (phase, life, MP, both hands,
// board, deck/discard sizes, break conditions, field effect, skills, RNG, and a
// hash of the full semantic key) while staying small enough to transfer 89
// chapters in one response. The semantic key hash is what catches differences
// that a short summary would miss: buffs, counters, poker state, overrides.

// FNV-1a/32. Both V8 hosts have Math.imul, so the same code gives the same hex
// on both sides; this is compared for equality, never treated as a security hash.
function hashText(text) {
  const source = String(text);
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index++) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function cardSig(card) {
  return [card.n, card.suit, card.option, Array.isArray(card.buffs) ? card.buffs : null,
    card.effectId ?? null, card.charmLevel ?? 0];
}

function viewSig(view) {
  return {
    chapterId: view.chapterId,
    phase: view.phase,
    turn: view.turn,
    life: view.life,
    maxLife: view.maxLife,
    mp: view.mp,
    enemyMp: view.enemyMp,
    enemyAtk: view.enemyAtk,
    hand: view.hand.map(cardSig),
    board: view.board.map(cardSig),
    deckCount: view.deck.length,
    discardCount: view.discard.length,
    conditions: view.conds.map(condition => [condition.type, condition.count, condition.maxCount,
      hashText(JSON.stringify(condition.params ?? []))]),
    fieldEffect: view.fe ? [view.fe.id, view.fe.skillId, view.fe.usedCount,
      hashText(JSON.stringify(view.fe.memory ?? {}))] : null,
    skills: view.skills.map(skill => skill.id),
    usedSkills: hashText(JSON.stringify(view.usedSkills ?? {}))
  };
}

function actionSig(action) {
  if (!action) return null;
  return [action.kind, action.cardId ?? null, action.idx ?? null, action.id ?? null, action.targetId ?? null];
}

// Full signature of one decision node: what the planner sees plus its identity.
function nodeSig(adapter, node) {
  const view = adapter.view(node);
  const key = adapter.key(node);
  return {
    view: viewSig(view),
    actions: adapter.actions(node).map(actionSig),
    rng: node.rng,
    keyLength: key.length,
    keyHash: hashText(key)
  };
}

// One original-controller transition, summarized the same way. This is where a
// host difference would show up as a changed RNG consumption or phase order.
function transitionSig(adapter, node, action) {
  const next = adapter.apply(node, action);
  return { action: actionSig(action), next: nodeSig(adapter, next) };
}

module.exports = { hashText, cardSig, viewSig, actionSig, nodeSig, transitionSig };

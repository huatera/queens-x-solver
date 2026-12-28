'use strict';
const assert = require('node:assert/strict');
const { frozenModule } = require('./benchmark');
const { createAdapter } = require('./adapter');
const { encodeGraph, decodeGraph } = require('./graph');
// v1 gated continuation on needsContinue(tick) and therefore dropped the final tick.
// Two consequence classes diverge from the saved baseline, both because v1 was wrong:
//   * 1503-1506 (showdown): the tick that settles damage never ran, so the Pokatoro
//     objective never moved. Verified on the real game (1503: 200 -> 185 after turn 1).
//   * 5501-5506 (FE55): the enemy_skill tick never ran, so the enemy skill/buff never
//     applied. Verified on the real game (5501 opens with enemy skill 911 used once and
//     the player already charmed).
// Every other chapter must still match v1 exactly.
const KNOWN_CORRECTED = new Set([1503, 1504, 1505, 1506, 5501, 5502, 5503, 5504, 5505, 5506]);
const corrected = [];
const baseline = frozenModule('adapter').createAdapter({ seed: 123 });
const current = createAdapter({ seed: 123 });
let chapters = 0, transitions = 0;
const json = value => JSON.stringify(value);
for (const chapter of current.engine.md.getAll('chapters')) {
  const oldNode = baseline.initial(chapter.id), newNode = current.initial(chapter.id);
  const skip = KNOWN_CORRECTED.has(chapter.id);
  if (skip) { corrected.push(chapter.id); chapters++; continue; }
  assert.equal(current.key(newNode), baseline.key(oldNode), `initial key chapter ${chapter.id}`);
  assert.equal(json(current.view(newNode)), json(baseline.view(oldNode)), `initial view chapter ${chapter.id}`);
  assert.equal(newNode.rng, oldNode.rng);
  const actions = baseline.actions(oldNode);
  assert.equal(json(current.actions(newNode)), json(actions), `legal actions chapter ${chapter.id}`);
  const parentKey = current.key(newNode), parentView = json(current.view(newNode));
  const index = newNode.state.achievement.typeToKeysMap;
  assert(Object.isFrozen(index));
  assert(Object.values(index).every(Object.isFrozen));
  for (const action of actions) {
    const before = baseline.apply(oldNode, action), after = current.apply(newNode, action);
    assert.equal(current.key(after), baseline.key(before), `next key ${chapter.id} ${json(action)}`);
    assert.equal(json(current.view(after)), json(baseline.view(before)), `next view ${chapter.id} ${json(action)}`);
    assert.equal(after.rng, before.rng, 'Rule RNG consumption must be unchanged');
    assert.equal(after.state.achievement.typeToKeysMap, index, 'Only frozen metadata should be shared');
    assert.notEqual(after.state.achievement.additions, newNode.state.achievement.additions);
    assert.notEqual(after.state.achievementState, newNode.state.achievementState);
    assert.notEqual(after.state.player.hand.cards, newNode.state.player.hand.cards);
    assert.notEqual(after.state.chapter, newNode.state.chapter, 'Masterdata records must still clone');
    assert.equal(current.key(newNode), parentKey, 'Parent key unchanged');
    assert.equal(json(current.view(newNode)), parentView, 'Parent view unchanged');
    transitions++;
  }
  chapters++;
}
// A live-decoded parent is mutable metadata. Applying a move must not freeze or alter it.
const initial = current.initial(1101);
const liveParent = { state: decodeGraph(encodeGraph(initial.state), current.engine.X.__classes), rng: initial.rng };
const parentIndex = liveParent.state.achievement.typeToKeysMap;
assert.equal(Object.isFrozen(parentIndex), false);
const parentEncoded = json(encodeGraph(liveParent.state));
const child = current.apply(liveParent, current.actions(liveParent)[0]);
assert.equal(Object.isFrozen(parentIndex), false, 'Do not freeze the caller-owned live snapshot');
assert.equal(json(encodeGraph(liveParent.state)), parentEncoded);
assert.notEqual(child.state.achievement.typeToKeysMap, parentIndex);
assert(Object.isFrozen(child.state.achievement.typeToKeysMap));
assert.throws(() => { const index = child.state.achievement.typeToKeysMap; index[Object.keys(index)[0]].push('mutation'); }, TypeError);
const grandchild = current.apply(child, current.actions(child)[0]);
assert.equal(grandchild.state.achievement.typeToKeysMap, child.state.achievement.typeToKeysMap);
// The former Meteora failure discarded usable squares and died before the last goal.
const regression = require('./cli').play(createAdapter({ seed: 3 }), 5401,
  { budget: 60000, ms: 60000, maxExpanded: 128, strict: true });
assert.equal(regression.status, 'WIN', 'Meteora seed 3 must retain the verified winning plan');
assert(regression.final.life > 0);

// FE14 rule 6 (noTurnEndExcept4): ending a turn anywhere but combo 4 or 8 adds 20
// carma, which the original then adds to enemy ATK permanently at every turn start
// (bundle 93441-93458). Two scoring mistakes were found on the real game:
//   1. the bonus rewarded *being at* combo 4, which also applies while passing
//      through 4 toward 8, so overshooting looked free;
//   2. a fresh violation was charged a flat, small amount, so the search traded
//      +1 objective progress for +20 permanent ATK.
// This locks the corrected behaviour: both chapters win, and no turn ends at an
// illegal combo while a legal combo was still reachable.
const { classify } = require('./fe14-rule6');

function auditFe14(chapterId, options) {
  const adapter = createAdapter({ seed: 1 });
  const result = require('./cli').play(adapter, chapterId, options);
  let node = adapter.initial(chapterId, options);
  const avoidable = [];
  for (const step of result.trace) {
    if (step.action.kind === 'endTurn') {
      const verdict = classify(adapter, node);
      if (!verdict.legal && verdict.avoidable) avoidable.push({ turn: node.state.turn, board: verdict.board });
    }
    node = adapter.apply(node, step.action);
  }
  return { result, avoidable };
}

const fe14Options = { budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, strict: true };
const fe14_1404 = auditFe14(1404, fe14Options);
assert.equal(fe14_1404.result.status, 'WIN', 'FE14 1404 seed 1 must stay solved');
assert.deepEqual(fe14_1404.avoidable, [], 'FE14 1404 must not end a turn while combo 4/8 was reachable');
const fe14_1405 = auditFe14(1405, fe14Options);
assert.equal(fe14_1405.result.status, 'WIN', 'FE14 1405 seed 1 must stay solved');
assert.deepEqual(fe14_1405.avoidable, [], 'FE14 1405 must not end a turn while combo 4/8 was reachable');

// Fast guard for the games that heuristic edits have actually broken in practice.
//
// Twice in one session a "correct-looking" scoring change silently flipped wins to
// losses: rewriting the currentCombo formula broke 5205 seed 1, and raising the
// search budget broke 5506 seed 1 and others. The full guard is
// check-regression.js (267 games, seeds 1-3); this subset is cheap enough to run
// on every `npm test` and covers exactly the chapters involved in those mistakes.
const KNOWN_WINS = [
  [5205, 1], [5206, 1], [5506, 1],   // FE52/FE55: quadratic-combo and charm chapters
  [1406, 1],                          // FE14 violation-is-goal
  [1206, 3], [5104, 1], [5203, 3], [5504, 2]  // regressed under a wider beam
];
const baselineOptions = { budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, strict: false };
const brokenWins = [];
for (const [chapterId, seed] of KNOWN_WINS) {
  const run = require('./cli').play(createAdapter({ seed }), chapterId, { ...baselineOptions, seed });
  if (run.status !== 'WIN') brokenWins.push({ chapterId, seed, status: run.status, life: run.final.life });
}
assert.deepEqual(brokenWins, [],
  'these games win at the frozen baseline; a scoring change must not lose them');

console.log(JSON.stringify({ passed: true, chapters, originalTransitionsCompared: transitions,
  knownCorrectedChapters: corrected,
  meteoraRegression: { chapterId: 5401, seed: 3, status: regression.status, life: regression.final.life },
  fe14Rule6Regression: {
    '1404': { status: fe14_1404.result.status, life: fe14_1404.result.final.life,
      avoidableViolations: fe14_1404.avoidable.length },
    '1405': { status: fe14_1405.result.status, life: fe14_1405.result.final.life,
      avoidableViolations: fe14_1405.avoidable.length }
  },
  baselineWinsChecked: KNOWN_WINS.length,
  checks: ['identical legal actions', 'identical keys/views/RNG', 'isolated mutable fields',
    'deeply frozen shared index', 'unchanged live input graph', 'no Masterdata sharing',
    'no avoidable FE14 rule-6 violation', 'no lost baseline wins'] }, null, 2));

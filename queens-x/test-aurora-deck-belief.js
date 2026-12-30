'use strict';

const assert = require('node:assert/strict');
const { createAdapter } = require('./adapter');
const { findStage } = require('./stages');
const { test } = require('./experiments/visible-coverage/check');
const prior = require('./experiments/visible-coverage/aurora-candidate');
const resourceCandidate = require('./experiments/visible-coverage/aurora-resource-candidate');
const { PublicDeckBelief } = require('./experiments/visible-coverage/aurora-deck-belief');
const { makeBeliefPolicy } = require('./experiments/visible-coverage/aurora-belief-policy');

const stage = findStage('Ex4-6');
const { engine } = createAdapter();
const shop = engine.md.getAll('skills');
const skills = stage.equipment.map(name =>
  shop.find(skill => skill['name-zh_cn'] === name && skill.price != null).id);

let observations = 0;
let segmentTransitions = 0;
const belief = new PublicDeckBelief();
let previousAction = null;
const duplicateAcrossSegments = new PublicDeckBelief();
duplicateAcrossSegments.segments = [
  new Map([['1s', 1]]),
  new Map([['1s', 1], ['2h', 1]])
];
duplicateAcrossSegments.valid = true;
duplicateAcrossSegments.consume(new Map([['1s', 2]]));
assert.equal(duplicateAcrossSegments.valid, true);
assert.deepEqual(duplicateAcrossSegments.segments.map(segment =>
  Array.from(segment.entries())), [[['2h', 1]]]);

for (const seed of [1, 3, 720003, 810030, 860047, 880011]) {
  const policy = {
    hints: prior.hints,
    recommend(view, guide) {
      const estimate = belief.update(view, previousAction);
      assert.equal(estimate.valid, true,
        `seed ${seed}, turn ${view.turn}, deck ${view.deckCount}, ${estimate.reason}`);
      assert.equal(estimate.segmentSizes.reduce((total, size) => total + size, 0), view.deckCount);
      if (estimate.segmentSizes.length > 1) segmentTransitions++;
      observations++;
      const recommendation = prior.recommend(view, guide);
      previousAction = recommendation.action;
      return recommendation;
    }
  };

  const result = test(createAdapter({ seed }), stage.chapter, false, skills, policy, 120000);
  assert.notEqual(result.result, 'EXPANSION_LIMIT', `seed ${seed} must finish within the frozen budget`);
}

assert.ok(observations > 100);
assert.ok(segmentTransitions > 0);

for (const seed of [3, 720057, 810014, 810030, 920014, 930101, 930125, 940040]) {
  const before = test(createAdapter({ seed }), stage.chapter, false, skills, prior, 120000);
  const after = test(createAdapter({ seed }), stage.chapter, false, skills, resourceCandidate, 120000);
  assert.equal(before.startHash, after.startHash, `seed ${seed}`);
  assert.notEqual(after.result, 'EXPANSION_LIMIT', `resource candidate seed ${seed}`);
  assert.ok(before.result !== 'WIN' || after.result === 'WIN', `published win regressed on seed ${seed}`);
}

function playWithGrouping(seed, groupEquivalentDraws) {
  const actions = [];
  const policy = makeBeliefPolicy({
    tieBreakExpectedLength: true,
    preserveImmediateDraw: true,
    requireExtraDrawOnTie: true,
    bankDeadEnd: true,
    bankOnlyAfterOverride: true,
    chargeAllEvaluations: true,
    groupEquivalentDraws
  });
  const game = test(createAdapter({ seed }), stage.chapter, false, skills, {
    hints: policy.hints,
    recommend(view, guide) {
      const recommendation = policy.recommend(view, guide);
      actions.push(recommendation.action);
      return recommendation;
    }
  }, 120000);
  return { actions, game };
}

let savedExpansions = 0;
for (const seed of [3, 720057, 810002, 920014]) {
  const reference = playWithGrouping(seed, false);
  const grouped = playWithGrouping(seed, true);
  assert.equal(grouped.game.startHash, reference.game.startHash);
  assert.deepEqual(grouped.actions, reference.actions, `seed ${seed}`);
  assert.ok(grouped.game.expanded <= reference.game.expanded, `seed ${seed}`);
  savedExpansions += reference.game.expanded - grouped.game.expanded;
}
assert.ok(savedExpansions > 0);

for (const seed of [720057, 810030, 920014, 930101, 940040]) {
  const before = test(createAdapter({ seed }), stage.chapter, false, skills, prior, 120000);
  const after = test(createAdapter({ seed }), stage.chapter, false, skills, resourceCandidate, 120000);
  assert.equal(before.startHash, after.startHash, `seed ${seed}`);
  assert.notEqual(after.result, 'EXPANSION_LIMIT', `resource candidate seed ${seed}`);
}

console.log('test-aurora-deck-belief: visible card counts and shuffled discard segments stay consistent');
console.log('test-aurora-deck-belief: grouping equivalent draws preserves every decision');

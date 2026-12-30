'use strict';

const assert = require('node:assert/strict');
const { createAdapter } = require('./adapter');
const { findStage } = require('./stages');
const { test } = require('./experiments/visible-coverage/check');
const prior = require('./experiments/visible-coverage/aurora-candidate');
const { PublicDeckBelief } = require('./experiments/visible-coverage/aurora-deck-belief');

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
console.log('test-aurora-deck-belief: visible card counts and shuffled discard segments stay consistent');

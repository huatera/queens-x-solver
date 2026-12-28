'use strict';
const assert = require('node:assert/strict');
const { createAdapter } = require('./adapter');
const { classify, rule6Active } = require('./fe14-rule6');
const { auditOne } = require('./audit-losses');

// Rule 6 (noTurnEndExcept4) exists ONLY in FE14.
//
// `classify()` used to answer "illegal" for every chapter, because it assumed the rule
// was always in force. That produced a phantom finding in the loss audit: 1106 turn 4
// was reported as an "avoidable rule-6 violation" in a chapter whose end-of-turn combo
// is unconstrained. A classifier that judges a rule without first asking whether the
// rule is switched on is not conservative, it is wrong.
const adapter = createAdapter({ seed: 1 });

// Non-FE14 chapter: rule 6 is not applicable, so no combo is illegal.
let node = adapter.initial(1106, { life: 50, skills: [] });
assert.equal(node.state.fieldEffect.id, 11);
assert.equal(rule6Active(node.state), false, 'rule 6 must be inactive outside FE14');
for (let i = 0; i < 3; i++) {
  const plays = adapter.actions(node).filter(action => action.kind === 'play');
  if (!plays.length) break;
  node = adapter.apply(node, plays[0]);
}
const outside = classify(adapter, node);
assert.equal(outside.applicable, false, '1106 must report rule 6 as not applicable');
assert.equal(outside.legal, true, 'ending a turn at board 3 in 1106 is legal play');
assert.equal(outside.avoidable, false);

// FE14 chapter with the rule ON: board 0 is a violation, and combo 4 is reachable.
const fe14 = adapter.initial(1404, { life: 50, skills: [] });
assert.equal(fe14.state.fieldEffect.id, 14);
assert.equal(rule6Active(fe14.state), true);
const inside = classify(adapter, fe14);
assert.equal(inside.applicable, true, '1404 must apply rule 6');
assert.equal(inside.legal, false);
assert.equal(inside.avoidable, true, 'combo 4 is reachable from the opening, so ending now is avoidable');

// FE14 chapter with rule 6 disabled (1401-1403 ship `noTurnEndExcept4: false`).
const disabled = adapter.initial(1401, { life: 50, skills: [] });
assert.equal(disabled.state.fieldEffect.id, 14);
assert.equal(disabled.state.fieldEffect.memory.ruleMap.noTurnEndExcept4, false);
assert.equal(rule6Active(disabled.state), false, 'rule 6 must stay off when ruleMap says false');

// Loss categories must be grounded in what the engine allows, not in hand size:
// a hand of 0 is "through", holding unplayable cards is "locked", and only a state
// with a legal play is "pressure".
const options = { life: 50, skills: [501, 203, 301, 305], budget: 90000, ms: 45000,
  maxExpanded: 400, maxTurns: 40 };
const loss = auditOne(1404, 2, { life: 50, skills: [501, 203, 301, 305] });
assert.equal(loss.status, 'LOSE', '1404 seed 2 is a known loss; used as a category fixture');
assert.ok(['through', 'locked', 'pressure'].includes(loss.category));
// Whatever it is, the category must agree with the inspected state.
if (loss.category === 'pressure') assert.equal(loss.playableAtDeath, true);
else assert.equal(loss.playableAtDeath, false);
void options;

console.log(JSON.stringify({
  passed: true,
  rule6: {
    '1106 (FE11)': { applicable: outside.applicable, legal: outside.legal },
    '1404 (FE14 on)': { applicable: inside.applicable, legal: inside.legal, avoidable: inside.avoidable },
    '1401 (FE14 off)': { active: rule6Active(disabled.state) }
  },
  lossFixture: { chapterId: 1404, seed: 2, category: loss.category, hand: loss.handAtDeath },
  checks: ['rule 6 is not applicable outside FE14',
    'a disabled rule is not applied',
    'an active rule is applied',
    'loss categories agree with the inspected state']
}, null, 2));

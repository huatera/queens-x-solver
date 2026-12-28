'use strict';
const assert = require('node:assert/strict');
const { createAdapter } = require('./adapter');
const { objectivesByChapter, typeUsage, activeTypeByChapter, BRANCHED } = require('./audit-objectives');

// Objective analysis must read the engine's masterdata, never the bundle's source text.
// My first attempt regex-scraped the bundle for `count: (\d+)` and silently dropped
// 5205 and 5206, whose counts are written `1e3` and `5e3`. A coverage report that
// quietly omits two chapters is worse than none: it looks authoritative.
const objectives = objectivesByChapter();
assert.equal(objectives.size, 89, 'every chapter must contribute its objectives');
for (const [chapterId, types] of objectives) {
  assert.ok(types.length > 0, `chapter ${chapterId} has no break conditions`);
}
assert.deepEqual(objectives.get(5205), ['currentCombo'],
  '5205 must be present: its count is 1e3, which a naive \\d+ scrape drops');
assert.deepEqual(objectives.get(5206), ['currentBoardSum'],
  '5206 must be present: its count is 5e3');
assert.deepEqual(objectives.get(1306), ['comboEveryTime', 'comboEveryTime', 'comboEveryTime']);

const usage = typeUsage(objectives);
// 44 distinct types across the catalogue. Asserting the exact number makes an
// accidental loss of a type (as happened with the 1e3 scrape) fail loudly.
assert.equal(usage.size, 44, 'the catalogue uses 44 distinct break-condition types');

// The active objective is breakConditions[0]; that is the one the engine advances.
const active = activeTypeByChapter(objectives);
assert.equal(active.get(1404), 'card');
assert.equal(active.get(3201), 'diff');

// BRANCHED is a hand-maintained list of types with a dedicated term in score().
//
// Asserting "every branched type is used by some chapter" was WRONG: handSquareCount
// and makePokerHand are real objective types implemented by the original engine
// (bundle has a HandSquareCountBreakCondition and a `case "handSquareCount"` in its
// factory) that simply have no chapter assigned in this catalogue. A scoring branch
// for an unused type is dead code, not a misspelling.
//
// So the guard is the truthful one: a branched name must be a type the ENGINE can
// construct, whether or not a chapter uses it. A typo fails this; an unused type does
// not.
const adapter = createAdapter({ seed: 1 });
const ENGINE_TYPES = new Set([
  'additionalDrawByCard', 'additionalDrawByCardAbove', 'avoidEnemySendCard', 'burnCard',
  'card', 'cardNumberIs', 'charmLevel', 'comboEveryTime', 'comboExact', 'count',
  'countMinus', 'currentBoardSum', 'currentCombo', 'currentLife', 'currentMp', 'diff',
  'eclairHandNumber', 'eclairThunder', 'enemyAdditionalCard', 'enemyHandIsEmpty',
  'enemyMpIsBelow', 'enemySendCard', 'fullSynchro', 'handCount', 'handIsAbove',
  'handIsUnder', 'handSquareCount', 'holdingSpecialCard', 'inverseCount', 'invincible',
  'lifeIsNotMax', 'makePokerHand', 'overSynchro', 'pokatoroScore', 'sendHeart',
  'sendInvalidCard', 'sendX', 'sephyRuleViolation', 'syncedCount', 'synchro',
  'tensionIsEmpty', 'totalCardCount', 'totalEclairThunder', 'uncharmedCard',
  'winThePokatoro'
]);
for (const type of BRANCHED) {
  assert.ok(ENGINE_TYPES.has(type),
    `score() branches on "${type}", which the engine cannot construct -- misspelled?`);
}
// Every type a chapter actually uses must be either branched or knowingly generic.
const usedTypes = new Set(usage.keys());
for (const type of usedTypes) assert.ok(ENGINE_TYPES.has(type),
  `chapter data uses "${type}", which is missing from ENGINE_TYPES`);

// 3201 is the chapter this analysis was run for: 5 objectives, `diff` active, and it
// never won more than 3 of 8 measured seeds. Assert the structure that makes it hard,
// not the outcome, so this stays a description rather than a frozen result.
assert.deepEqual(objectives.get(3201),
  ['diff', 'handCount', 'currentLife', 'invincible', 'totalCardCount'],
  '3201 must keep all five objectives; four would mean one was silently dropped');

// `invincible` looks like a scoring gap but is not one. Its module always returns 0
// ("出牌不会推进计数", bundle 2562650) because FE31 drains it with punishment-thunder
// damage instead. I nearly added a per-type term for it, which would have DOUBLE
// counted: the generic `fraction` term reads count/maxCount, and that count does fall
// during play. This locks the two facts that justify not adding a term.
const invincibleChapters = [...objectives.entries()]
  .filter(([, types]) => types[0] === 'invincible')
  .map(([chapterId]) => chapterId);
assert.ok(invincibleChapters.length > 0, 'at least one chapter is gated on invincible');

const probe = createAdapter({ seed: 1 });
const probeChapter = invincibleChapters[0];
const probeNode = probe.initial(probeChapter, { life: 100, skills: [] });
const cond = probeNode.state.enemy.breakConditions[0];
assert.equal(cond.type, 'invincible');
assert.equal(
  cond.asConditionModule().getCountReduction(probeNode.state, cond,
    { n: 5, suit: 'c', option: null, isSpecialCard: () => false }),
  0, 'the invincible module must return 0: cards do not advance it');

// ...yet the chapter is clearable, which proves the count really does drain.
const startCount = probeNode.state.enemy.breakConditions[0].count;
assert.ok(startCount > 0);
const played = require('./cli').play(probe, probeChapter,
  { life: 100, skills: [], budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, seed: 1 });
assert.equal((played.final.conds || []).length, 0,
  'an invincible-gated chapter must be clearable even though no card reduces it');

console.log(JSON.stringify({
  passed: true,
  chapters: objectives.size,
  distinctTypes: usage.size,
  branchedTypes: BRANCHED.size,
  genericOnly: usage.size - [...usage.keys()].filter(t => BRANCHED.has(t)).length,
  invincible: { chapter: probeChapter, startCount, cleared: (played.final.conds || []).length === 0 },
  checks: ['objectives read from masterdata, not bundle text',
    'e-notation counts (1e3, 5e3) survive',
    'all 44 condition types present',
    'active objective is breakConditions[0]',
    'a branched type must be constructible by the engine (unused is fine, misspelled is not)',
    'every type used by chapter data exists in the engine',
    '3201 keeps all five objectives',
    'invincible returns 0 reduction yet still drains (so no per-type term is needed)']
}, null, 2));

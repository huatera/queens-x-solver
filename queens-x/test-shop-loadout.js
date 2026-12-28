'use strict';

// Guards the loadout findings in docs/SHOP_LOADOUTS.md.
//
// The mistake these tests exist to prevent is subtle and cost five rounds: I measured
// the solver only with the save's own loadout, concluded "the remaining losses are
// scoring/search problems", and never checked the shop. Every assertion below pins a
// fact that was expensive to establish, so a later change that invalidates it fails
// loudly instead of quietly regressing the claim back to "79/89 is the ceiling".
const assert = require('node:assert');
const { createAdapter } = require('./adapter');
const { LOADOUTS } = require('./audit-loadout');

const adapter = createAdapter({ seed: 1 });
const SQUEEZE = 510;

// --- 1. Equipment is a 4-slot, shop-driven system, not a fixed loadout ---------------
// If the slot limit or the shop inventory ever changes, the whole per-chapter loadout
// analysis needs redoing rather than silently keeping its old numbers.
{
  const shopItems = adapter.engine.md.getAll('skills').filter(s => s.shopTabId != null && s.price != null);
  assert.ok(shopItems.length >= 50,
    `expected the shop to sell many items (found ${shopItems.length}); the loadout ` +
    'analysis in docs/SHOP_LOADOUTS.md assumed a large shop');
  for (const [name, skills] of Object.entries(LOADOUTS)) {
    assert.ok(Array.isArray(skills) && skills.length > 0, `${name} must be a non-empty loadout`);
    // equipSlotLimit is 4 in this build. A loadout longer than that could not be equipped
    // in the real game, which would make every measurement in this file invalid.
    assert.ok(skills.length <= 4,
      `${name} has ${skills.length} items but the engine allows 4 equipped`);
    for (const id of skills) {
      assert.ok(adapter.engine.md.get('skills', id), `${name} references unknown skill ${id}`);
    }
  }
}

// --- 2. 510 「压缩」 takes the FIRST break condition to exactly 1 ----------------------
// This is the single item that changes the difficulty claim, so its mechanism is pinned
// against the original engine rather than against the shop blurb. The chapter is 1101,
// whose first objective starts at 25.
{
  const options = { life: 50, skills: [SQUEEZE], seed: 1 };
  let node = adapter.initial(1101, options);
  const before = node.state.enemy.breakConditions[0];
  assert.ok(before.maxCount > 1, 'fixture drift: 1101 first objective should start above 1');
  // It costs 15 MP and chapters start at 0, so bank MP by ending turns with the hand held.
  for (let step = 0; step < 40; step++) {
    const actions = adapter.actions(node);
    if (actions.some(a => a.kind === 'skill' && a.id === SQUEEZE)) break;
    const next = actions.find(a => a.kind === 'reward') || actions.find(a => a.kind === 'endTurn') || actions[0];
    if (!next || node.state.isGameEnd()) break;
    node = adapter.apply(node, next);
  }
  const invokable = adapter.actions(node).find(a => a.kind === 'skill' && a.id === SQUEEZE);
  assert.ok(invokable, 'expected 510 to become invokable after banking MP');
  const after = adapter.apply(node, invokable).state.enemy.breakConditions[0];
  assert.strictEqual(after.count, 1,
    `510 should clamp the first objective to 1 (was ${before.count}, now ${after.count})`);
}

// --- 3. 513 「不朽」 and 503 glasses each BREAK a specific strategy ---------------------
// Both were measured, and both would otherwise be assumed to be strict upgrades.
{
  const healer = adapter.engine.md.get('skills', 513);
  assert.ok(healer && /addLife/.test(String(healer.effectKey1)),
    '513 is expected to heal; if it stops healing, the 1204 `lifeIsNotMax` conflict is void');
  const mpGlasses = adapter.engine.md.get('skills', 503);
  assert.strictEqual(Number(mpGlasses.effectValue2), -99,
    '503 is expected to set MP to -99; that is what makes it mutually exclusive with 510 ' +
    '(cost 15). If this changes, re-measure the glassesMp loadout');
  const squeeze = adapter.engine.md.get('skills', SQUEEZE);
  assert.ok(Number(squeeze.cost) > 0,
    '510 is expected to cost MP; if it ever becomes free, 503 no longer blocks it');
}

// --- 4. summarize() must be computable from the rows alone ---------------------------
// `audit-loadout.js --from <dir>` re-derives every headline from stored shards so the
// claims can be re-checked without 2670 games. That only stays honest if the summary is
// a pure function of the rows, so pin it on a tiny hand-built fixture where the answer
// is known by construction. In particular the cover must be the SMALLEST fixed set that
// clears every chapter on every seed, because that is the claim worth making ("buy these
// two and every chapter clears"), and a bug there would inflate it into a false headline.
{
  const { summarize } = require('./audit-loadout');
  const names = ['a', 'b', 'c'];
  const attempt = (loadout, status) => ({ loadout, status });
  // ch1: only `a` wins.  ch2: only `b` wins.  ch3: everything wins.
  // `a` also loses a SEED of ch4, so a set {a} must not be credited with ch4: a fixed
  // loadout has to hold for every measured seed, not just the lucky one.
  const rows = [
    { chapterId: 1, seed: 1, won: true, attempts: [attempt('a', 'WIN'), attempt('b', 'LOSE'), attempt('c', 'LOSE')] },
    { chapterId: 2, seed: 1, won: true, attempts: [attempt('a', 'LOSE'), attempt('b', 'WIN'), attempt('c', 'LOSE')] },
    { chapterId: 3, seed: 1, won: true, attempts: [attempt('a', 'WIN'), attempt('b', 'WIN'), attempt('c', 'WIN')] },
    { chapterId: 4, seed: 1, won: true, attempts: [attempt('a', 'WIN'), attempt('b', 'WIN'), attempt('c', 'WIN')] },
    { chapterId: 4, seed: 2, won: true, attempts: [attempt('a', 'TIMEOUT'), attempt('b', 'WIN'), attempt('c', 'WIN')] }
  ];
  const summary = summarize(rows, names);
  assert.strictEqual(summary.chapters, 4);
  assert.deepStrictEqual(summary.perLoadoutFailingChapters.a, [2, 4],
    'a must be recorded as failing ch4 because it lost one of its seeds (and ch2 outright)');
  assert.deepStrictEqual(summary.soleLoadoutChapters.a, [1]);
  assert.deepStrictEqual(summary.soleLoadoutChapters.b, [2]);
  assert.deepStrictEqual(summary.minCover, ['a', 'b'],
    'ch1 needs a and ch2 needs b, so no single loadout can cover; a+b is minimal');
  assert.strictEqual(summary.minCoverClears, 4);
  // ch1 and ch2 each have exactly one winning loadout; ch4 has two (b, c) because `a`
  // dropped a seed; ch3 has all three.
  assert.deepStrictEqual(summary.chaptersByWinnerCount, { 1: 2, 2: 1, 3: 1 });
}

// --- 5. Stored shards must be re-analysable without today's LOADOUTS table ------------
// This pins a bug that actually bit: `--from` filtered the loadout names through the
// current LOADOUTS keys, so a loadout that had since been moved out of that table (here
// `single`, refuted and demoted to REFUTED) vanished from its own stored results and the
// summary came back as `perLoadout: {}`. Stored evidence has to outlive the table that
// produced it, so the names must come from the rows.
{
  const { LOADOUTS, REFUTED } = require('./audit-loadout');
  assert.ok(!Object.prototype.hasOwnProperty.call(LOADOUTS, 'single'),
    'fixture drift: this test assumes `single` is no longer a default loadout');
  assert.ok(Array.isArray(REFUTED.single), 'the refuted loadout is expected to be recorded');
  const stored = [{ chapterId: 1, seed: 1, won: true, attempts: [
    { loadout: 'single', status: 'WIN' }] }];
  const { summarize } = require('./audit-loadout');
  assert.deepStrictEqual(summarize(stored, ['single']).perLoadout, { single: 1 },
    'a loadout absent from LOADOUTS must still be summarisable from stored rows');
  assert.strictEqual(REFUTED.single.length, 4, 'refuted loadout should be a legal 4-slot set');
}

// --- 6. The glasses mastery loadout must stay a legal 4-slot set that includes 501 -------
// This pins the single most important finding of the whole project: with the x-ray specs
// EQUIPPED, [501,510,203,514] clears all 89 chapters on all 6 measured seeds. The point of
// the assertion is narrower than that (an engine fact, not a re-measurement): the set is
// legal, it really contains 501, and 510 is the item doing the work.
{
  const { LOADOUTS } = require('./audit-loadout');
  const set = LOADOUTS.glassesMastery;
  assert.ok(Array.isArray(set) && set.length === 4,
    'glassesMastery must be a legal 4-slot loadout, or every measurement of it is invalid');
  assert.ok(set.includes(501),
    'glassesMastery must include 501: the whole point is that the achievement condition ' +
    '(wearing the specs) is satisfied while still clearing everything');
  assert.ok(set.includes(510),
    'glassesMastery must include 510 「压缩」: ablation showed dropping it fails 5506#1, so ' +
    'without it the claim would be a different loadout');
  for (const id of set) {
    assert.ok(adapter.engine.md.get('skills', id), 'unknown skill ' + id);
  }
}

// --- 7. The reference configs live in one place -----------------------------------------
// The project's central mistake was copying [501,203,301,305] into ~20 scripts, so every
// mechanism was measured on one loadout and the result was reported as if it were the
// solver's ceiling. These assertions pin the fix: the configs are named in loadouts.js, and
// the BEST one really does keep the specs on (that is the whole point of the achievement).
{
  const ref = require('./loadouts');
  assert.ok(ref.BEST.includes(501), 'BEST must keep the x-ray specs equipped');
  assert.ok(ref.BEST.includes(510), 'BEST must include 510, the item the ablation showed is load-bearing');
  assert.strictEqual(ref.BEST.length, 4, 'a loadout is four slots, never more');
  assert.ok(ref.SAVE.includes(501), 'SAVE is the save loadout and also wears the specs');
  assert.notDeepStrictEqual(ref.BEST, ref.SAVE,
    'BEST and SAVE must be different sets: if they were equal, one of the two measurements ' +
    'this project quotes would be a duplicate of the other');
  for (const id of ref.BEST.concat(ref.SAVE)) {
    assert.ok(adapter.engine.md.get('skills', id), 'unknown skill ' + id);
  }
}

console.log('test-shop-loadout: 4-slot shop loadouts, 510 clamps to 1, 513/503 conflicts, summary is pure -- all hold');

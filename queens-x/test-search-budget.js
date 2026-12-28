'use strict';

// Guards the findings recorded in docs/SEARCH_BUDGET.md.
//
// These are not "does the code run" tests. Each one pins a claim that was expensive to
// establish, so that a later change which silently invalidates the claim fails loudly
// instead of quietly shipping:
//
//   1. play() executes a plan in full. If someone adds a commitment window, the
//      documented reason for the current design ("blind execution") stops being true.
//   2. Raising the expansion cap does NOT monotonically help. It is a distortion of
//      which node wins, and the default stays at 400 because of it.
//   3. The two budget knobs are separable: the cap binds long before the clock does.
//
// Tests 2 and 3 are slow by nature (they run real games), so they use the smallest
// sample that still shows the effect -- one chapter, one seed -- and assert only what
// that sample proves. They are NOT win-rate measurements.
const assert = require('node:assert');
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { LEVELS } = require('./audit-deepen');
const { runInstrumented } = require('./diagnose-plan-depth');

const REAL_SAVE = { life: 50, skills: require('./loadouts').SAVE };

// --- 1. Blind execution: the whole plan is applied before replanning ----------------
// Verified across three chapters at two caps; any ratio below 1 means part of a plan
// was abandoned, which would invalidate the SEARCH_BUDGET explanation.
{
  const base = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };
  for (const [chapterId, cap] of [[3201, 400], [1506, 400], [3201, 4000]]) {
    const row = runInstrumented(chapterId, 1, { ...base, ...REAL_SAVE, maxExpanded: cap });
    assert.strictEqual(row.executedPlannedRatio, 1,
      `${chapterId} at cap ${cap}: expected every planned action to be executed ` +
      `(ratio 1), got ${row.executedPlannedRatio}. If a commitment window was added, ` +
      'docs/SEARCH_BUDGET.md must be re-measured.');
    assert.ok(row.plans > 0, `${chapterId} at cap ${cap}: no plans were made`);
  }
}

// --- 2. A bigger cap lengthens the committed prefix -------------------------------
// The mechanism, measured directly: the winning node sits deeper, so more actions are
// committed per replan and there are fewer replans. This is the causal link between
// "more search" and "worse results", and it must survive.
{
  const base = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };
  const small = runInstrumented(3201, 1, { ...base, ...REAL_SAVE, maxExpanded: 400 });
  const large = runInstrumented(3201, 1, { ...base, ...REAL_SAVE, maxExpanded: 4000 });
  assert.ok(large.plannedMaxDepth > small.plannedMaxDepth,
    `expected a 4000 cap to pick a deeper plan than a 400 cap ` +
    `(${large.plannedMaxDepth} vs ${small.plannedMaxDepth})`);
  assert.ok(large.actionsPerPlan > small.actionsPerPlan,
    `expected more blind actions per replan at the bigger cap ` +
    `(${large.actionsPerPlan} vs ${small.actionsPerPlan})`);
  // And the consequence, on the same game: the bigger budget does not win it.
  assert.strictEqual(small.status, 'WIN', 'the 400-cap run of 3201#1 should still win');
  assert.notStrictEqual(large.status, 'WIN',
    'if a bigger cap now WINS 3201#1, the rejected-budget conclusion in ' +
    'docs/SEARCH_BUDGET.md needs re-measuring rather than this assertion being relaxed');
}

// --- 3. The clock is not the binding constraint -----------------------------------
// At the default cap the SEARCH finishes far inside its own budget. If this ever stops
// being true, "raise the cap" starts interacting with the clock and the isolation
// experiments in SEARCH_BUDGET.md would need to be redone.
//
// CORRECTION (2026-11-26): this used to run the full `play()` loop and demand < budget/4.
// That broke when failure-trace backtracking became default, because play() now also spends
// wall clock on speculative verification -- 3201#1 takes ~31 s even though its SEARCH is
// still fast. The claim being pinned is about the cap-versus-clock separability of the
// SEARCH, not about how much optional work the whole game does, so the mechanisms are
// disabled here and the assertion measures what it names. The end-to-end timing budget is
// pinned separately in test-backtrack.js (`test 3201#1`), which is the right place for it.
{
  const options = { ...LEVELS.base, ...REAL_SAVE, seed: 1, certify: false, backtrack: false };
  const result = play(createAdapter({ ...REAL_SAVE, seed: 1 }), 3201, options);
  assert.ok(result.elapsedMs < options.budget / 4,
    `3201#1 finished in ${result.elapsedMs}ms of a ${options.budget}ms budget with the ` +
    'optional mechanisms off; if the SEARCH alone approaches the clock, the cap and the ' +
    'clock are no longer separable and the SEARCH_BUDGET.md isolation experiments must be redone');
}

console.log('test-search-budget: blind execution, cap distortion, clock headroom -- all hold');

'use strict';

// Pins failure-trace backtracking: it must find wins the plain policy cannot, and every
// certificate it hands out must replay to a real win.
//
// WHY THIS EXISTS
// `certify()` follows one line. If that line dies, the certifier learned that the line is
// wrong but never goes back to the sibling it rejected earlier -- and a 2-turn search can
// never prefer "hold this card" for a payoff that only shows up two turns later. Backtracking
// fixes that by mining the failing trajectory for unexplored legal alternatives and trying
// them cheapest-deviation-first.
//
// The two properties that matter, both asserted here:
//   1. it actually certifies games the plain policy loses (measured: 1106#2 etc.)
//   2. a certificate REPLAYS through the engine from a fresh root to a real win
//
// Property 2 is the one that keeps this honest. A certificate is a list of actions; if it
// were recorded against a different state than the real game reaches, the "verified" win
// would be fiction. So the test applies it to a fresh root and requires `isWin()`.
const assert = require('node:assert');
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { backtrack } = require('./certify');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };
const BASE = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };

// Apply an action list to a fresh root. Returns the final node and whether every action was
// legal, which is exactly what the real game does with an adopted plan.
function replay(chapterId, seed, actions) {
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  let applied = 0;
  for (const action of actions) {
    if (node.state.isGameEnd()) break;
    const before = adapter.key(node);
    const next = adapter.apply(node, action);
    if (!next || adapter.key(next) === before) return { node, legal: false, applied };
    node = next;
    applied++;
  }
  return { node, legal: true, applied };
}

// --- 1. Backtracking certifies a game the plain policy loses --------------------------
// 1106 seed 2 loses under the plain policy (it is one of the seeds the 6-seed sweep reports
// losing). Backtracking must produce a certificate for it.
//
// BUDGET: 25000ms turned out to sit right on the edge -- measured 3/3 certifying at a 16-19s
// cost, but 0/3 at 12000ms. That is a 1.3x margin, and on a loaded host the anytime search
// simply ran out of clock and returned UNKNOWN, which made this test flake. 45000ms gives a
// ~2.5x margin (measured 16-22s across runs) and still fails loudly if the mechanism breaks,
// because a broken mechanism never certifies at any budget.
const BACKTRACK_MS = 45000;
{
  const [chapterId, seed] = [1106, 2];
  const adapter = createAdapter({ ...CONFIG, seed });
  const root = adapter.initial(chapterId, { ...CONFIG, seed });
  const found = backtrack(adapter, root, { ms: BACKTRACK_MS, maxDeviations: 2, maxTasks: 50 });
  assert.strictEqual(found.kind, 'WIN_CERTIFIED',
    `expected a certificate for 1106#2 (got ${found.kind}/${found.reason}); this is the ` +
    'case that motivates backtracking at all');
  assert.ok(found.suffix.length > 0, 'a certificate must contain at least one action');
  assert.ok(found.stats.generated > 0,
    'backtracking must have registered sibling alternatives from the failing line');
}

// --- 2. That certificate replays to a real win ----------------------------------------
{
  const [chapterId, seed] = [1106, 2];
  const adapter = createAdapter({ ...CONFIG, seed });
  const root = adapter.initial(chapterId, { ...CONFIG, seed });
  const found = backtrack(adapter, root, { ms: BACKTRACK_MS, maxDeviations: 2, maxTasks: 50 });
  const { node, legal, applied } = replay(chapterId, seed, found.suffix);
  assert.ok(legal, 'every certified action must be legal when replayed from the real root');
  assert.strictEqual(applied, found.suffix.length, 'the whole certificate must apply');
  assert.ok(node.state.isWin(),
    'a certificate must end in a real win when replayed; otherwise it describes a state the ' +
    'game never reaches');
}

// --- 3. The integrated loop adopts certificates without ever turning a win into a loss ---
// The mechanism proof (does backtracking FIND a certificate) is tests 1 and 2 above, at a
// budget where it certifies 3/3. This test is about the whole loop the user actually runs.
//
// GAME CHOICE IS MEASURED, NOT ASSUMED. 1106#2 was the obvious candidate (it is the losing
// seed the mechanism test uses) but it is NOT reliably winnable at the CLI's own backtrack
// budget: measured 0/4 WIN at budget 90000, because it needs ~15-20s of backtracking while
// cli.js grants 12000ms, and raising that allowance to fix one seed is exactly the
// single-seed tuning this project forbids. So the end-to-end assertion uses 1106#1, measured
// WIN 3/3 (39-43s of a 90s budget), and keeps the invariant that matters: a certified win is
// never adopted into a loss.
{
  const [chapterId, seed] = [1106, 1];
  const adapter = createAdapter({ ...CONFIG, seed });
  const result = play(adapter, chapterId, { ...CONFIG, seed, ...BASE,
    maxExpanded: 4000, baseCap: 400 });
  assert.strictEqual(result.status, 'WIN',
    `1106#1 must win end-to-end through the integrated loop (got ${result.status}); it was ` +
    'measured WIN 3/3 before this test was written, so a LOSE here means the loop regressed');
  // Deterministic invariant: if a certificate was found, the run must have won. A certificate
  // adopted into a loss would mean the certificate did not actually describe a winning line.
  const certified = (result.backtracks || []).filter(b => b.kind === 'WIN_CERTIFIED');
  if (certified.length) {
    assert.strictEqual(result.status, 'WIN',
      'a WIN_CERTIFIED backtrack must never end in a non-win: ' +
      JSON.stringify(certified.map(c => c.reason)));
  }
}

// --- 4. Backtracking cannot invent a win on a game that is genuinely lost -------------
// 5205#4 resisted certification in earlier rounds and is a real loss. Requiring WIN here
// would be asserting something untrue; requiring the honest verdict is the correct check.
{
  const [chapterId, seed] = [5205, 4];
  const adapter = createAdapter({ ...CONFIG, seed });
  const root = adapter.initial(chapterId, { ...CONFIG, seed });
  const found = backtrack(adapter, root, { ms: 8000, maxDeviations: 2, maxTasks: 25 });
  if (found.kind === 'WIN_CERTIFIED') {
    // If it ever does certify, the certificate must still replay -- never accept a win on
    // the strength of the verdict alone.
    const { node } = replay(chapterId, seed, found.suffix);
    assert.ok(node.state.isWin(),
      'even for a hard seed, a certificate must replay to a real win');
  } else {
    assert.ok(typeof found.reason === 'string' && found.reason.length > 0,
      'a non-certifying verdict must explain how deep it searched, so "no line found in ' +
      'd<=2" is never mistaken for "no line exists"');
    assert.notStrictEqual(found.kind, 'WIN_CERTIFIED');
  }
}

// --- 5. Speculative work must stay inside its budget, including on clock-marginal games ---
// The regression that actually happened: 3201#1 already needs most of its 90 s budget, and
// backtracking pushed it into a TIMEOUT.
//
// The first attempt at this test asserted "3201#1 must WIN", which turned out to measure the
// HOST rather than the code: with backtracking the game finishes at 77-84 s of 90 s, so a
// loaded machine times out and an idle one wins. That flake led to the real defect, which is
// measured below:
//
//   `backtrack` spent 21.5-35 s against a 12 s budget (2-3x over) because it registered each
//   decision point's alternatives by replaying the whole path from the origin, with NO clock
//   check. `run: 0` in the stats proved the entire overspend was that registration phase.
//
// The guard added in certify.js truncates registration at the deadline. That cannot lose a
// win -- the task loop below is also clock-bounded, so alternatives registered after the
// deadline were never going to be tried -- and it restores the reserve that 3201#1 depends on.
//
// What is asserted here is therefore the deterministic invariant (spend <= budget), not the
// host-dependent win. Winnability of 3201#1 is covered by the multi-seed swarms elsewhere;
// what this project treats as unacceptable is speculative work eating a game's headroom.
{
  const [chapterId, seed] = [3201, 1];
  const adapter = createAdapter({ ...CONFIG, seed });
  const result = play(adapter, chapterId, { ...CONFIG, seed, ...BASE,
    maxExpanded: 4000, baseCap: 400 });

  const backtracks = result.backtracks || [];
  for (const entry of backtracks) {
    // 5% slack for the clock read after the work has already been started; anything larger
    // means an unclocked phase crept back in.
    assert.ok(entry.spentMs <= entry.budgetMs * 1.05,
      `a backtrack spent ${entry.spentMs}ms against a ${entry.budgetMs}ms budget ` +
      `(${(entry.spentMs / entry.budgetMs).toFixed(1)}x). An unclocked phase is back: this ` +
      'is exactly what ate 3201#1 headroom and turned wins into timeouts.');
  }
  // The 20% total cap on speculative work must also hold, so a run cannot chip away the
  // whole game in many small attempts.
  const spent = backtracks.reduce((total, entry) => total + entry.spentMs, 0);
  assert.ok(spent <= BASE.budget * 0.20 + 1000,
    `backtracking spent ${spent}ms of a ${BASE.budget}ms game; the cap is 20%`);
  // And the outcome must be a decision, not a crash loop: WIN or an honest TIMEOUT.
  assert.ok(['WIN', 'TIMEOUT'].includes(result.status),
    `3201#1 must end in a decision (got ${result.status})`);
}

console.log('test-backtrack: failure-trace backtracking finds new wins, certificates replay, no invented wins');

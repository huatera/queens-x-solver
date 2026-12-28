'use strict';

// Does raising the cap win games by finding a TERMINAL win node (a proof), or by
// committing to a deep non-terminal node that merely looks good?
//
// WHY THIS EXISTS
// A proposed fix says: keep the plan the base budget (cap 400) would return, and let extra
// budget replace it ONLY when it finds a full winning line. That is sound, but its gain
// depends entirely on a fact nobody has measured: among the games a bigger cap flips from
// LOSE to WIN, how many were won because `search()` actually reached an `isWin()` node
// (which it already returns immediately in both budgets), versus because it picked a
// deeper node whose heuristic value happened to be higher?
//
// If the answer is "all of them were heuristic deep picks", the proposed rule gains ZERO
// on exactly the games it was invented to explain, and it must be reported that way rather
// than shipped as an improvement.
//
// The instrument is `search()`'s own `solved` flag: true means it returned on
// `next.state.isWin()`, i.e. that plan ends in a real terminal win under the cloned RNG.
const { performance } = require('node:perf_hooks');
const { createAdapter } = require('./adapter');
const { search } = require('./search');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };

function runProbe(chapterId, seed, options) {
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  const started = performance.now();
  const maxMs = options.budget ?? 90000;
  const maxActions = options.maxActions ?? 600;
  const plans = [];
  let status;
  while (!node.state.isGameEnd() && plans.reduce((n, p) => n + p.executed, 0) < maxActions &&
         node.state.turn <= (options.maxTurns ?? 40)) {
    if (performance.now() - started >= maxMs) { status = 'TIMEOUT'; break; }
    const remaining = maxMs - (performance.now() - started);
    const result = search(adapter, node, { ms: Math.min(options.ms ?? 45000, remaining),
      beam: options.beam ?? 10, depth: options.depth ?? 28, turns: options.turns ?? 2,
      maxExpanded: options.maxExpanded });
    let planned = result.path;
    if (!planned.length) {
      const available = adapter.actions(node);
      const fallback = available.find(a => a.kind === 'endTurn') || available[0];
      if (!fallback) { status = 'STUCK'; break; }
      planned = [fallback];
    }
    let executed = 0;
    for (const action of planned) {
      if (node.state.isGameEnd()) break;
      const previousKey = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === previousKey) break;
      node = next; executed++;
    }
    plans.push({ planned: planned.length, executed, expanded: result.expanded,
      solved: !!result.solved, plannedMs: result.elapsedMs,
      // The `depth` of the node search() picked. A plan longer than 1 that is NOT solved
      // is a heuristic commitment, not a proof.
      pickedDepth: result.path.length });
    if (!executed) { status = 'STUCK'; break; }
  }
  if (!status) status = node.state.isGameEnd() ? node.state.isLose() ? 'LOSE' : 'WIN' : 'LIMIT';
  return { chapterId, seed, cap: options.maxExpanded, status, plans,
    // The decisive counters.
    plansSolved: plans.filter(p => p.solved).length,
    everSolved: plans.some(p => p.solved),
    maxPickedDepth: plans.length ? Math.max(...plans.map(p => p.pickedDepth)) : 0,
    elapsedMs: Math.round(performance.now() - started) };
}

function main(argv = process.argv.slice(2)) {
  const pairs = argv.filter(a => /^\d+:\d+$/.test(a)).map(a => a.split(':').map(Number));
  const targets = pairs.length ? pairs : [[3201, 1], [1506, 1], [5506, 1]];
  const base = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };
  for (const [chapterId, seed] of targets) {
    for (const cap of argv.includes('--caps')
      ? argv.slice(argv.indexOf('--caps') + 1).filter(a => /^\d+$/.test(a)).map(Number)
      : [400, 4000]) {
      const row = runProbe(chapterId, seed, { ...base, maxExpanded: cap });
      process.stdout.write(JSON.stringify(row) + '\n');
    }
  }
}

module.exports = { runProbe };
if (require.main === module) main();

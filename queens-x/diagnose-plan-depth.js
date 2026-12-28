'use strict';

// Instrument play() to see HOW MUCH of each plan gets executed blindly.
//
// The question this answers: when the expansion cap is raised, does the search pick
// plans that reach deeper into turn 2, and does play() then commit those actions without
// ever replanning? If yes, "bigger cap" silently means "fewer opportunities to react",
// which is a mechanism that a raw win/loss count cannot show.
//
// It reproduces cli.js play() exactly, with counters added. Deliberately NOT a copy of
// the scoring logic -- it imports search() and the adapter, so the numbers describe the
// real solver and cannot drift from it.
//
// Usage:
//   node queens-x/diagnose-plan-depth.js 5206:1 3201:1 --nodes 400 --nodes 4000
const { performance } = require('node:perf_hooks');
const { createAdapter } = require('./adapter');
const { search } = require('./search');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };

function runInstrumented(chapterId, seed, options) {
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  const started = performance.now();
  const maxMs = options.budget ?? 20000;
  const maxActions = options.maxActions ?? 600;
  let expanded = 0, status, plans = [], turnsSeen = new Set();
  while (!node.state.isGameEnd() && plans.reduce((n, p) => n + p.executed, 0) < maxActions &&
         node.state.turn <= (options.maxTurns ?? 25)) {
    if (performance.now() - started >= maxMs) { status = 'TIMEOUT'; break; }
    const remaining = maxMs - (performance.now() - started);
    const rootTurn = node.state.turn;
    const result = search(adapter, node, { ms: Math.min(options.ms ?? 400, remaining),
      beam: options.beam ?? 10, depth: options.depth ?? 28, turns: options.turns ?? 2,
      maxExpanded: options.maxExpanded, diverse: options.diverse });
    expanded += result.expanded;
    let planned = result.path;
    if (!planned.length) {
      const available = adapter.actions(node);
      const fallback = available.find(a => a.kind === 'endTurn') || available[0];
      if (!fallback) { status = 'STUCK'; break; }
      planned = [fallback];
    }
    // What the plan CLAIMS it will do, versus how far it gets. The gap is the point:
    // play() executes until the game ends or the key stops changing, so a plan that
    // was chosen for its far-turn value is applied in full.
    let executed = 0, turnsInPlan = new Set(), endInPlan = planned.some(a => a.kind === 'endTurn');
    for (const action of planned) {
      if (node.state.isGameEnd()) break;
      const previousKey = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === previousKey) break;
      node = next; executed++;
      turnsInPlan.add(node.state.turn);
      turnsSeen.add(node.state.turn);
    }
    plans.push({ rootTurn, planned: planned.length, executed, endInPlan,
      turns: [...turnsInPlan] });
    if (!executed) { status = 'STUCK'; break; }
  }
  if (!status) status = node.state.isGameEnd() ? node.state.isLose() ? 'LOSE' : 'WIN' : 'LIMIT';
  const executedTotal = plans.reduce((n, p) => n + p.executed, 0);
  const plannedTotal = plans.reduce((n, p) => n + p.planned, 0);
  return {
    status, executedTotal, expanded, plans: plans.length,
    // `planned` is the depth of the node search() picked as `best`. search() maximises
    // over EVERY expanded node, not over root actions, so a bigger budget can make the
    // winner a deeper node -- which lengthens the blindly executed prefix even though
    // the decision being made is still only "which card do I play first".
    plannedAvgDepth: plans.length ? +(plannedTotal / plans.length).toFixed(2) : 0,
    plannedMaxDepth: plans.length ? Math.max(...plans.map(p => p.planned)) : 0,
    executedPlannedRatio: plannedTotal ? +(executedTotal / plannedTotal).toFixed(2) : 0,
    // Actions per replan is the real "blindness" measure: higher = fewer chances to
    // reconsider. `multiTurnPlans` counts plans whose execution crossed a turn boundary.
    actionsPerPlan: plans.length ? +(executedTotal / plans.length).toFixed(2) : 0,
    multiTurnPlans: plans.filter(p => p.turns.length > 1).length,
    plansCrossingEndTurn: plans.filter(p => p.endInPlan).length,
    elapsedMs: Math.round(performance.now() - started)
  };
}

function main() {
  const args = process.argv.slice(2);
  const pairs = args.filter(a => /^\d+:\d+$/.test(a)).map(a => a.split(':').map(Number));
  const nodeCaps = [];
  for (let i = 0; i < args.length; i++) if (args[i] === '--nodes') nodeCaps.push(Number(args[++i]));
  if (!pairs.length) pairs.push([5206, 1]);
  if (!nodeCaps.length) nodeCaps.push(400, 4000);
  const base = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };
  for (const [chapterId, seed] of pairs) {
    for (const cap of nodeCaps) {
      const row = runInstrumented(chapterId, seed, { ...base, maxExpanded: cap });
      process.stdout.write(JSON.stringify({ chapterId, seed, cap, ...row }) + '\n');
    }
  }
}

module.exports = { runInstrumented };
if (require.main === module) main();

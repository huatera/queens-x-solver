'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const config = require('./config');
const { createAdapter } = require('./adapter');
const { search, describeAction } = require('./search');
function parseArgs(args) {
  const positional = [], flags = {};
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) { positional.push(args[i]); continue; }
    const key = args[i].slice(2);
    flags[key] = args[i + 1] && !args[i + 1].startsWith('--') ? args[++i] : true;
  }
  return { positional, flags };
}
function play(adapter, chapterId, options = {}) {
  let node = adapter.initial(chapterId, options);
  const initial = adapter.view(node), trace = [];
  const started = performance.now();
  let expanded = 0, failedTransitions = 0, status;
  const maxMs = options.budget ?? 20000;
  const maxActions = options.maxActions ?? 200;
  while (!node.state.isGameEnd() && trace.length < maxActions && node.state.turn <= (options.maxTurns ?? 25)) {
    if (performance.now() - started >= maxMs) { status = 'TIMEOUT'; break; }
    const remaining = maxMs - (performance.now() - started);
    const useExact = options.exact || (!options.noExact && node.state.chapter.puzzleLessonCategory != null);
    const result = useExact
      ? require('./exact').searchExact(adapter, node, { ms: remaining, depth: options.exactDepth ?? 45, strict: options.strict })
      : search(adapter, node, { ms: Math.min(options.ms ?? 400, remaining),
        beam: options.beam ?? 10, depth: options.depth ?? 28, turns: options.turns ?? 2,
        strict: options.strict, onError: options.onError });
    expanded += result.expanded; failedTransitions += result.failedTransitions;
    if (useExact && !result.solved) { status = result.proof === 'budget-exhausted' ? 'TIMEOUT' : 'LIMIT'; break; }
    let planned = result.path;
    if (!planned.length) {
      const available = adapter.actions(node);
      const fallback = available.find(a => a.kind === 'endTurn') || available[0];
      if (!fallback) { status = 'STUCK'; break; }
      planned = [fallback];
    }
    let changed = false;
    for (const action of planned) {
      if (node.state.isGameEnd() || trace.length >= maxActions) break;
      const description = describeAction(action, node, adapter.engine.md);
      const previousKey = adapter.key(node);
      const next = adapter.apply(node, action);
      if (!next || adapter.key(next) === previousKey) break;
      node = next; changed = true;
      trace.push({ action, description, state: adapter.view(node) });
      if (options.onStep) options.onStep(trace.at(-1));
    }
    if (!changed) { status = 'STUCK'; break; }
  }
  if (!status) status = node.state.isGameEnd() ? node.state.isLose() ? 'LOSE' : 'WIN' : 'LIMIT';
  return { chapterId, status, initial, final: adapter.view(node), actions: trace.length,
    expanded, failedTransitions, elapsedMs: Math.round(performance.now() - started), trace };
}
async function main(args = process.argv.slice(2)) {
  const { positional, flags } = parseArgs(args);
  const command = positional[0];
  if (!['solve', 'test', 'next'].includes(command)) {
    console.log('Queens X 原版引擎求解器\n\nnode queens-x/cli.js solve 1101 [--seed 1] [--life 100] [--skills 101,102] [--ms 400] [--budget 20000]\nnode queens-x/cli.js test --all [--trials 1] [--budget 5000]\nnode queens-x/cli.js next saved-live-snapshot.json\n\n默认装备为空，不代表当前玩家配置；Puzzle Lesson 使用原版固定设置。');
    return;
  }
  const options = { seed: Number(flags.seed || 1), life: Number(flags.life || 100),
    skills: flags.skills ? String(flags.skills).split(',').filter(Boolean).map(Number) : [],
    ms: Number(flags.ms || 400), beam: Number(flags.beam || 10), depth: Number(flags.depth || 28),
    budget: Number(flags.budget || 20000), maxTurns: Number(flags['max-turns'] || 25),
    maxActions: Number(flags['max-actions'] || 200), strict: !!flags.strict,
    exact: !!flags.exact, noExact: !!flags['no-exact'], exactDepth: Number(flags['exact-depth'] || 45) };
  if (command === 'next') {
    const { decodeGraph } = require('./graph');
    const adapter = createAdapter(options);
    const saved = JSON.parse(fs.readFileSync(path.resolve(positional[1]), 'utf8'));
    if (saved.game !== 'QueensX' || saved.viewBound !== true) throw new Error('Expected a bound Queens X snapshot');
    const node = { state: decodeGraph(saved.graph, adapter.engine.X.__classes), rng: adapter.engine.getRng() };
    const result = search(adapter, node, options);
    console.log(JSON.stringify({ state: adapter.view(node), action: result.path[0] || null,
      description: describeAction(result.path[0], node, adapter.engine.md),
      warning: 'Future random outcomes are sampled; live suggestions must replan after each action.',
      expanded: result.expanded, failedTransitions: result.failedTransitions }, null, 2));
    return;
  }
  const summary = [];
  const tableEngine = createAdapter(options);
  const ids = flags.all ? tableEngine.engine.md.getAll('chapters').map(c => c.id) :
    String(positional[1] || '1101').split(',').map(Number);
  const trials = Number(flags.trials || 1);
  if (!Number.isInteger(trials) || trials < 1 || trials > 1000) throw new Error('trials must be 1..1000');
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  fs.mkdirSync(config.dataDir, { recursive: true });
  for (const chapterId of ids) {
    if (!tableEngine.engine.md.get('chapters', chapterId)) throw new Error('Unknown chapter: ' + chapterId);
    for (let trial = 0; trial < trials; trial++) {
      const seed = options.seed + trial;
      try {
        const adapter = createAdapter({ ...options, seed });
        const result = play(adapter, chapterId, options);
        const { trace, initial, final, ...stats } = result;
        const row = { ...stats, seed, life: final.life, turn: final.turn, remaining: final.conds?.length };
        summary.push(row);
        console.log(JSON.stringify(row));
        if (command === 'solve') {
          const target = path.join(config.dataDir, `solve-${chapterId}-${runId}-${seed}.json`);
          fs.writeFileSync(target, JSON.stringify({ profile: options, ...result }, null, 2) + '\n');
          console.log('Trace: ' + target);
        }
      } catch (error) {
        const row = { chapterId, seed, status: 'ERROR', error: error.stack || String(error) };
        summary.push(row); console.error(JSON.stringify(row));
      }
    }
  }
  const counts = summary.reduce((acc, row) => { acc[row.status] = (acc[row.status] || 0) + 1; return acc; }, {});
  const report = { game: 'QueensX', at: new Date().toISOString(), profile: options, counts, results: summary };
  const target = path.join(config.dataDir, `report-${runId}.json`);
  fs.writeFileSync(target, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ counts, report: target }));
  if (counts.ERROR) process.exitCode = 1;
}
module.exports = { play, parseArgs, main };
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });

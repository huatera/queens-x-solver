'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const { parseArgs } = require('./cli');
const { dataDir } = require('./config');
const root = __dirname;
function frozenModule(name, replacements = {}, sourceOverride = null) {
  const filename = path.join(root, `${name}.js`);
  const saved = path.join(root, 'benchmarks/v1', `${name}.js`);
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  const originalRequire = Module.createRequire(filename);
  loaded.require = request => Object.prototype.hasOwnProperty.call(replacements, request) ? replacements[request] : originalRequire(request);
  loaded._compile(sourceOverride ?? fs.readFileSync(saved, 'utf8'), filename);
  return loaded.exports;
}
function implementation(mode, limits = {}) {
  if (mode === 'current' && !limits.maxExpanded) return { ...require('./adapter'), play: require('./cli').play };
  const adapter = mode === 'baseline' ? frozenModule('adapter') : require('./adapter');
  let search;
  if (mode === 'baseline' && limits.maxExpanded) {
    // Instrument only a node stop in the frozen algorithm, keeping scoring/selection intact.
    const source = fs.readFileSync(path.join(root, 'benchmarks/v1/search.js'), 'utf8');
    const stop = 'if (performance.now() >= deadline) break outer;';
    if (!source.includes(stop)) throw new Error('Frozen node-budget instrumentation point changed');
    search = frozenModule('search', {}, source.replace(stop,
      'if (performance.now() >= deadline || expanded >= (options.maxExpanded ?? Infinity)) break outer;'));
  } else search = mode === 'baseline' ? frozenModule('search') : require('./search');
  if (limits.maxExpanded) {
    const originalSearch = search.search;
    search = { ...search, search: (adapter, node, options) => originalSearch(adapter, node,
      { ...options, ms: 60000, maxExpanded: limits.maxExpanded }) };
  }
  const overrides = { './adapter': adapter, './search': search };
  const cli = mode === 'baseline' ? frozenModule('cli', overrides) :
    frozenModule('cli', overrides, fs.readFileSync(path.join(root, 'cli.js'), 'utf8'));
  return { ...adapter, play: cli.play };
}
function fingerprint(mode) {
  return Object.fromEntries(['adapter', 'search', 'cli'].map(name => {
    const file = mode === 'baseline' ? path.join(root, 'benchmarks/v1', name + '.js') : path.join(root, name + '.js');
    return [name, crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')];
  }));
}
async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const mode = String(flags.mode || 'current');
  if (!['baseline', 'current'].includes(mode)) throw new Error('mode must be baseline or current');
  const ids = String(flags.ids || '3101,5101,5401').split(',').map(Number);
  const seeds = String(flags.seeds || '1,2,3').split(',').map(Number);
  const options = { budget: Number(flags.budget || 4000), ms: Number(flags.ms || 200),
    beam: Number(flags.beam || 10), depth: Number(flags.depth || 28), life: Number(flags.life || 100),
    skills: flags.skills ? String(flags.skills).split(',').map(Number) : [],
    maxActions: 200, maxTurns: 25, strict: true,
    maxExpanded: flags.nodes ? Number(flags.nodes) : undefined };
  const impl = implementation(mode, options);
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const output = path.join(dataDir, `benchmark-${mode}-${runId}.json`);
  fs.mkdirSync(dataDir, { recursive: true });
  const report = { mode, at: new Date().toISOString(), sourceSha256: fingerprint(mode), profile: options,
    searchBudget: options.maxExpanded ? { kind: 'fixed-expansions', maxExpanded: options.maxExpanded,
      perSearchWallSafetyMs: 60000, baselineInstrumentation: 'add node-stop only; original scoring/selection retained' }
      : { kind: 'wall-clock', perSearchMs: options.ms }, ids, seeds, results: [] };
  for (const chapterId of ids) for (const seed of seeds) {
    try {
      const adapter = impl.createAdapter({ ...options, seed });
      const result = impl.play(adapter, chapterId, options);
      const row = { chapterId, seed, status: result.status, life: result.final.life, turn: result.final.turn,
        remaining: result.final.conds, actions: result.actions, expanded: result.expanded,
        elapsedMs: result.elapsedMs, failedTransitions: result.failedTransitions };
      report.results.push(row);
      if (flags.traces) {
        fs.writeFileSync(path.join(dataDir, `benchmark-${mode}-${runId}-${chapterId}-s${seed}.json`),
          JSON.stringify({ sourceSha256: report.sourceSha256, profile: { ...options, seed }, ...result }, null, 2) + '\n');
      }
      console.log(JSON.stringify(row));
    } catch (error) {
      report.results.push({ chapterId, seed, status: 'ERROR', error: error.stack });
      console.error(JSON.stringify(report.results.at(-1)));
    }
    report.counts = report.results.reduce((acc, r) => { acc[r.status] = (acc[r.status] || 0) + 1; return acc; }, {});
    fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  }
  console.log(JSON.stringify({ report: output, counts: report.counts }));
  if (report.counts.ERROR) process.exitCode = 1;
}
module.exports = { frozenModule, implementation, fingerprint };
if (require.main === module) main().catch(error => { console.error(error.stack); process.exitCode = 1; });

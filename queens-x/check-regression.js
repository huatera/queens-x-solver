'use strict';

// Multi-seed regression guard.
//
// Why this exists: twice in one session a scoring change that looked correct in
// isolation silently broke games that used to win (a "fixed" currentCombo formula
// flipped 5205 seed 1 from WIN to LOSE; raising the search budget flipped five
// games from WIN to LOSE). Single-chapter checks do not catch that, because a
// heuristic change trades wins across chapters. So every scoring edit must be
// validated against a frozen multi-seed baseline, and any W -> L counts as a
// failure even if the total win count also rises.
//
// Usage:
//   node check-regression.js                     # re-run the baseline config now
//   node check-regression.js --report <file>     # compare a saved cli report
//   node check-regression.js --seeds 1,2         # narrower, must match baseline keys
//   node check-regression.js --baseline <file>   # use another frozen baseline
//
// Exit code 1 means at least one game regressed.
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { parseArgs } = require('./cli');

const defaultBaselinePath = path.join(__dirname, 'regression-baseline.json');

function loadBaseline(file = defaultBaselinePath) {
  const target = path.resolve(file);
  if (!fs.existsSync(target)) throw new Error('Missing regression baseline at ' + target);
  return JSON.parse(fs.readFileSync(target, 'utf8'));
}

function gameKey(chapterId, seed) {
  return `${chapterId}#${seed}`;
}

// Compare a map of key -> status against the baseline.
function compare(baseline, observed) {
  const regressions = [];
  const improvements = [];
  const missing = [];
  const unknown = [];
  for (const [key, expected] of Object.entries(baseline.games)) {
    if (!(key in observed)) { missing.push(key); continue; }
    const actual = observed[key];
    if (expected === 'WIN' && actual !== 'WIN') regressions.push({ game: key, expected, actual });
    else if (expected !== 'WIN' && actual === 'WIN') improvements.push({ game: key, expected, actual });
  }
  for (const key of Object.keys(observed)) if (!(key in baseline.games)) unknown.push(key);
  return { regressions, improvements, missing, unknown };
}

// Re-run the sweep using the freeze's own configuration, so a baseline created for
// a different scenario (for example the 50-life real save) can be checked too.
function runSweep(seeds, baseOptions) {
  const options = { ...baseOptions, maxActions: baseOptions.maxActions ?? 200 };
  const catalogue = createAdapter({ seed: seeds[0] });
  const ids = catalogue.engine.md.getAll('chapters').map(chapter => chapter.id);
  const observed = {};
  for (const chapterId of ids) {
    for (const seed of seeds) {
      const adapter = createAdapter({ ...options, seed });
      const result = play(adapter, chapterId, { ...options, seed });
      observed[gameKey(chapterId, seed)] = result.status;
    }
    process.stderr.write(`\r${chapterId}   `);
  }
  process.stderr.write('\n');
  return observed;
}

function observeFromReport(file) {
  const report = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const observed = {};
  for (const row of report.results) observed[gameKey(row.chapterId, row.seed)] = row.status;
  return observed;
}

function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  const baselineFile = flags.baseline ? String(flags.baseline) : defaultBaselinePath;
  const baseline = loadBaseline(baselineFile);
  const seeds = flags.seeds
    ? String(flags.seeds).split(',').filter(Boolean).map(Number)
    : [...new Set(Object.keys(baseline.games).map(key => Number(key.split('#')[1])))].sort((a, b) => a - b);
  if (!seeds.length || seeds.some(seed => !Number.isSafeInteger(seed))) {
    throw new Error('--seeds must be integers');
  }

  const observed = flags.report ? observeFromReport(flags.report) : runSweep(seeds, baseline.config);
  const result = compare(baseline, observed);
  const observedWins = Object.values(observed).filter(status => status === 'WIN').length;

  const summary = {
    baseline: { file: path.basename(baselineFile), source: baseline.sourceReport,
      config: baseline.config, counts: baseline.counts },
    comparedGames: Object.keys(observed).length,
    observedWins,
    regressions: result.regressions,
    improvements: result.improvements,
    missing: result.missing.length,
    unknownGames: result.unknown.length,
    verdict: result.regressions.length ? 'REGRESSION' : 'OK'
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  if (result.regressions.length) process.exitCode = 1;
}

if (require.main === module) {
  try { main(); }
  catch (error) { console.error(error.stack || String(error)); process.exitCode = 1; }
}

module.exports = { loadBaseline, compare, runSweep, observeFromReport };
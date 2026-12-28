'use strict';

// Does the freeze guard make unstable chapters STABLE, not just non-regressing?
//
// WHY THIS EXISTS
// The guard was adopted for one reason: raising the cap must not lose games you already win
// (zero W->L). But while re-checking that, two chapters that had been 5/6 turned into 6/6
// under `cap 4000 + baseCap 400` -- 1502 went `WLWWWW -> WWWWWW` and 1504 `WWWLWW ->
// WWWWWW`. That is a different and much stronger claim than "no regression": the guard can
// also CLOSE a gap. So the stability question deserves its own measurement over every
// unstable chapter, in both directions:
//
//   regression   a seed that won at cap 400 and loses under the guard  -> must be zero
//   gained       a seed that lost at cap 400 and wins under the guard   -> the upside
//
// Reporting only the total would hide a swap (lose one seed, gain another) as improvement,
// which is exactly the mistake `check-regression.js` exists to prevent elsewhere.
const { createAdapter } = require('./adapter');
const { play } = require('./cli');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };
const OPTS = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600 };
const SEEDS = [1, 2, 3, 4, 5, 6];

function run(chapterId, seed, mode) {
  const adapter = createAdapter({ ...CONFIG, seed });
  const options = mode === 'guard'
    ? { ...CONFIG, ...OPTS, seed, maxExpanded: 4000, baseCap: 400 }
    : { ...CONFIG, ...OPTS, seed, maxExpanded: 400 };
  const result = play(adapter, chapterId, options);
  return { status: result.status, life: result.final.life, actions: result.actions };
}

function compare(chapterId, seeds = SEEDS) {
  const base = {}, guard = {};
  for (const seed of seeds) {
    base[seed] = run(chapterId, seed, 'base');
    guard[seed] = run(chapterId, seed, 'guard');
    process.stderr.write(`\r${chapterId}#${seed} base=${base[seed].status} guard=${guard[seed].status}   `);
  }
  const regressions = seeds.filter(seed => base[seed].status === 'WIN' && guard[seed].status !== 'WIN');
  const gained = seeds.filter(seed => base[seed].status !== 'WIN' && guard[seed].status === 'WIN');
  const baseWins = seeds.filter(seed => base[seed].status === 'WIN').length;
  const guardWins = seeds.filter(seed => guard[seed].status === 'WIN').length;
  return {
    chapterId,
    baseWins, guardWins, measured: seeds.length,
    baseStable: baseWins === seeds.length, guardStable: guardWins === seeds.length,
    regressions: regressions.map(seed => ({ seed, life: guard[seed].life })),
    gained,
    base: seeds.map(seed => base[seed].status),
    guard: seeds.map(seed => guard[seed].status)
  };
}

function main(argv = process.argv.slice(2)) {
  const chapters = argv.filter(a => /^\d+$/.test(a)).map(Number);
  const ids = chapters.length ? chapters : [1502, 1504];
  const rows = ids.map(id => compare(id));
  process.stderr.write('\n');
  const regressions = rows.reduce((n, row) => n + row.regressions.length, 0);
  const newlyStable = rows.filter(row => !row.baseStable && row.guardStable);
  process.stdout.write(JSON.stringify({
    seeds: SEEDS,
    // Any of these is a hard failure: the guard must never cost a win.
    totalRegressions: regressions,
    regressionsDetail: rows.flatMap(row => row.regressions.map(r => ({ ...r, chapterId: row.chapterId }))),
    newlyStable: newlyStable.map(row => row.chapterId),
    rows
  }, null, 2) + '\n');
}

module.exports = { compare, run, SEEDS };
if (require.main === module) main();

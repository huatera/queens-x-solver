'use strict';

// Re-run ONLY the games that lost, at a chosen budget level, and diff per game.
//
// Rationale: expanding every game to compare budgets wastes most of the wall clock on
// games that already win -- a win at a bigger budget proves nothing about whether the
// budget was the binding constraint. The measurement that matters is:
//
//   of the N games that LOSE at the default budget, how many WIN at a bigger one?
//
// That is a directed experiment: the losing set is the treatment sample, and any flip
// is a game the default budget was demonstrably too small for. Regressions (a game that
// won and no longer does) cannot occur because winners are not re-run -- but that also
// means this script says nothing about the *cost* of raising the budget. `audit-deepen`
// on the full set answers that, and the two numbers must not be confused.
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { LEVELS, runOne } = require('./audit-deepen');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };

// `chapter:seed` pairs that LOSE at the default budget (seeds 1-3, real save).
const DEFAULTS = [
  [1105, 1], [1505, 1], [3101, 1], [5206, 1], [5504, 1],
  [1401, 2], [1403, 2], [1405, 2], [1503, 2], [3201, 2], [5206, 2],
  [1105, 3], [3201, 3], [5102, 3], [5104, 3], [5202, 3], [5206, 3],
  [1106, 1], [1206, 1], [1306, 1], [1406, 1], [5205, 1],
  [1106, 2], [1306, 2], [1402, 2], [1404, 2], [1502, 2], [1506, 2], [5205, 2], [5401, 2],
  [1206, 3], [1306, 3], [5205, 3]
];

function parseArgs(args) {
  const out = { level: 'more', pairs: DEFAULTS, shard: null, nodes: null, turns: null, out: null };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--level') out.level = String(args[++i]);
    else if (args[i] === '--nodes') out.nodes = Number(args[++i]);
    else if (args[i] === '--turns') out.turns = Number(args[++i]);
    else if (args[i] === '--out') out.out = String(args[++i]);
    else if (args[i] === '--pairs') {
      out.pairs = String(args[++i]).split(',').filter(Boolean)
        .map(pair => pair.split(':').map(Number));
    } else if (args[i] === '--shard') {
      const [index, count] = String(args[++i]).split('/').map(Number);
      out.shard = { index, count };
    }
  }
  if (!LEVELS[out.level]) throw new Error('--level must be one of ' + Object.keys(LEVELS).join(', '));
  return out;
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  // `--turns` overrides the search horizon, holding everything else fixed. This is the
  // knob that tests the BLIND EXECUTION hypothesis: play() executes a whole planned path
  // without replanning, so a horizon of 2 commits the second turn to a future that was
  // only SAMPLED. Shrinking the horizon to 1 should then help, if that is the mechanism.
  const level = { ...LEVELS[args.level],
    ...(args.nodes == null ? {} : { maxExpanded: args.nodes }),
    ...(args.turns == null ? {} : { turns: args.turns }) };
  const mine = args.shard
    ? args.pairs.filter((_, i) => i % args.shard.count === args.shard.index)
    : args.pairs;
  const rows = [];
  for (let i = 0; i < mine.length; i++) {
    const [chapterId, seed] = mine[i];
    const row = runOne(chapterId, seed, CONFIG, level);
    rows.push(row);
    process.stderr.write(`\r${chapterId}#${seed} ${row.status} ${i + 1}/${mine.length}   `);
  }
  if (mine.length) process.stderr.write('\n');
  const counts = {};
  for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
  const payload = JSON.stringify({ level: args.level, options: level,
    shard: args.shard, games: rows.length, counts, rows }, null, 2) + '\n';
  if (args.out) {
    const fs = require('node:fs'), path = require('node:path');
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, payload);
  }
  process.stdout.write(payload);
}

module.exports = { DEFAULTS, CONFIG };
if (require.main === module) main();

'use strict';

// Are the slow wins real wins, or artifacts of an idle CPU?
//
// WHY THIS EXISTS
// search() is bounded by a WALL-CLOCK deadline (`performance.now() + ms`), not by an
// expansion count, so how far it looks depends on how busy the machine is. That is a
// real threat to every claim built on a sweep run with several workers: a game that
// wins in 60 s on an idle box can TIMEOUT when three other solves compete for the CPU.
//
// It is not hypothetical. Loadout `single` = [510,501,203,301] won 5303 seeds 1 and 5
// when run alone, then TIMEOUTed on both in the 3-worker sweep, and re-running 5303#1
// alone TIMEOUTed again -- so the flip is real and the "alone" win was the outlier.
//
// So a win is only load-bearing if it survives being slow. This tool takes the games
// whose winning attempt exceeded a threshold (default 20 s: the median win is under 2 s,
// so these are the ~2% where the deadline is actually binding) and re-runs JUST those
// attempts SERIALLY, one process, no contention. Any attempt that no longer wins is
// reported as a `flakyWin` -- a result that must not be quoted as a cleared chapter.
//
// The threshold exists because re-running all 534 is exactly the sweep we already have;
// re-running the slow tail costs minutes and answers the question that matters.
const fs = require('node:fs');
const path = require('node:path');
const { LOADOUTS, runOne, loadRows } = require('./audit-loadout');

function parseArgs(argv) {
  const out = { from: null, out: null, thresholdMs: 20000, life: 50, loadouts: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from') out.from = String(argv[++i]);
    else if (argv[i] === '--out') out.out = String(argv[++i]);
    else if (argv[i] === '--threshold-ms') out.thresholdMs = Number(argv[++i]);
    else if (argv[i] === '--life') out.life = Number(argv[++i]);
    else if (argv[i] === '--loadouts') out.loadouts = String(argv[++i]).split(',').filter(Boolean);
  }
  return out;
}

// Pick the winning attempts that were slow enough for the deadline to matter.
// Only WINS are collected: a loss or timeout is not a claim that needs defending, and
// re-running those would conflate "slow" with "bad".
function slowWins(rows, { thresholdMs, loadouts }) {
  const picked = [];
  for (const row of rows) {
    for (const attempt of row.attempts || []) {
      if (loadouts && !loadouts.includes(attempt.loadout)) continue;
      if (attempt.status !== 'WIN') continue;
      if (!(attempt.elapsedMs >= thresholdMs)) continue;
      picked.push({ chapterId: row.chapterId, seed: row.seed, loadout: attempt.loadout,
        recordedMs: attempt.elapsedMs });
    }
  }
  // Slowest first: if the box is going to be disturbed, better to know early.
  return picked.sort((a, b) => b.recordedMs - a.recordedMs);
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (!args.from) throw new Error('--from <shard dir> is required');
  const { rows, files } = loadRows(args.from);
  const targets = slowWins(rows, args);

  const results = [];
  for (let i = 0; i < targets.length; i++) {
    const target = targets[i];
    const skills = LOADOUTS[target.loadout];
    if (!skills) throw new Error('unknown loadout ' + target.loadout);
    const replay = runOne(target.chapterId, target.seed, skills, args.life);
    results.push({ ...target, replayed: replay.status, replayMs: replay.elapsedMs,
      replayTurn: replay.turn, replayActions: replay.actions });
    process.stderr.write(`\r${target.chapterId}#${target.seed} ${target.loadout} ` +
      `${replay.status} ${i + 1}/${targets.length}   `);
  }
  if (targets.length) process.stderr.write('\n');

  const flaky = results.filter(result => result.replayed !== 'WIN');
  const payload = JSON.stringify({
    source: args.from, files, life: args.life, thresholdMs: args.thresholdMs,
    loadouts: args.loadouts, checked: results.length,
    stillWin: results.length - flaky.length,
    // These are the numbers that must never be reported as cleared chapters.
    flakyWins: flaky.map(result => ({
      chapterId: result.chapterId, seed: result.seed, loadout: result.loadout,
      recordedMs: result.recordedMs, replayed: result.replayed, replayMs: result.replayMs
    })),
    rows: results
  }, null, 2) + '\n';
  if (args.out) {
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, payload);
  }
  process.stdout.write(payload);
}

module.exports = { slowWins, parseArgs };
if (require.main === module) main();

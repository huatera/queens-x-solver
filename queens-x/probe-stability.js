'use strict';

// Stability probe: the same (chapter, seed, loadout) has produced both WIN and LOSE on this
// machine for 3201 -- save won twice at 50-75 s, then lost twice at 7-9 s. That is wall-clock
// allocation drifting with host load, so a single certified run cannot decide anything.
//
// This probe runs a cell K times and reports the DISTRIBUTION. Two modes:
//   --clock-free  ms = 1e9, so every search runs to its expansion cap. The outcome then depends
//                 on caps alone, not on how busy the machine is. This is the mode to use when
//                 deciding whether a loadout can win a chapter.
//   --repeat K    plain certified budget, K times: shows how often the wall clock flips it.
const { play } = require('./cli');
const { createAdapter } = require('./adapter');

const TRIAL = { budget: 20000, ms: 6000, maxExpanded: 800, baseCap: 400 };
const CERTIFIED = { budget: 90000, ms: 45000, maxExpanded: 4000, baseCap: 400 };
const CLOCK_FREE = { budget: 90000, ms: 1e9, maxExpanded: 4000, baseCap: 400 };

const LOADS = {
  draw: [501, 101, 102, 104],
  save: [501, 203, 301, 305],
  stealA: [501, 605, 301, 305],
  stealB: [501, 605, 102, 104],
  stealDraw: [501, 605, 101, 104]
};

function run(chapterId, seed, skills, budget) {
  const config = { life: 50, skills, seed };
  const started = Date.now();
  const result = play(createAdapter({ ...config }), chapterId, { ...config, ...budget });
  return { status: result.status, life: result.final.life, turn: result.final.turn,
    actions: result.actions, expanded: result.expanded, elapsedMs: Date.now() - started };
}

function cell(chapterId, seed, skills, budget, times) {
  const runs = [];
  for (let i = 0; i < times; i++) runs.push(run(chapterId, seed, skills, budget));
  const wins = runs.filter(r => r.status === 'WIN').length;
  return { chapterId, seed, runs, wins, total: runs.length,
    identical: runs.every(r => r.status === runs[0].status && r.life === runs[0].life &&
      r.turn === runs[0].turn && r.actions === runs[0].actions),
    best: { life: Math.max(...runs.map(r => r.life)), turn: Math.min(...runs.map(r => r.turn)) } };
}

function main(argv = process.argv.slice(2)) {
  // Chapter ids are the bare numbers BEFORE the first flag; numbers after `--seeds`/`--times`
  // belong to those options (a first version collected them too and tried chapter 1).
  const firstFlag = argv.findIndex(arg => arg.startsWith('--'));
  const positional = firstFlag === -1 ? argv : argv.slice(0, firstFlag);
  const chapters = positional.filter(a => /^\d+$/.test(a)).map(Number);
  const seedsFlag = argv.indexOf('--seeds');
  const seeds = seedsFlag >= 0
    ? String(argv[seedsFlag + 1]).split(',').map(Number) : [1];
  const loadsFlag = argv.indexOf('--loads');
  const names = loadsFlag >= 0
    ? String(argv[loadsFlag + 1]).split(',') : ['save', 'stealA'];
  const timesFlag = argv.indexOf('--times');
  const times = timesFlag >= 0 ? Number(argv[timesFlag + 1]) : 3;
  const budget = argv.includes('--clock-free') ? CLOCK_FREE
    : (argv.includes('--trial') ? TRIAL : CERTIFIED);
  const rows = [];
  for (const chapterId of (chapters.length ? chapters : [3201])) {
    for (const seed of seeds) {
      for (const name of names) {
        const result = cell(chapterId, seed, LOADS[name], budget, times);
        result.loadout = name;
        result.budget = budget === CLOCK_FREE ? 'clock-free'
          : (budget === TRIAL ? 'trial' : 'certified');
        rows.push(result);
        process.stderr.write(`${chapterId}#${seed} ${name}: ${result.wins}/${result.total} WIN, ` +
          `identical=${result.identical}, best life=${result.best.life} turn=${result.best.turn}\n`);
      }
    }
  }
  process.stdout.write(JSON.stringify({ rows }, null, 2) + '\n');
  return rows;
}

module.exports = { run, cell, LOADS, CLOCK_FREE, CERTIFIED, TRIAL };
if (require.main === module) main();

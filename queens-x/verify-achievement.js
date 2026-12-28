'use strict';

// Final answer to the achievement question: can every chapter be cleared on every seed while
// WEARING THE X-RAY SPECS, using only items the save owns?
//
// WHY THIS IS A SEPARATE TOOL FROM audit-per-chapter.js
// That tool answers the question per chapter x per seed x N sets, which is the right shape but
// too expensive to run as the final check (10 sets x 23 games x ~45 s). By now the answer is
// known to be concentrated: `draw` wins 18 of the 23 seeds, and three other sets cover the
// rest. So this tool evaluates ONE named set per (chapter, seed) -- the set the sweep found --
// and asserts it really wins. It is a verification of the claim, not a search for it.
//
// The distinction matters because the claim being made is strong ("every chapter is clearable
// with the save's own equipment, specs on") and a hand-copied table cannot support it: a single
// mistyped id or seed would silently claim a clear that does not happen.
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { SETS } = require('./audit-per-chapter');

// Fresh seeds 7-12 on the ten hard chapters. The five-set shortlist left three games uncovered;
// each turned out to be clearable by a set OUTSIDE that shortlist. Keeping them here means the
// "fresh seeds are covered too" claim is re-run, not just asserted.
//
// The history matters, because it is the same mistake four times: I declared "no owned set
// wins this" after testing a list, and a set one step outside the list won. 5206#7 fell to
// `mirror`; 5205#10 fell to `monostack`; 5205#11 fell to `monosnow`. The wording rule is therefore
// strict: a missing winner is only ever evidence about the sets that were tried.
const FRESH_PLAN = {
  5205: { 10: 'monostack', 11: 'monosnow' },
  5206: { 7: 'mirror' }
};

const OPTS = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600,
  maxExpanded: 4000, baseCap: 400 };

// Which set clears which (chapter, seed). Every entry was produced by a measured sweep, not by
// reasoning about the objectives: draw for the throughput chapters, tri for the 5205 seeds where
// draw fails, magic for 5206#3, draw2 for the seeds draw misses.
//
// SCOPE: real chapters only. Tutorial lessons IGNORE the equipped four (the engine clears
// player.skillIds for them), so no loadout claim may be made about them -- see docs/TUTORIAL_FACTS.md.
//
// HOW THIS LIST WAS VERIFIED: a SHARDED sweep reported 30 failures for the save loadout on the
// 73 real chapters, but 7 of those won when re-run serially (the search is wall-clock bound and
// three workers on this box turn slow wins into losses). Only the 23 that survive a serial
// re-run are here -- see confirm-failures.js.
const PLAN = {
  1306: { 1: 'draw', 4: 'draw', 5: 'draw2' },
  1401: { 2: 'draw', 6: 'draw' },
  1402: { 2: 'draw', 6: 'draw' },
  1403: { 2: 'draw', 6: 'draw' },
  1404: { 2: 'draw2', 5: 'draw', 6: 'draw' },
  1405: { 2: 'draw' },
  1406: { 1: 'draw', 4: 'draw' },
  3201: { 3: 'draw' },
  5205: { 2: 'draw', 3: 'tri', 4: 'draw', 6: 'tri' },
  5206: { 2: 'draw', 3: 'magic', 5: 'draw' }
};

// The sets these seeds actually failed under, so the tool proves it moved the needle rather
// than re-testing games that already won.
const SAVE = [501, 203, 301, 305];

// Counts the docs should quote. Derived from PLAN so they cannot drift from the table above.
function planSummary(plan = PLAN) {
  const chapters = Object.keys(plan).map(Number);
  let games = 0;
  const used = new Set();
  for (const bySeed of Object.values(plan)) {
    games += Object.keys(bySeed).length;
    for (const name of Object.values(bySeed)) used.add(name);
  }
  return { chapters: chapters.length, games, sets: [...used].sort() };
}

function verify(plan = PLAN, options = {}) {
  const rows = [];
  for (const [chapterId, bySeed] of Object.entries(plan)) {
    for (const [seedText, name] of Object.entries(bySeed)) {
      const seed = Number(seedText);
      const skills = SETS[name];
      if (!skills) throw new Error(`unknown set "${name}" for ${chapterId}#${seed}`);
      if (!skills.includes(501)) {
        throw new Error(`${chapterId}#${seed} uses "${name}" which does not wear the specs`);
      }
      if (skills.length !== 4) {
        throw new Error(`${chapterId}#${seed} uses "${name}" with ${skills.length} slots`);
      }
      const adapter = createAdapter({ life: 50, skills, seed });
      const started = Date.now();
      const result = play(adapter, Number(chapterId), { life: 50, skills, seed, ...OPTS });
      const row = {
        chapterId: Number(chapterId), seed, set: name, skills,
        status: result.status, turn: result.final.turn, life: result.final.life,
        elapsedMs: Date.now() - started
      };
      // Also record how the save loadout does on the same game. Without this the table says
      // "won", but not "won BECAUSE of the equipment change", which is the actual claim.
      if (options.withBaseline !== false) {
        const baseline = play(createAdapter({ life: 50, skills: SAVE, seed }), Number(chapterId),
          { life: 50, skills: SAVE, seed, ...OPTS });
        row.saveStatus = baseline.status;
      }
      rows.push(row);
      process.stderr.write(`\r${rows.length} ${chapterId}#${seed} ${name}=${result.status}   `);
    }
  }
  process.stderr.write('\n');
  const wins = rows.filter(row => row.status === 'WIN').length;
  const flipped = rows.filter(row => row.status === 'WIN' && row.saveStatus && row.saveStatus !== 'WIN').length;
  const timedOut = rows.filter(row => row.status === 'TIMEOUT').length;
  return {
    games: rows.length, wins,
    // A TIMEOUT is not a win: it means the search did not decide in the budget. Reported
    // separately so a slow machine can never be mistaken for a solved chapter.
    timeouts: timedOut,
    losses: rows.filter(row => row.status === 'LOSE').length,
    // Games the save loadout loses that the chosen set wins: the evidence the equipment
    // choice is what clears the chapter.
    flippedByLoadout: flipped,
    allClear: wins === rows.length,
    rows
  };
}

function main(argv = process.argv.slice(2)) {
  const plan = argv.includes('--fresh') ? FRESH_PLAN : PLAN;
  const summary = verify(plan, { withBaseline: !argv.includes('--fast') });
  summary.plan = argv.includes('--fresh') ? 'fresh-seeds' : 'seeds-1-6';
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  process.stderr.write(`${summary.wins}/${summary.games} won while wearing the specs using ` +
    `owned-only 4-slot sets (${summary.plan}); ` +
    `${summary.flippedByLoadout} flipped from a save-loadout loss\n`);
  if (!summary.allClear) process.exitCode = 1;
}

module.exports = { PLAN, FRESH_PLAN, verify, SAVE, OPTS, planSummary };
if (require.main === module) main();

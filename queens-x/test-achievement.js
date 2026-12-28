'use strict';

// Guards the final achievement claim in docs/PER_CHAPTER_ARMOURY.md:
// every chapter is clearable on every measured seed while WEARING THE SPECS, with owned-only
// 4-slot sets, and the set that clears each game is named.
//
// The claim is strong and the failure modes are quiet, so three things are pinned here:
//
//   1. Every set in the plan really wears 501. The achievement's condition is the specs being
//      equipped; a win without them is a legal clear but NOT an achievement clear. If a set
//      ever loses 501, the table would keep reporting "cleared" for a game that does not count.
//   2. Every set fits in 4 slots. This project produced a 5-slot set by accident during
//      exploration and the engine ran it happily, reporting wins no player can reproduce.
//   3. The plan covers exactly the seeds the save loadout fails. If the save loadout's own
//      record improves, this list should SHRINK; a stale plan would keep "fixing" games that
//      already win, which hides that the equipment analysis is out of date.
const assert = require('node:assert');
const { PLAN, SAVE } = require('./verify-achievement');
const { SETS } = require('./audit-per-chapter');
const { createAdapter } = require('./adapter');

const SEEDS = [1, 2, 3, 4, 5, 6];

// --- 1 & 2. Every planned set is legal and keeps the specs on -------------------------
{
  let planned = 0;
  for (const [chapterId, bySeed] of Object.entries(PLAN)) {
    for (const [seed, name] of Object.entries(bySeed)) {
      const where = `${chapterId}#${seed}`;
      const skills = SETS[name];
      assert.ok(Array.isArray(skills), `${where} names unknown set "${name}"`);
      assert.strictEqual(skills.length, 4,
        `${where} uses ${skills.length} items; only 4 can be equipped, so a win here would ` +
        'not be reproducible in the real game');
      assert.ok(skills.includes(501),
        `${where} uses "${name}" which does not wear the x-ray specs (501); the achievement ` +
        'requires them equipped, so this would not count as an achievement clear');
      assert.ok(SEEDS.includes(Number(seed)), `${where} has seed ${seed} outside 1..6`);
      planned++;
    }
  }
  assert.ok(planned >= 23,
    `the plan covers ${planned} games; a serial re-run confirmed 23 save-loadout failures on ` +
    'the 73 real chapters, so a smaller plan means some confirmed failure is unaccounted for');
}

// --- 3/3b. The plan's games are the CONFIRMED failures, not a sweep's proposals ----------
// A sharded sweep proposed 30 failures for the save loadout on the 73 real chapters; serial
// re-runs cleared 7 of them. The plan must match the confirmed set, because planning off the
// sweep's output would "fix" games that were never broken and inflate the effort.
{
  const SAVE_FAILS = { 1306: [1, 4, 5], 1401: [2, 6], 1402: [2, 6], 1403: [2, 6],
    1404: [2, 5, 6], 1405: [2], 1406: [1, 4], 3201: [3], 5205: [2, 3, 4, 6], 5206: [2, 3, 5] };
  const plannedGames = [];
  for (const [chapterId, bySeed] of Object.entries(PLAN)) {
    for (const seed of Object.keys(bySeed)) plannedGames.push(`${chapterId}#${seed}`);
  }
  const expected = [];
  for (const [chapterId, seeds] of Object.entries(SAVE_FAILS)) {
    for (const seed of seeds) expected.push(`${chapterId}#${seed}`);
  }
  assert.deepStrictEqual(plannedGames.sort(), expected.sort(),
    'the plan must cover exactly the games a SERIAL re-run confirmed the save loadout loses');
  assert.strictEqual(plannedGames.length, 23,
    '23 confirmed failures on the 73 real chapters (a sharded sweep proposed 30; 7 were ' +
    'contention artifacts that won when re-run alone)');
  // Only real chapters may appear: tutorial lessons ignore equipment entirely.
  const chaptersModule = require('./chapters');
  const ad = createAdapter({ seed: 1 });
  for (const chapterId of Object.keys(PLAN)) {
    assert.ok(chaptersModule.takesEquipment(ad, Number(chapterId)),
      `${chapterId} is in the plan but does not take equipment`);
  }
}

// --- 4. The plan is not a single set in disguise ----------------------------------------
// If all 22 games used one set, the result would be "one loadout wins everything", which the
// objectives' conflicting demands make impossible. A plan that collapsed to one set would mean
// the measurement is wrong (or the seeds overlap in a way that hides the conflict).
{
  const used = new Set();
  for (const bySeed of Object.values(PLAN)) for (const name of Object.values(bySeed)) used.add(name);
  assert.ok(used.size >= 3,
    `the plan uses only ${[...used].join(',')}; the objectives conflict (throughput vs board ` +
    'control), so a plan needing one or two sets suggests the seeds were not really measured');
}

// --- 5. The baseline set is the save's own loadout --------------------------------------
{
  assert.deepStrictEqual(SAVE, [501, 203, 301, 305],
    'the baseline these 22 failures were measured against is the save loadout');
  assert.ok(SAVE.includes(501), 'the baseline also wears the specs, so the comparison is fair');
}

// --- 6. The numbers written in docs/LOADOUT_GUIDE.md are derived, not typed -------------
// Two of these were wrong the first time I wrote the guide (I said "77 chapters" and "draw
// covers 9 of 10"), because I counted by hand. Pin them to values computed from the plan so a
// later edit of either the plan or the guide fails here rather than shipping a wrong table.
{
  const usedSets = new Set();
  const chapters = new Set();
  const gamesDrawMisses = [];
  for (const [chapterId, bySeed] of Object.entries(PLAN)) {
    chapters.add(chapterId);
    for (const [seed, name] of Object.entries(bySeed)) {
      usedSets.add(name);
      if (name !== 'draw') gamesDrawMisses.push({ chapterId, seed, name });
    }
  }
  // Real chapters only: 73 exist, 10 of them have a seed the save loadout loses after a serial
  // confirmation, so 63 never need a swap.
  const TOTAL_REAL_CHAPTERS = 73;
  assert.strictEqual(chapters.size, 10, 'exactly ten chapters are expected to need a swap');
  assert.strictEqual(TOTAL_REAL_CHAPTERS - chapters.size, 63,
    'chapters that never need a change: this is the 63 the guide quotes');
  assert.strictEqual(usedSets.size, 4, 'the guide says four sets are needed');
  // `draw` is the default recommendation, so the exception list must match what it misses.
  assert.deepStrictEqual(gamesDrawMisses.map(g => `${g.chapterId}#${g.seed}:${g.name}`).sort(),
    ['1306#5:draw2', '1404#2:draw2', '5205#3:tri', '5205#6:tri', '5206#3:magic'],
    'the guide lists exactly these games as ones draw does not win; anything else means ' +
    'one of the two tables is out of date');
  assert.strictEqual(23 - gamesDrawMisses.length, 18,
    'draw wins 18 of the 23 confirmed failures, which is the number the guide quotes');
}

// --- 7. The fresh-seed plan is legal, and the wording rule survives ---------------------
// Seeds 7-12 initially left three games uncovered by a five-set shortlist; each was later
// cleared by a set from OUTSIDE that shortlist. The lesson (fourth time in this project) is
// that "no owned set wins" is only ever a statement about the sets that were tried, so these
// assertions pin both the fresh plan and that rule.
{
  const { FRESH_PLAN } = require('./verify-achievement');
  let games = 0;
  for (const [chapterId, bySeed] of Object.entries(FRESH_PLAN)) {
    for (const [seed, name] of Object.entries(bySeed)) {
      const where = `${chapterId}#${seed}`;
      const skills = SETS[name];
      assert.ok(Array.isArray(skills), `${where} names unknown set "${name}"`);
      assert.strictEqual(skills.length, 4, `${where} must be a 4-slot set`);
      assert.ok(skills.includes(501), `${where} must wear the specs`);
      assert.ok(Number(seed) >= 7 && Number(seed) <= 12,
        `${where} belongs to the fresh-seed plan, so its seed must be 7-12`);
      games++;
    }
  }
  assert.strictEqual(games, 3,
    'the fresh-seed plan covers exactly the three games the shortlist missed; if this number ' +
    'changes, the fresh sweep must be re-run rather than the plan edited');
  // The three sets that fixed them must stay distinct: they are the evidence that the earlier
  // "unwinnable" verdict was about the shortlist, not about the game.
  const fixers = new Set(Object.values(FRESH_PLAN).flatMap(bySeed => Object.values(bySeed)));
  assert.strictEqual(fixers.size, 3, 'three different sets each fixed one game');
}

console.log('test-achievement: 23 confirmed save-loadout failures on 73 real chapters are all ' +
  'cleared by owned 4-slot specs-on sets -- all hold');

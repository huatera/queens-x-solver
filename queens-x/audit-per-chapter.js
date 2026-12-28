'use strict';

// Per-chapter armoury: can EVERY chapter be cleared by SOME legal loadout?
//
// WHY THIS REPLACES THE OLD QUESTION
// Three rounds of work kept assuming a single "best" loadout exists -- first the save's set,
// then [501,510,203,514], then a draw engine. Every one of those turns out to be a swap, not
// an upgrade: measured on seeds 1-3, the draw engine fixes 8 games and breaks 6. That is not
// a better loadout, it is a different one, and no single set can be best at every objective
// type because the chapters demand incompatible things:
//
//   currentCombo 1000 / currentBoardSum 5000 / totalCardCount 5000  -> throughput
//   comboExact 4 / comboEveryTime 8                                  -> board CONTROL
//   sephyRuleViolation                                               -> deliberate self-harm
//   currentLife 500                                                  -> survival
//
// Throughput and control pull in opposite directions (draw hard vs. keep the board short), so
// design-wise there is no set that maxes both. The honest question is therefore the one the
// achievement actually asks: for each chapter, does SOME legal loadout win it?
//
// This tool answers that per chapter, using only the items the save already owns, and reports
// which loadout won so the answer is actionable rather than just "yes".
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const chapters = require('./chapters');

const OPTS = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600,
  maxExpanded: 4000, baseCap: 400 };

// Candidate loadouts, all 4 slots, all built from OWNED items. Each is aimed at a different
// objective family instead of pretending one set does everything.
const SETS = {
  save: [501, 203, 301, 305],      // baseline: damage/sustain
  draw: [501, 101, 102, 104],      // throughput: draw 2 / draw-to-5 / recycle
  draw2: [501, 101, 110, 104],     // throughput alt: snowball instead of library
  square: [501, 105, 604, 606],    // board control: squares, unlimited fills
  mono: [501, 302, 602, 104],      // board control alt: monotone
  back: [501, 104, 103, 102],      // recycle + stack
  tri: [501, 108, 102, 104],       // tricoro
  mirror: [501, 109, 302, 102],    // mirror + monotone
  big: [501, 610, 611, 612],       // the unlimited-use character skills
  steal: [501, 605, 308, 306],     // enemy-hand manipulation
  // 3201 光速を超えて: certified win on all six seeds (see docs/LOADOUT_GUIDE.md), 8-9 turns
  // and <=24 s each, where `save` loses seed 3 and needs 50-75 s on the others. 605 steal plus
  // the kill/drain pair is the combination that works here; steal+draw is not (it loses 1/2/4/6
  // in the fixed-cap protocol).
  stealA: [501, 605, 301, 305],
  // Poker chapters (1501-1506) + 3106: measured at the CERTIFIED budget on seeds 1-6 — both sets
  // win every game (0 W->L), and 605 奪取 averages fewer turns (5.81 -> 3.83) and less wall clock
  // (7.5 s -> 3.5 s) on the poker chapters. Deliberately NOT recommended for 3201: there, seed 1
  // is a WIN for `save` and a LOSS for `stealDraw`.
  // [501, 605, 101, 104] is the set that was actually measured at the certified budget.
  // (The sweep briefly used 102 in this slot; the certified 36/36 + 6/6 evidence is for 101,
  // so the recommended ids must match what was verified -- 102 stays trial-only.)
  stealDraw: [501, 605, 101, 104],
  // Found by sweeping 5206#3, the last chapter no owned-only set could clear. Both keep the
  // specs on, both are 4 slots, and both are owned. They are a SWAP, not an upgrade: A wins
  // 5/6 on 5206 and E wins 5/6, but on different seeds, so neither alone is a fix.
  drain: [501, 305, 102, 609],     // 5206 seed 5 is only won by this one
  magic: [501, 102, 104, 609],     // 5206 seed 3 is only won by this one
  // Found while chasing the two games that looked unwinnable on fresh seeds (5205#10/#11).
  // Both are mono-based: 302 makes the board monotone and 602 draws while monotoning, which is
  // what lets the combo keep climbing past 40 cards.
  monostack: [501, 302, 602, 103], // 5205 seed 10
  monosnow: [501, 302, 602, 110]   // 5205 seed 11
};

function runOne(chapterId, seed, skills, ms = OPTS.ms) {
  const adapter = createAdapter({ life: 50, skills, seed });
  const started = Date.now();
  try {
    const result = play(adapter, chapterId, { life: 50, skills, seed, ...OPTS, ms });
    return { name: null, status: result.status, life: result.final.life,
      actions: result.actions, elapsedMs: Date.now() - started };
  } catch (error) {
    return { status: 'ERROR', error: String(error.message || error).slice(0, 120),
      elapsedMs: Date.now() - started };
  }
}

function parsePairs(spec) {
  // "1306#4,1306#5,5205#2" -> [{chapterId,seed}]  (the exact games that must flip)
  // Strict on purpose: a malformed token would otherwise become seed NaN, run every set on a
  // game that does not exist, find no winners, and report the chapter as blocked -- a false
  // negative that looks exactly like a real result.
  return String(spec).split(',').filter(Boolean).map(token => {
    const [chapterId, seed, extra] = token.split('#');
    if (extra !== undefined || !/^\d+$/.test(String(chapterId)) || !/^\d+$/.test(String(seed))) {
      throw new Error(`bad pair "${token}", expected <chapterId>#<seed> with integer parts`);
    }
    return { chapterId: Number(chapterId), seed: Number(seed) };
  });
}

function parseFlags(argv) {
  const flags = { seeds: [1, 2, 3, 4, 5, 6], pairs: null, shard: null, out: null, sets: null,
    earlyExit: true, ms: OPTS.ms, includeLessons: false };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (key === '--seeds') flags.seeds = argv[++i].split(',').filter(Boolean).map(Number);
    else if (key === '--pairs') flags.pairs = parsePairs(argv[++i]);
    else if (key === '--shard') flags.shard = argv[++i];
    else if (key === '--out') flags.out = argv[++i];
    else if (key === '--sets') flags.sets = argv[++i].split(',').filter(Boolean);
    else if (key === '--ms') flags.ms = Number(argv[++i]);
    else if (key === '--all-sets') flags.earlyExit = false;
    else if (key === '--early-exit') flags.earlyExit = true;
    // Tutorial lessons IGNORE the equipped four (the engine clears player.skillIds), so
    // measuring them across loadouts answers a question that does not exist. Opt in only when
    // deliberately studying the lessons.
    else if (key === '--include-lessons') flags.includeLessons = true;
    else if (/^\d+$/.test(key)) positional.push(Number(key));
  }
  flags.only = positional;
  return flags;
}

function main(argv = process.argv.slice(2)) {
  const flags = parseFlags(argv);
  const seeds = flags.seeds;
  const only = flags.only;
  const catalogue = createAdapter({ seed: 1 });
  // Default to the 73 real chapters. Measuring a tutorial lesson across loadouts is measuring
  // a game that discards the loadout: the engine sets player.skillIds = [] for lessons.
  const chapterIds = only.length ? only
    : chapters.partition(catalogue.engine.md.getAll('chapters')).real.map(c => c.id);
  const names = flags.sets || Object.keys(SETS);
  for (const name of names) {
    if (!SETS[name]) throw new Error(`unknown set "${name}"; known: ${Object.keys(SETS).join(',')}`);
  }
  // A set with five items cannot be equipped (equipSlotLimit is 4), so every game it "wins" is
  // a win the real game cannot reproduce. This is not hypothetical: an exploratory sweep built
  // sets as [501, ...core, extra] with a three-item core, silently producing 5-slot sets, and
  // the results read as wins that no legal loadout achieves. Refuse to run rather than measure
  // something the player cannot equip.
  for (const name of names) {
    if (SETS[name].length > 4) {
      throw new Error(`set "${name}" has ${SETS[name].length} items but only 4 can be equipped: ` +
        `${JSON.stringify(SETS[name])}`);
    }
  }

  // Work units are (chapter, seed) pairs. With --pairs they come from the explicit list
  // (the seeds that a given loadout loses), which is what makes this tool cheap enough to
  // run on the real question instead of every chapter x every seed x every set.
  const units = flags.pairs || chapterIds.flatMap(chapterId => seeds.map(seed => ({ chapterId, seed })));

  // --shard i/n / --out are the run-pool contract: each child handles a stride of the units
  // and writes its own JSON so a crash costs one shard, not the sweep.
  let shard = null;
  if (flags.shard) {
    const [index, count] = flags.shard.split('/').map(Number);
    if (!Number.isFinite(index) || !Number.isFinite(count) || count < 1 || index >= count) {
      throw new Error(`bad --shard "${flags.shard}", expected i/n with 0 <= i < n`);
    }
    shard = { index, count };
  }
  const mine = shard ? units.filter((_, position) => position % shard.count === shard.index) : units;

  const results = [];
  // Progress must be observable. The first version of this loop only wrote --out once the
  // whole shard finished, so a 10-set shard looked dead for 20 minutes and there was no way
  // to tell "slow" from "hung". Rewriting the JSON after every unit costs nothing next to a
  // 45-second search and makes the run resumable by inspection.
  const flush = () => {
    const payload = JSON.stringify({
      shard: shard ? flags.shard : null, sets: names, done: results.length, total: mine.length,
      // Ship the ids with the names: the merger has to be able to ask "does this winning set
      // actually wear the specs", and stored evidence must not depend on today's SETS table.
      setContents: Object.fromEntries(names.map(name => [name, SETS[name]])),
      results: results.map(r => ({
        chapterId: r.chapterId, seed: r.seed, winners: r.winners,
        clearable: r.winners.length > 0, elapsedMs: r.elapsedMs
      }))
    }, null, 2) + '\n';
    if (flags.out) require('node:fs').writeFileSync(flags.out, payload);
    // No --out: progress already goes to stderr, and writing a payload to stdout after every
    // unit would concatenate dozens of JSON documents into one unparseable stream, destroying
    // the summary printed at the end. (This is exactly what happened once: a `--pairs` run
    // redirected to a file produced JSON that failed to parse at the summary boundary.)
  };

  for (const unit of mine) {
    const winners = [];
    let elapsedMs = 0;
    for (const name of names) {
      const outcome = runOne(unit.chapterId, unit.seed, SETS[name], flags.ms);
      elapsedMs += outcome.elapsedMs || 0;
      if (outcome.status === 'WIN') {
        winners.push(name);
        // The question is "does SOME set win this game", so the first win is already the
        // answer; the remaining sets only tell us WHICH OTHERS also win, which is a different
        // (and much more expensive) question. Keep the ordering above fixed, so the set that
        // gets credited first is deterministic.
        if (flags.earlyExit) break;
      }
    }
    results.push({ ...unit, winners, elapsedMs });
    flush();
    process.stderr.write(`\r${results.length}/${mine.length} ${unit.chapterId}#${unit.seed} ` +
      `winners=${winners.join('/') || 'none yet'}   `);
  }
  process.stderr.write('\n');

  if (shard || flags.out) return;

  // Merge back to the per-chapter view.
  const rows = [];
  for (const chapterId of [...new Set(results.map(r => r.chapterId))]) {
    const perSeed = results.filter(r => r.chapterId === chapterId)
      .map(r => ({ seed: r.seed, winners: r.winners }));
    const clearableEverySeed = perSeed.every(entry => entry.winners.length > 0);
    rows.push({ chapterId, clearableEverySeed,
      seedsWithoutAnyWinner: perSeed.filter(e => !e.winners.length).map(e => e.seed),
      bestLoadout: perSeed.map(e => e.winners[0] || null),
      perSeed });
  }

  const universal = names.filter(name =>
    rows.every(row => row.perSeed.every(entry => entry.winners.includes(name))));
  process.stdout.write(JSON.stringify({
    chapters: rows.length, seeds,
    // The headline: every chapter clearable on every seed by SOME owned-only loadout.
    clearableEverySeed: rows.filter(row => row.clearableEverySeed).length,
    blocked: rows.filter(row => !row.clearableEverySeed)
      .map(row => ({ chapterId: row.chapterId, seeds: row.seedsWithoutAnyWinner })),
    // Deliberately reported and expected to be EMPTY: no single set can be best at every
    // objective family (throughput vs. board control pull opposite ways), so a non-empty
    // list here would mean the search found an unexpectedly dominant set.
    loadoutsThatWinEverything: universal,
    rows
  }, null, 2) + '\n');
}

module.exports = { SETS, runOne, parsePairs, parseFlags };
if (require.main === module) main();

'use strict';

// Merge audit-per-chapter.js shards into one per-chapter answer.
//
// The shards are (chapter, seed) -> { winners[] }. Merging is a plain union, but the value of
// doing it here rather than by eye is the two derived questions:
//
//   1. Which games did NO owned-only set win? Those are the genuine blockers -- the only
//      cases where the honest statement is "this chapter is not clearable with the equipment
//      in this save", as opposed to "not clearable with the one set you happened to equip".
//   2. Did any single set win every game? Expected to be empty. If it is not empty, the
//      per-chapter premise is wrong and the loadout really is a global choice after all.
const fs = require('node:fs');
const path = require('node:path');

function loadShards(dir) {
  const files = fs.readdirSync(dir).filter(name => /^shard-\d+\.json$/.test(name)).sort();
  if (!files.length) throw new Error(`no shard-*.json in ${dir}`);
  const results = [];
  const sets = new Set();
  const setContents = {};
  const progress = [];
  for (const file of files) {
    const payload = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const name of payload.sets) sets.add(name);
    for (const [name, ids] of Object.entries(payload.setContents || {})) setContents[name] = ids;
    // A shard rewrites its file after every finished game, so a file found mid-run is a
    // partial result, not a corrupt one. Record how complete it was: a blocked game that
    // simply had not been reached yet must not be reported as a genuine blocker.
    progress.push({ file, done: payload.done ?? null, total: payload.total ?? null });
    for (const row of payload.results) {
      const prior = results.find(r => r.chapterId === row.chapterId && r.seed === row.seed);
      if (prior) {
        // A game can appear in two shards only if the pair list overlaps; union the winners
        // rather than letting the last shard silently win.
        for (const name of row.winners) if (!prior.winners.includes(name)) prior.winners.push(name);
      } else {
        results.push({ chapterId: row.chapterId, seed: row.seed, winners: [...row.winners] });
      }
    }
  }
  const incomplete = progress.filter(entry => entry.total != null && entry.done < entry.total);
  return { files, setNames: [...sets], setContents, results, progress, incomplete };
}

function summarize({ results, setNames }, seeds, options = {}) {
  const chapterIds = [...new Set(results.map(r => r.chapterId))].sort((a, b) => a - b);
  // The achievement requires the x-ray specs (501) to be EQUIPPED, so a game won by a set
  // without 501 does not count for it. Filtering here rather than trusting the caller means
  // a future set without the specs cannot quietly inflate the answer.
  const specs = options.requireSkillId;
  const usable = winners => specs == null ? winners
    : winners.filter(name => (options.setContents?.[name] || []).includes(specs));
  const rows = chapterIds.map(chapterId => {
    const mine = results.filter(r => r.chapterId === chapterId)
      .sort((a, b) => a.seed - b.seed);
    const perSeed = mine.map(r => ({ seed: r.seed,
      winners: usable(r.winners), clearable: usable(r.winners).length > 0 }));
    return {
      chapterId,
      clearableEverySeed: perSeed.every(entry => entry.clearable),
      seedsWithoutAnyWinner: perSeed.filter(entry => !entry.clearable).map(entry => entry.seed),
      // First winner per seed, so the output says WHICH set to equip rather than just "yes".
      equippable: perSeed.map(entry => ({ seed: entry.seed, use: entry.winners[0] || null })),
      perSeed
    };
  });
  const universal = setNames.filter(name =>
    results.every(row => usable(row.winners).includes(name)));
  // Under --early-exit the search stops at the first winning set, so a set that WOULD have
  // won is not recorded. Clearability is unaffected (an existential question), but the
  // "one set wins everything" detector is not measurable and must say so rather than report
  // an empty list, which would read as "checked, and no such set exists".
  const universalityMeasured = options.earlyExit !== true;
  return {
    games: results.length, chapters: rows.length, sets: setNames, seeds,
    clearableEverySeed: rows.filter(row => row.clearableEverySeed).length,
    blocked: rows.filter(row => !row.clearableEverySeed)
      .map(row => ({ chapterId: row.chapterId, seeds: row.seedsWithoutAnyWinner })),
    universalityMeasured,
    loadoutsThatWinEverything: universalityMeasured ? universal : null,
    ...(universalityMeasured ? {} : {
      loadoutsThatWinEverythingNote: 'not measured: the sweep stopped at the first winning ' +
        'set per game (--early-exit). Re-run with --all-sets to answer this question.'
    }),
    rows
  };
}

function main(argv = process.argv.slice(2)) {
  const dir = argv[0];
  if (!dir) throw new Error('usage: node queens-x/merge-per-chapter.js <shard-dir> [--seeds 1,2,...] [--glasses]');
  const seedFlag = argv.indexOf('--seeds');
  const seeds = seedFlag >= 0 ? argv[seedFlag + 1].split(',').map(Number) : null;
  const loaded = loadShards(dir);
  // --glasses restricts the answer to sets that actually keep 501 equipped, which is the
  // achievement's condition. The unrestricted number is a different measurement.
  const specs = argv.includes('--glasses') ? 501 : null;
  // Shards written before setContents existed (or by a run that predates it) have no ids.
  // Falling back to today's table is acceptable for the CURRENT sweep but must be labelled:
  // if the table changed since the shard was written, the filter would silently use the
  // wrong contents. Say which source was used instead of hiding it.
  const contentsSource = Object.keys(loaded.setContents).length ? 'shard' : 'current-table';
  const setContents = contentsSource === 'shard' ? loaded.setContents
    : require('./audit-per-chapter').SETS;
  const summary = summarize(loaded, seeds, {
    earlyExit: argv.includes('--early-exit'), requireSkillId: specs,
    setContents
  });
  summary.specsEquippedOnly = specs != null;
  summary.setContentsSource = specs != null ? contentsSource : null;
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');

  // A human-readable verdict on stderr, because the JSON is too long to read off a console.
  const scope = specs != null ? ' (only sets keeping 501 equipped)' : '';
  process.stderr.write(`\n${summary.clearableEverySeed}/${summary.chapters} chapters clearable on every tested seed${scope}\n`);
  for (const en of summary.blocked) {
    process.stderr.write(`  BLOCKED ${en.chapterId} on seed(s) ${en.seeds.join(',')}\n`);
  }
  if (!summary.universalityMeasured) {
    process.stderr.write('  single-set universality NOT measured (early exit at first winner)\n');
  } else if (summary.loadoutsThatWinEverything.length) {
    process.stderr.write(`  one set wins everything: ${summary.loadoutsThatWinEverything.join(',')}\n`);
  }
  // Never let a mid-run snapshot pass for a finished sweep: the whole value of this tool is
  // that "blocked" means measured-and-blocked, not "not reached yet".
  if (loaded.incomplete.length) {
    process.stderr.write(`  INCOMPLETE: ${loaded.incomplete.map(e => `${e.file} ${e.done}/${e.total}`).join(', ')}\n`);
    process.exitCode = 3;
  }
}

module.exports = { loadShards, summarize };
if (require.main === module) main();

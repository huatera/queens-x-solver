'use strict';

// Print the chapter-level detail behind audit-glasses.js, which only emits headline
// totals and a `marginal` shortlist. This exists because "can it clear every chapter?"
// needs the per-chapter list, not two aggregate counts.
//
// Answering that honestly requires BOTH numbers, and they must never be merged:
//   achievement  a chapter is cleared if it was won on ANY measured seed
//   stability    a chapter is only "solved" if it was won on EVERY measured seed
//
// It reuses collect() and scoringCutoff() so the numbers cannot drift from the audit,
// and it honours the same content-hash gate: if the scoring bytes no longer match the
// blessed freeze, it refuses rather than quoting evidence about a different scorer.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { createAdapter } = require('./adapter');
const { collect, scoringCutoff, matchesProfile, sameSkills } = require('./audit-glasses');

const REAL_SAVE = { life: 50, skills: require('./loadouts').SAVE };

function main(argv = process.argv.slice(2)) {
  const args = { life: REAL_SAVE.life, skills: REAL_SAVE.skills, includeStale: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--life') args.life = Number(argv[++i]);
    else if (argv[i] === '--skills') {
      const raw = String(argv[++i]);
      args.skills = raw === 'none' ? [] : raw.split(',').filter(Boolean).map(Number);
    } else if (argv[i] === '--include-stale') args.includeStale = true;
  }

  const expected = { life: args.life, skills: args.skills };
  const cutoff = args.includeStale ? null : scoringCutoff();
  if (cutoff && !cutoff.verified) {
    process.stdout.write(JSON.stringify({
      refused: true, reason: cutoff.reason, detail: cutoff,
      note: 're-bless only if the scoring change is kept'
    }, null, 2) + '\n');
    process.exitCode = 2;
    return;
  }

  const reportFiles = fs.existsSync(config.dataDir)
    ? fs.readdirSync(config.dataDir).filter(name => /^report-.*\.json$/.test(name)).sort()
      .map(name => path.join(config.dataDir, name))
    : [];
  const { perChapter, skipped, unmeasured } = collect(reportFiles, expected, { cutoff });

  // The full chapter list comes from the engine, so a chapter with no measured seed at
  // all is visible as `measured: 0` rather than silently absent.
  const adapter = createAdapter({ seed: 1 });
  const chapters = adapter.engine.md.getAll('chapters').map(chapter => ({
    chapterId: chapter.id, characterId: chapter.characterId
  }));

  const rows = chapters.map(({ chapterId, characterId }) => {
    const entry = perChapter.get(chapterId);
    const seeds = entry ? entry.seeds : new Map();
    const measured = [...seeds.keys()].sort((a, b) => a - b);
    const wins = measured.filter(seed => seeds.get(seed) === 'WIN');
    return {
      chapterId, characterId,
      measured: measured.length,
      wins: wins.length,
      winSeeds: wins,
      winnable: wins.length > 0,
      stable: measured.length > 0 && wins.length === measured.length
    };
  });

  const never = rows.filter(row => !row.winnable);
  const unstable = rows.filter(row => row.winnable && row.wins < row.measured)
    .sort((a, b) => a.wins / a.measured - b.wins / b.measured);

  process.stdout.write(JSON.stringify({
    profile: expected,
    reportsConsidered: reportFiles.length,
    skipped: skipped.length,
    unmeasured: unmeasured.length,
    chapters: rows.length,
    clearableAnySeed: rows.length - never.length,
    stableEverySeed: rows.filter(row => row.stable).length,
    neverWon: never.map(row => row.chapterId),
    // Sorted by fragility: a chapter that wins 1 in 10 is not "cleared", it is lucky.
    unstable: unstable.map(row => ({
      chapterId: row.chapterId, wins: row.wins, measured: row.measured, winSeeds: row.winSeeds
    }))
  }, null, 2) + '\n');
  process.stdout.write(''); // flush
}

module.exports = { main };
if (require.main === module) main();

'use strict';

// Which break-condition types are actually *served* by the scorer?
//
// "Is the string in search.js" is the wrong question, and my first attempt at it was
// wrong twice over:
//
//   1. It regex-scraped the bundle text and silently dropped 5205/5206, because their
//      counts are written `1e3` / `5e3`, which `\d+` does not match. Any analysis of
//      this catalogue must read the engine's own masterdata, not the source text.
//   2. It treated "no type-specific branch" as "unscored". score() begins with
//      `fraction = 1 - first.count / first.maxCount`, which credits progress toward
//      ANY objective type generically. A type without a branch still moves the score;
//      what it lacks is per-action guidance about WHICH action advances it.
//
// So this reports two separate things per type:
//   * `generic only`  -- no branch, progress credited only by the shared fraction term.
//   * the observed record on chapters where that type is the ACTIVE objective, from
//     the current report archive. A type that is generic-only and still wins does not
//     need a branch; a type that is generic-only and mostly loses is a candidate.
//
// Nothing here changes behaviour; it is a map of where to look next.
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { createAdapter } = require('./adapter');
const { collect, scoringCutoff } = require('./audit-glasses');

const REAL_SAVE = { life: 50, skills: require('./loadouts').SAVE };

// Types that get a dedicated branch in score(). Kept as an explicit list rather than
// by grepping, so adding a branch and forgetting to update this shows up as a diff.
const BRANCHED = new Set([
  'comboEveryTime', 'comboExact', 'currentCombo', 'currentBoardSum', 'countMinus',
  'currentMp', 'enemyMpIsBelow', 'handIsAbove', 'handCount', 'handIsUnder',
  'holdingSpecialCard', 'handSquareCount', 'sephyRuleViolation',
  'fullSynchro', 'syncedCount', 'makePokerHand', 'pokatoroScore', 'winThePokatoro'
]);

function objectivesByChapter() {
  const adapter = createAdapter({ seed: 1 });
  const out = new Map();
  for (const chapter of adapter.engine.md.getAll('chapters')) {
    // Reading through the engine is the only reliable way: the masterdata holds the
    // real numeric form (1e3), and initial() applies field effects that rewrite them.
    const node = adapter.initial(chapter.id, { life: 100, skills: [] });
    out.set(chapter.id, Array.from(node.state.enemy.breakConditions, c => String(c.type)));
  }
  return out;
}

function typeUsage(objectives) {
  const usage = new Map();
  for (const [chapterId, types] of objectives) {
    for (const type of types) {
      if (!usage.has(type)) usage.set(type, []);
      usage.get(type).push(chapterId);
    }
  }
  return usage;
}

// The active objective is breakConditions[0]; that is the only one the engine is
// advancing right now, so it is what a per-type record must key on.
function activeTypeByChapter(objectives) {
  const out = new Map();
  for (const [chapterId, types] of objectives) if (types.length) out.set(chapterId, types[0]);
  return out;
}

function observedRecord(perChapter, activeType) {
  const record = new Map();
  for (const [chapterId, entry] of perChapter) {
    const type = activeType.get(chapterId);
    if (!type) continue;
    const bucket = record.get(type) || { chapters: 0, games: 0, wins: 0 };
    bucket.chapters += 1;
    for (const status of entry.seeds.values()) {
      bucket.games += 1;
      if (status === 'WIN') bucket.wins += 1;
    }
    record.set(type, bucket);
  }
  return record;
}

function main() {
  const objectives = objectivesByChapter();
  const usage = typeUsage(objectives);
  const activeType = activeTypeByChapter(objectives);

  const reportDir = config.dataDir;
  const reportFiles = fs.existsSync(reportDir)
    ? fs.readdirSync(reportDir).filter(name => /^report-.*\.json$/.test(name))
    : [];
  const cutoff = scoringCutoff();
  const { perChapter } = cutoff.verified || !reportFiles.length
    ? collect(reportFiles, REAL_SAVE, { cutoff: cutoff.verified ? cutoff : null })
    : { perChapter: new Map() };
  const record = observedRecord(perChapter, activeType);

  const rows = [];
  for (const [type, chapters] of usage) {
    const branched = BRANCHED.has(type);
    const stat = record.get(type) || { chapters: 0, games: 0, wins: 0 };
    rows.push({
      type,
      branched,
      chaptersUsing: chapters.length,
      activeInChapters: stat.chapters,
      measuredGames: stat.games,
      wins: stat.wins,
      // Deliberately not called a "win rate": these are few games per type and the
      // per-chapter baseline is already reported elsewhere.
      winShare: stat.games ? Number((stat.wins / stat.games).toFixed(3)) : null,
      // The actionable cell: no branch AND mostly losing.
      candidate: !branched && stat.games > 0 && stat.wins * 2 < stat.games
    });
  }
  rows.sort((a, b) => (Number(b.candidate) - Number(a.candidate)) || (a.type < b.type ? -1 : 1));

  const candidates = rows.filter(row => row.candidate);
  const output = {
    scoringVerified: Boolean(cutoff.verified),
    typesUsed: rows.length,
    typesWithBranch: rows.filter(row => row.branched).length,
    typesGenericOnly: rows.filter(row => !row.branched).length,
    candidates: candidates.map(row => ({ type: row.type, activeIn: row.activeInChapters,
      wins: row.wins, of: row.measuredGames, chapters: row.activeInChapters })),
    table: rows
  };
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

module.exports = { objectivesByChapter, typeUsage, activeTypeByChapter, observedRecord, BRANCHED };
if (require.main === module) main();

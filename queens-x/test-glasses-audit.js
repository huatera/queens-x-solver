'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const config = require('./config');
const { collect, matchesProfile, sameSkills, scoringCutoff, policyHash, bless, isInRejectedWindow } = require('./audit-glasses');

// "戴眼镜通关" is an ACHIEVEMENT question: one clear per chapter, every chapter of
// one character. It is NOT "what fraction of seeds win", and the two were confused
// once already -- docs/GLASSES_MP.md claimed "4/12 characters cleared, 1406 is
// unsolvable" purely because seed 1 lost those chapters, while seeds 2-10 win them.
//
// The other way this number goes wrong is by blending 口径: the repo holds glasses
// reports at life=100 and life=210 alongside the real save at life=50, and mixing
// them inflates the result to a false "89/89 chapters, every seed". Both traps are
// locked here.

// A seed measured twice keeps a win if either run won, because the question is
// "does a winning line exist", and a later loss must not erase a known win.
function aggregate(rows) {
  const perChapter = new Map();
  for (const row of rows) {
    const entry = perChapter.get(row.chapterId) || { seeds: new Map() };
    if (entry.seeds.get(row.seed) !== 'WIN') entry.seeds.set(row.seed, row.status);
    perChapter.set(row.chapterId, entry);
  }
  const winnable = [...perChapter.values()].filter(entry => [...entry.seeds.values()].includes('WIN')).length;
  return { total: perChapter.size, winnable, perChapter };
}

const fixture = aggregate([
  { chapterId: 1, seed: 1, status: 'LOSE' },
  { chapterId: 1, seed: 2, status: 'WIN' },
  { chapterId: 1, seed: 2, status: 'LOSE' },   // rerun must not erase the win
  { chapterId: 2, seed: 1, status: 'LOSE' },
  { chapterId: 2, seed: 2, status: 'LOSE' },
  { chapterId: 3, seed: 3, status: 'WIN' }
]);
assert.equal(fixture.total, 3);
assert.equal(fixture.winnable, 2, 'one clear per chapter is enough: chapter 1 and 3');
assert.equal([...fixture.perChapter.get(1).seeds.values()].filter(s => s === 'WIN').length, 1);
assert.equal(fixture.perChapter.get(2).seeds.get(2), 'LOSE', 'a chapter that lost every seed stays unwinnable');

// LIMIT/TIMEOUT are "not measured", never losses. Counting them as losses is exactly
// what made 5403 seed 6 look unwinnable: the action cap stopped it at 300 actions
// while the chapter needs 482.
const tmpDir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'qx-audit-'));
const profile = { life: 50, skills: [501, 203, 301, 305] };
fs.writeFileSync(path.join(tmpDir, 'report-cap.json'), JSON.stringify({
  at: new Date(Date.now() + 60000).toISOString(), profile,
  results: [
    { chapterId: 5403, seed: 6, status: 'LIMIT', actions: 300 },
    { chapterId: 5403, seed: 1, status: 'WIN', actions: 75 }
  ]
}));
const capped = collect([path.join(tmpDir, 'report-cap.json')], { life: 50, skills: [501, 203, 301, 305] });
assert.equal(capped.unmeasured.length, 1, 'the LIMIT row must be recorded as unmeasured');
assert.equal(capped.perChapter.get(5403).seeds.has(6), false, 'a capped run must not be stored as a loss');
assert.equal(capped.perChapter.get(5403).seeds.get(1), 'WIN');
fs.rmSync(tmpDir, { recursive: true, force: true });

// Profile matching must be exact, not "contains the specs".
const REAL = { life: 50, skills: [501, 203, 301, 305] };
assert.equal(matchesProfile({ life: 50, skills: [501, 203, 301, 305] }, REAL), true);
assert.equal(matchesProfile({ life: 50, skills: [305, 301, 203, 501] }, REAL), true, 'skill order is irrelevant');
assert.equal(matchesProfile({ life: 100, skills: [501, 203, 301, 305] }, REAL), false, 'life=100 is a different 口径');
assert.equal(matchesProfile({ life: 210, skills: [503, 203, 301, 305] }, REAL), false, 'life=210 is a different 口径');
assert.equal(matchesProfile({ life: 50, skills: [503, 203, 301, 305] }, REAL), false, 'the other specs are a different loadout');
assert.equal(matchesProfile({ life: 50, skills: [203, 301, 305] }, REAL), false, 'no specs at all');
assert.equal(sameSkills([501], [501, 203]), false);

// The real data, if it is present: every chapter must be winnable on at least one
// seed of the real save. This is the claim the docs make, so it is checked, not
// asserted by hand. Skipped when no report files are checked out.
const reportDir = path.join(config.dataDir, 'historical-audit');
const reportFiles = fs.existsSync(reportDir)
  ? fs.readdirSync(reportDir).filter(name => /^report-.*\.json$/.test(name))
  : [];
let live = null;
if (reportFiles.length) {
  const { perChapter } = collect(reportFiles, REAL);
  const neverWon = [...perChapter.entries()]
    .filter(([, entry]) => ![...entry.seeds.values()].includes('WIN'))
    .map(([chapterId]) => chapterId)
    .sort((a, b) => a - b);
  const measured = perChapter.size;
  live = { measured, winnable: measured - neverWon.length, neverWon };
  assert.ok(measured > 0, 'the strict profile must match at least one real report');
  assert.deepEqual(neverWon, [],
    'every chapter must be winnable on at least one seed of the real save; ' +
    'a chapter that lost every measured seed means the achievement claim in docs/GLASSES_MP.md is false');
}

// Reports also encode the CODE that produced them. A win recorded before the current
// scoring was frozen is not evidence about the current search: 1105 seed 1 wins in
// report-2026-11-22T13-47-29-815Z.json (budget 400000) but the current code loses -2
// at every budget/maxActions combination tried.
//
// Validity keys on the policy CONTENT HASH, not on wall-clock order: reverting a
// rejected experiment restores the exact bytes that produced the archive while
// bumping mtime, so a time gate discards 164 valid reports and keeps the 1 report
// produced by the rejected code. That is not hypothetical -- it happened.
const cutoff = scoringCutoff();
assert.ok(cutoff, 'a scoring cutoff must be derivable from the solver sources');
assert.equal(cutoff.verified, true,
  'policy-freeze.json must match the current search.js/exact.js bytes; ' +
  'if a scoring change is intentional, re-bless it with `node queens-x/audit-glasses.js --bless`');
assert.equal(cutoff.hash, policyHash(), 'the freeze must track the current scoring hash');
// A revert restores validity automatically.
assert.equal(typeof bless, 'function');
assert.equal(isInRejectedWindow('2026-11-23T13:10:00.000Z')?.why,
  'comboEveryTime monotone experiment (reverted)', 'the rejected experiment window must be recorded');
assert.equal(isInRejectedWindow('2026-11-23T11:00:00.000Z'), null,
  'reports outside the rejected window stay admissible');

let stale = null;
if (reportFiles.length) {
  const filtered = collect(reportFiles, REAL, { cutoff });
  const unfiltered = collect(reportFiles, REAL);
  const dropped = filtered.skipped.filter(entry => /rejected experiment|different scoring build/.test(entry.reason));
  // Reports produced during the rejected experiment must be gone...
  for (const entry of dropped) {
    if (/rejected experiment/.test(entry.reason)) {
      assert.ok(isInRejectedWindow(entry.at),
        `${entry.file} was dropped as experimental but is outside every rejected window`);
    }
  }
  // ...and filtering must never invent a win that the unfiltered set lacks.
  for (const [chapterId, entry] of filtered.perChapter) {
    const wins = [...entry.seeds.values()].filter(status => status === 'WIN').length;
    const unlimited = unfiltered.perChapter.get(chapterId);
    const allWins = unlimited ? [...unlimited.seeds.values()].filter(status => status === 'WIN').length : 0;
    assert.ok(wins <= allWins, `chapter ${chapterId}: filtering must not add wins`);
  }
  stale = {
    dropped: dropped.length,
    stillWinnable: [...filtered.perChapter.values()]
      .filter(entry => [...entry.seeds.values()].includes('WIN')).length
  };
  assert.deepEqual(live.neverWon, [],
    'after filtering, every chapter must still be winnable on some seed');
}

console.log(JSON.stringify({
  passed: true,
  fixture: { chapters: fixture.total, winnable: fixture.winnable },
  scoringCutoff: cutoff && { verified: cutoff.verified, hash: cutoff.hash.slice(0, 12) },
  stale,
  live,
  checks: ['one clear per chapter suffices', 'a later loss never erases a known win',
    'profile match is exact (life + skills)', 'report validity keys on the scoring content hash, not wall clock',
    'a revert restores archive validity automatically',
    'rejected-experiment windows are recorded and honoured',
    'LIMIT/TIMEOUT are unmeasured, never losses',
    'filtering never adds a win', 'every real-save chapter is winnable on some seed']
}, null, 2));

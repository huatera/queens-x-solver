'use strict';

// Aggregate every offline report into the two 口径 that "戴眼镜通关" can mean.
//
// SCOPE -- read this before quoting any number below.
// This file audits ONE scenario: the x-ray specs achievement, i.e. a save wearing 501 or
// 503 with a fixed loadout. That is a legitimate and narrow question, but it is NOT
// "what can the solver clear". Treating the real save's loadout as the only admissible
// configuration was my error for several rounds, and it is expensive: the shop sells 59
// items and the engine allows 4 equipped at once (`equipSlotLimit`), and with 510
// 「压缩」 equipped 5205/5206 go from a ~10% win rate to a 6-action clear. Measured over
// 89 chapters x 6 seeds x 5 loadouts: 534/534 games winnable per chapter, 89/89 chapters
// stable under a single loadout. See audit-loadout.js and docs/SHOP_LOADOUTS.md.
// So: quote this file for the specs achievement, and audit-loadout.js for solver reach.
//
// The achievement asks the player to clear *all chapters of one character* while
// wearing the x-ray specs. It only needs ONE clear per chapter, so the sound
// measure is "does a winning deal exist for this chapter", not "does seed 1 win".
// Collapsing those two into one number is what produced the wrong claim
// "4/12 characters cleared, 1406 unsolvable" in docs/GLASSES_MP.md.
//
// Two gates decide which reports are admissible, and both were needed:
//   1. same life + loadout  -- the repo holds specs runs at life 50/100/210.
//   2. same scoring code    -- a win from older code is not evidence about the
//      current search (see scoringCutoff below).
//
// Usage:
//   node queens-x/audit-glasses.js                         # every admissible report
//   node queens-x/audit-glasses.js --reports a.json b.json  # explicit report list
//   node queens-x/audit-glasses.js --life 50 --skills 501,203,301,305
//   node queens-x/audit-glasses.js --include-stale          # archaeology only
//
// A chapter counts as "winnable" when at least one measured seed wins. It counts
// as "stable" only when every measured seed wins. Both are printed separately so
// a 1-of-10 result can never be quoted as "solved".
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const config = require('./config');
const { createAdapter } = require('./adapter');

// Only reports whose profile actually wears the specs AND matches the real save
// count. Two separate filters were needed here, and mixing them up produced a
// wrong "89/89 chapters winnable" figure on the first run:
//
//   1. The specs are the `glass` buff, granted by skill 501 (透视眼镜·命) or 503
//      (透视眼镜·技). A report with no skills is a different 口径.
//   2. Max life and the rest of the loadout must match the real save too. Reports
//      at life=100 or life=210 exist and win chapters that the real 50-life save
//      loses, so letting them in silently inflates every number below.
//
// Override with --life/--skills when auditing a different save, but never blend
// two 口径 into one aggregate: that is exactly the mistake this guard prevents.
//
// NOTE ON SCOPE: REAL_SAVE is the specs-achievement scenario, not a claim about the
// solver's ceiling. A loadout with 510 「压缩」 wins chapters this one loses, and that is
// a legal loadout, not an exemption. Use audit-loadout.js to answer "can it clear X".
const REAL_SAVE = { life: 50, skills: require('./loadouts').SAVE };

function parseArgs(args) {
  const out = { reports: [], life: REAL_SAVE.life, skills: REAL_SAVE.skills.slice(), includeStale: false, bless: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--reports') {
      while (args[i + 1] && !args[i + 1].startsWith('--')) out.reports.push(args[++i]);
    } else if (args[i] === '--life') {
      out.life = Number(args[++i]);
    } else if (args[i] === '--skills') {
      out.skills = String(args[++i]).split(',').filter(Boolean).map(Number);
    } else if (args[i] === '--include-stale') {
      out.includeStale = true;
    } else if (args[i] === '--bless') {
      out.bless = true;
    }
  }
  return out;
}

function sameSkills(actual, expected) {
  if (!Array.isArray(actual) || !Array.isArray(expected)) return false;
  if (actual.length !== expected.length) return false;
  const a = [...actual].sort((x, y) => x - y);
  const b = [...expected].sort((x, y) => x - y);
  return a.every((value, index) => value === b[index]);
}

function matchesProfile(profile, expected) {
  if (!profile) return false;
  if (!(profile.skills || []).some(skill => skill === 501 || skill === 503)) return false;
  if (expected.life != null && Number(profile.life) !== expected.life) return false;
  if (expected.skills && !sameSkills(profile.skills, expected.skills)) return false;
  return true;
}

// Kept for the older call sites that only ask "is this a specs run at all".
function wearsGlasses(profile) {
  return (profile?.skills || []).some(skill => skill === 501 || skill === 503);
}

// Reports also carry the *code version* that produced them, implicitly: a report
// written before the current scoring was frozen came from different code. Blending
// those is a second, subtler version of the same 口径 mistake — and it did bite:
// report-2026-11-22T13-47-29-815Z.json records a 1105 win at budget=400000 that the
// current search cannot reproduce (it loses -2 at any budget/maxActions combination).
// Quoting that as evidence would credit the solver with a line it no longer plays.
//
// What counts as "the code that decided this game" took three tries:
//
//   1. mtime of *every* solver file. Raising cli.js's maxActions default retired all
//      89 chapters at once ("clearable 4/12") although the cap cannot change a game
//      that already finished.
//   2. mtime of the policy files only. Better, but still wrong: reverting a rejected
//      experiment restores the *exact* scoring bytes while touching mtime, so the
//      archive was invalidated for a code change that had been undone. That is what
//      happened immediately after the comboEveryTime revert.
//   3. A CONTENT HASH of the policy sources, recorded in policy-freeze.json. A revert
//      restores the hash, so the archive becomes valid again automatically; a genuine
//      scoring change does not match, and the tool refuses to quote stale evidence
//      until someone re-blesses it on purpose.
//
// The action cap only truncates. A game that reached WIN or LOSE ran to its own end,
// so the cap is irrelevant to it; only LIMIT depends on the cap. Those rows are
// dropped as "not a measurement" instead of trusting or invalidating them wholesale.
//
// adapter.js / engine.js are deliberately NOT policy sources: they are validated
// against the original game by the test suite, and a behaviour-preserving change
// there must not silently erase the whole report archive.
const POLICY_SOURCES = ['search.js', 'exact.js'];
const FREEZE_FILE = path.join(__dirname, 'policy-freeze.json');
// One string, used both when pushing the skip and when reporting the count, so the two
// cannot drift into "we filter on one thing and count another".
const UNPROVABLE_REASON = 'predates the current policy bless and records no hash';

function policyHash(root = __dirname) {
  const hash = crypto.createHash('sha256');
  for (const name of POLICY_SOURCES) {
    const file = path.join(root, name);
    hash.update(`#${name}\n`);
    hash.update(fs.existsSync(file) ? fs.readFileSync(file) : '');
  }
  return hash.digest('hex');
}

function readFreeze() {
  if (!fs.existsSync(FREEZE_FILE)) return null;
  try { return JSON.parse(fs.readFileSync(FREEZE_FILE, 'utf8')); } catch { return null; }
}

function bless(iso = new Date().toISOString()) {
  const freeze = { hash: policyHash(), iso, sources: POLICY_SOURCES.slice() };
  fs.writeFileSync(FREEZE_FILE, JSON.stringify(freeze, null, 2) + '\n');
  return freeze;
}

function scoringCutoff() {
  const freeze = readFreeze();
  const current = policyHash();
  if (!freeze) {
    return { verified: false, reason: 'no policy-freeze.json', currentHash: current,
      hint: 'run: node queens-x/audit-glasses.js --bless' };
  }
  if (freeze.hash !== current) {
    return { verified: false, reason: 'scoring sources changed since the archive was blessed',
      frozenHash: freeze.hash, currentHash: current, frozenAt: freeze.iso,
      hint: 'if the change is kept, re-bless (this retires older reports); if reverted, nothing to do' };
  }
  return { verified: true, hash: current, sources: freeze.sources, frozenAt: freeze.iso };
}

// Which reports belong to this exact scoring build.
//
// Ordering by wall clock cannot answer that: reverting a rejected experiment restores
// the very bytes that produced the archive, yet bumps mtime, and a time gate then
// throws away 164 valid reports while keeping the 1 produced by the *rejected* code.
//
// So each report records the policy hash it was produced under (`scoringHash`).
// Reports without the field predate the mechanism; they are admissible only if they
// are not inside a known experimental window (see REJECTED_WINDOWS), because their
// provenance cannot be proven either way.
//
// CORRECTION (2026-11-25): the sentence above is only true for the 7 reports that actually
// carry `scoringHash`; the other 165 do not. So when the guard's introduction changed
// search.js's bytes, re-blessing was documented as "retires older reports" -- but it retired
// NOTHING, because 165 reports fell through the `!report.scoringHash` branch and stayed
// admissible. The headline numbers (12/12, 65/89) therefore did not move at all after a
// re-bless, which looked like the guard being harmless and was actually the gate not
// applying. That is fixed by `freezeIso`: a report that cannot prove its hash must at least
// not predate the moment the current policy was blessed, so a re-bless really does retire
// unprovable evidence. Reports that DO carry a hash are still judged by the hash alone.
const REJECTED_WINDOWS = [
  // comboEveryTime monotone rewrite, measured and reverted the same evening.
  // Produced report-2026-11-23T13-09-58-876Z.json (1306 0/6) and
  // report-2026-11-23T13-12-43-601Z.json, both from rejected scoring.
  { from: '2026-11-23T13:05:00.000Z', to: '2026-11-23T13:20:00.000Z',
    why: 'comboEveryTime monotone experiment (reverted)' }
];

function isInRejectedWindow(atIso) {
  if (!atIso) return false;
  const t = Date.parse(atIso);
  if (!Number.isFinite(t)) return false;
  return REJECTED_WINDOWS.find(w => t >= Date.parse(w.from) && t <= Date.parse(w.to)) || null;
}

function collect(reportFiles, expected = REAL_SAVE, options = {}) {
  const cutoff = options.cutoff || null;
  const perChapter = new Map();
  const skipped = [];
  const unmeasured = [];
  for (const file of reportFiles) {
    const full = path.isAbsolute(file) ? file : path.join(config.dataDir, file);
    if (!fs.existsSync(full)) { skipped.push({ file, reason: 'missing' }); continue; }
    const report = JSON.parse(fs.readFileSync(full, 'utf8'));
    if (!matchesProfile(report.profile, expected)) {
      const profile = report.profile || {};
      skipped.push({
        file: path.basename(full),
        reason: wearsGlasses(profile) ? 'different life/loadout 口径' : 'profile does not wear the specs',
        life: profile.life,
        skills: profile.skills
      });
      continue;
    }
    if (cutoff) {
      // Prefer the report's own recorded hash; fall back to "not in a rejected window"
      // for reports that predate the mechanism.
      if (report.scoringHash && cutoff.hash && report.scoringHash !== cutoff.hash) {
        skipped.push({ file: path.basename(full), reason: 'produced by a different scoring build',
          reportHash: report.scoringHash, currentHash: cutoff.hash });
        continue;
      }
      // Unprovable provenance is NOT the same as provably fine. A report with no
      // `scoringHash` that predates the current bless cannot show it was produced by these
      // policy bytes, so it must not be quoted as evidence for them -- otherwise re-blessing
      // (the documented way to retire old evidence) silently does nothing, which is exactly
      // what happened on 2026-11-25 when 165 of 172 reports lacked the field.
      //
      // BUT this must not become a silent "everything is unknown": measured at the time of
      // writing, enforcing it drops the archive to 0/12 characters and 0/89 stable, because
      // 29 reports (covering 83 chapters) predate the hash mechanism. That number is not a
      // finding about the game, it is a finding about the archive, so it is reported as
      // `unprovable` rather than folded into the headline as failure. The remedy is to
      // re-measure with the current build (`npm run audit-glasses` prints the command),
      // not to loosen the gate again.
      if (!report.scoringHash && cutoff.frozenAt && report.at &&
          Date.parse(report.at) < Date.parse(cutoff.frozenAt)) {
        skipped.push({ file: path.basename(full), reason: UNPROVABLE_REASON,
          at: report.at, frozenAt: cutoff.frozenAt });
        continue;
      }
      const rejected = isInRejectedWindow(report.at);
      if (rejected && (!report.scoringHash || report.scoringHash !== cutoff.hash)) {
        skipped.push({ file: path.basename(full), reason: 'produced during a rejected experiment',
          at: report.at, window: rejected });
        continue;
      }
    }
    for (const row of report.results || []) {
      if (!row || typeof row.chapterId !== 'number') continue;
      // LIMIT means the action cap stopped the game, so it is not a measurement of
      // whether the deal can be won. It must never be counted as a loss.
      if (row.status === 'LIMIT' || row.status === 'TIMEOUT') {
        const key = `${report.at}|${row.chapterId}#${row.seed}`;
        if (!unmeasured.includes(key)) unmeasured.push(key);
        continue;
      }
      const entry = perChapter.get(row.chapterId) ||
        { chapterId: row.chapterId, seeds: new Map() };
      // A seed measured twice keeps a win if either run won: the question is
      // whether a winning line exists, so a loss must not erase a known win.
      const previous = entry.seeds.get(row.seed);
      if (previous !== 'WIN') entry.seeds.set(row.seed, row.status);
      perChapter.set(row.chapterId, entry);
    }
  }
  return { perChapter, skipped, unmeasured };
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  if (args.bless) {
    const freeze = bless();
    process.stdout.write(JSON.stringify({ blessed: freeze }, null, 2) + '\n');
    return;
  }
  const all = fs.existsSync(config.dataDir)
    ? fs.readdirSync(config.dataDir).filter(name => /^report-.*\.json$/.test(name)).sort()
    : [];
  const reportFiles = args.reports.length ? args.reports : all;
  const expected = { life: args.life, skills: args.skills };
  // --include-stale is for archaeology only; the reported headline must never use it.
  const cutoff = args.includeStale ? null : scoringCutoff();
  // An unverified freeze means the scoring bytes no longer match what produced the
  // archive. Refusing loudly beats quoting stale evidence as if it were current.
  if (cutoff && !cutoff.verified && !args.includeStale) {
    process.stdout.write(JSON.stringify({
      refused: true,
      reason: cutoff.reason,
      detail: cutoff,
      note: 'the archive would be evidence about a different scorer; re-bless only if the change is kept'
    }, null, 2) + '\n');
    process.exitCode = 2;
    return;
  }
  const { perChapter, skipped, unmeasured } = collect(reportFiles, expected, { cutoff });

  const adapter = createAdapter({ seed: 1 });
  const chapters = adapter.engine.md.getAll('chapters');
  const characterOf = new Map(chapters.map(chapter => [chapter.id, chapter.characterId]));

  const rows = [];
  for (const chapter of chapters) {
    const entry = perChapter.get(chapter.id);
    const seeds = entry ? entry.seeds : new Map();
    const measured = [...seeds.keys()].sort((a, b) => a - b);
    const wins = measured.filter(seed => seeds.get(seed) === 'WIN');
    rows.push({
      chapterId: chapter.id,
      characterId: chapter.characterId,
      measured: measured.length,
      wins: wins.length,
      winSeeds: wins,
      winnable: wins.length > 0,
      stable: measured.length > 0 && wins.length === measured.length
    });
  }

  const byCharacter = new Map();
  for (const row of rows) {
    const bucket = byCharacter.get(row.characterId) ||
      { characterId: row.characterId, chapters: 0, winnable: 0, stable: 0, blocked: [] };
    bucket.chapters++;
    if (row.winnable) bucket.winnable++;
    else bucket.blocked.push(row.chapterId);
    if (row.stable) bucket.stable++;
    byCharacter.set(row.characterId, bucket);
  }

  const neverWon = rows.filter(row => !row.winnable).map(row => row.chapterId);
  const allStable = rows.filter(row => row.stable).map(row => row.chapterId);
  const unlocked = [...byCharacter.values()]
    .filter(bucket => bucket.winnable === bucket.chapters)
    .map(bucket => bucket.characterId);

  const output = {
    // Stated in the output itself, because this JSON gets quoted out of context: these
    // numbers describe ONE loadout scenario, not the solver's reach. A loadout containing
    // 510 「压缩」 wins chapters this profile loses, and that is a legal purchase.
    scope: {
      question: 'x-ray-specs achievement under a fixed loadout',
      notTheQuestion: 'can the solver clear every chapter (use audit-loadout.js)',
      profile: expected
    },
    reports: reportFiles.length,
    expectedProfile: expected,
    // Reported explicitly so a reader can tell which code produced these numbers.
    scoringCutoff: cutoff,
    skipped: skipped.length,
    skippedDetail: skipped,
    // Reports excluded ONLY because they cannot prove their provenance (no recorded
    // `scoringHash` and older than the current bless). Kept apart from every other skip
    // reason so this can never be misread as "these chapters were lost": an unprovable
    // report is missing evidence, not negative evidence. Remedy is to re-measure with the
    // current build, not to loosen the gate.
    unprovable: skipped.filter(entry => entry.reason === UNPROVABLE_REASON).length,
    unprovableDetail: skipped.filter(entry => entry.reason === UNPROVABLE_REASON),
    // LIMIT/TIMEOUT rows are not losses and not wins: the run never finished.
    unmeasured: unmeasured.length,
    unmeasuredDetail: unmeasured,
    chapters: rows.length,
    achievement: {
      // The achievement's own rule: one clear per chapter, all chapters of a character.
      charactersClearable: unlocked.length,
      charactersTotal: byCharacter.size,
      clearableCharacters: unlocked,
      chaptersNeverWon: neverWon
    },
    stability: {
      // The stricter measure, kept separate so it cannot be quoted as "solved".
      chaptersWonOnEveryMeasuredSeed: allStable.length,
      measuredOnEveryChapter: rows.every(row => row.measured > 0)
        ? Math.min(...rows.map(row => row.measured))
        : null,
      perCharacter: [...byCharacter.values()]
    },
    marginal: rows
      .filter(row => row.winnable && row.wins / row.measured < 0.5)
      .map(row => ({ chapterId: row.chapterId, wins: row.wins, measured: row.measured }))
  };
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
  if (neverWon.length) process.exitCode = 1;
  if (rows.some(row => row.measured === 0)) process.exitCode = 1;
}

module.exports = { collect, wearsGlasses, matchesProfile, sameSkills, scoringCutoff,
  policyHash, bless, readFreeze, isInRejectedWindow, main };
if (require.main === module) main();

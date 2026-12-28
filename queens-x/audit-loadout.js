'use strict';

// Per-chapter loadout choice: the same solver, several legal shop loadouts, keep the best.
//
// WHY THIS EXISTS
// The solver was always run with one fixed loadout (the "real save" [501,203,301,305]).
// The shop sells 59 items and 4 can be equipped at once (bundle: equipSlotLimit = 4), so
// treating one loadout as "the" difficulty was my assumption, not the game's rule. It
// cost real results: with 510 「压缩」 (SkillFacade.damage -> Member.damage(999999999) ->
// condition.count = Math.max(1, ...)) 5205/5206 go from 10% to a 6-action win.
//
// A single global loadout is still the wrong unit, because the items CONTRADICT each other
// per chapter -- measured, not assumed:
//   * 513 「不朽」 heals to full, which nullifies `lifeIsNotMax` (1204, count only falls
//     while life < maxLife). 1204: 3 TIMEOUTs with 513, 3 WINS without it.
//   * 503 glasses set MP to -99, so 510 (cost 15) can never be paid: the two are exclusive.
//   * 501 glasses fix life at 50 and draw one fewer card, which is a loss on short chapters.
// So the honest model is: choose the loadout PER CHAPTER and report the best one.
//
// This is not cheating and not an exemption: equipment is part of the game, every loadout
// below is purchasable, and the slot limit is enforced by the engine. What it changes is
// the difficulty CLAIM -- "79/89 with the save's loadout" is one scenario, not a ceiling.
const { createAdapter } = require('./adapter');
const chapters = require('./chapters');
const { play } = require('./cli');

const BASE = { budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, maxActions: 600 };
// Two solver configurations must not be mixed up when quoting a loadout's record:
//   historical  cap 400, the settings every old measurement used
//   current     cap 4000 + freeze guard + certification + backtracking, i.e. what the
//               project ships now. A loadout judged here can differ from the same loadout
//               judged at cap 400, and quoting the wrong one overstates or understates it.
const SOLVERS = {
  historical: BASE,
  current: { ...BASE, maxExpanded: 4000, baseCap: 400 }
};

// Every loadout is exactly 4 items (equipSlotLimit). Ordered roughly by how often it
// proved useful; all of them are legal purchases.
const LOADOUTS = {
  // The save's own loadout: the original reporting scenario.
  // The strongest known legal loadout: this is what "can it clear every chapter" means.
  best: [501, 510, 203, 514],
  // Strongest loadout built ONLY from what the save already owns, and containing no
  // 1-coin "cheat" items (510 damage 999999999, 511 mp 99, 513 addLife 666). It fixes 18 of
  // the 22 seeds the save loadout loses, because the stuck chapters need THROUGHPUT
  // (totalCardCount 5000, currentCombo 1000, currentBoardSum 5000), not damage.
  drawEngine: [501, 101, 102, 104],
  save: [501, 203, 301, 305],
  // Squeeze + sustain, no healing (so `lifeIsNotMax` objectives still advance).
  squeeze: [510, 203, 301, 305],
  // Squeeze + draw engines: the strongest measured general loadout.
  squeezeDraw: [510, 514, 515, 512],
  // Squeeze + draw + heal: best raw survival, but 513 blocks `lifeIsNotMax`.
  immortal: [510, 513, 514, 515],
  // Glasses 503 + known anti-squeeze pair, for probing the glasses constraint.
  glassesMp: [503, 203, 301, 305],
  // A candidate for ONE loadout that covers all 89 chapters, found by eliminating the two
  // items that each broke a different chapter: 513 (heals, blocking `lifeIsNotMax` on 1204)
  // and 501 (glasses, which costs a draw on 5303). [510,512,203,301] keeps squeeze plus
  // both sustain items and swept 1506 6/6, where `squeeze` and `squeezeDraw` each dropped a
  // seed. It is in LOADOUTS so the sweep can actually run it; whether it covers everything
  // is decided by the sweep, not by this comment.
  squeeze512: [510, 512, 203, 301],
  // The next iteration of the single-loadout question. `squeeze512` reached 264/267 and
  // failed exactly 1401, 1402 and 3201 -- so the slot to spend is 301 (压平, +40 flat for
  // one turn) rather than the draw item, and [510,512,203,305] won all of those at 3 seeds.
  // Again: included so the full sweep can judge it, not because this evidence suffices.
  keep305: [510, 512, 203, 305],
  // THE ANSWER: one loadout that wins every chapter on every measured seed WITH the x-ray
  // specs still equipped. Found by asking which 3-slot support cast rescues the seeds the
  // save's [501,203,301,305] loses -- the glasses themselves were never the problem, the
  // support cast was. Measured 534/534 (89 chapters x 6 seeds), 0 losses, 0 timeouts.
  // Ablation: 510 is load-bearing (drop it and 5506#1 fails); the other three are
  // interchangeable, so this is not a knife-edge fit.
  // Alias kept so earlier commands and notes still resolve; `best` is the canonical name in
  // loadouts.js.
  glassesMastery: [501, 510, 203, 514],
  // Stage-1 survivors from search-single-loadout.js: every one of these won all ten "hard
  // seeds" (the games some earlier candidate lost). Stage 1 is only a FILTER -- these are
  // here so the full 89x6 sweep decides, and nothing about them is claimed until it does.
  sweepA: [510, 203, 305, 514],
  sweepB: [510, 203, 305, 515],
  sweepC: [510, 301, 305, 512],
  sweepD: [510, 301, 305, 515],
  sweepE: [510, 301, 512, 514],
  sweepF: [510, 301, 512, 515]
};

// A loadout tried and REFUTED as a one-size-fits-all answer. It is kept out of LOADOUTS
// so the default sweep stays at five, but it is recorded because "can ONE loadout clear
// everything" is the obvious next question after the two-loadout cover below.
//
// Why it looked promising: the two-loadout cover is pinned by exactly two chapters --
// 5303 (only `save` won) and 1506 (only `immortal` won) -- and their needs look
// compatible rather than opposed. 5303 is `avoidEnemySendCard` on exact combos 6/8/10,
// which wants the smaller 4-card hand that glasses give; 1506 is `winThePokatoro`, where
// squeeze still works. So [510,501,203,301] = squeeze + glasses + sustain was tried on
// those two chapters x 6 seeds FIRST, and won 12/12. That is exactly the kind of
// encouraging small sample that must not be promoted on its own, so it was then swept
// over all 89 chapters: **496/534 wins, 18 chapters with a failing seed** -- not a cover.
// The 12/12 was real but unrepresentative, which is why the sweep, not the sample,
// decides.
// A candidate for ONE loadout covering all 89 chapters, found by eliminating the two items
// that each broke a different chapter: 513 (heals, which blocks `lifeIsNotMax` on 1204) and
// 501 (glasses, which costs a draw). It lives in LOADOUTS (see `squeeze512` there) so the
// sweep can run it; this alias exists so callers can ask for it by intent.
const CANDIDATE = { squeeze512: [510, 512, 203, 301] };

const REFUTED = { single: [510, 501, 203, 301] };

function parseArgs(args) {
  const out = { seeds: [1], chapters: null, loadouts: ['best'], shard: null,
    out: null, life: 50, from: null, loadoutsExplicit: false, solver: 'historical' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--seeds') out.seeds = String(args[++i]).split(',').filter(Boolean).map(Number);
    else if (args[i] === '--chapters') out.chapters = String(args[++i]).split(',').filter(Boolean).map(Number);
    else if (args[i] === '--loadouts') {
      out.loadouts = String(args[++i]).split(',').filter(Boolean);
      out.loadoutsExplicit = true;
    }
    else if (args[i] === '--out') out.out = String(args[++i]);
    else if (args[i] === '--life') out.life = Number(args[++i]);
    else if (args[i] === '--solver') out.solver = String(args[++i]);
    else if (args[i] === '--from') out.from = String(args[++i]);
    else if (args[i] === '--shard') {
      const [index, count] = String(args[++i]).split('/').map(Number);
      out.shard = { index, count };
    }
  }
  return out;
}
// `--from` re-analyses shards already on disk instead of re-running 2670 games. The
// per-loadout summary below is a fact about the rows, so it must be recomputable from
// the rows alone; otherwise every question about them costs another full sweep.

// Summarise rows into the claims worth reporting. Kept separate from main() so the
// numbers can be recomputed from stored shards and cannot drift from the run.
//
// Two questions live here and they are different:
//   perChapter  take the best loadout for each chapter   -> always climbs toward 100%
//   cover       a FIXED set of loadouts that clears all  -> the honest "you can just
//                                                           buy these two" claim
// The second is stricter and much more useful, so it is computed rather than asserted.
function summarize(rows, loadoutNames) {
  const chapters = [...new Set(rows.map(row => row.chapterId))].sort((a, b) => a - b);
  const status = (row, name) => (row.attempts || []).find(a => a.loadout === name)?.status;
  // A loadout "fails" a chapter if it failed ANY measured seed for it: a fixed loadout
  // has to hold for every seed, not just the lucky one.
  const failing = Object.fromEntries(loadoutNames.map(name => [name, new Set()]));
  for (const chapterId of chapters) {
    const mine = rows.filter(row => row.chapterId === chapterId);
    for (const name of loadoutNames) {
      if (mine.some(row => status(row, name) !== 'WIN')) failing[name].add(chapterId);
    }
  }
  const covered = subset => chapters.filter(chapterId =>
    subset.some(name => !failing[name].has(chapterId)));
  // Smallest fixed set that clears every chapter, ties broken by loadout order.
  let minCover = null;
  for (let mask = 1; mask < (1 << loadoutNames.length); mask++) {
    const subset = loadoutNames.filter((_, index) => mask & (1 << index));
    if (minCover && subset.length >= minCover.length) continue;
    if (covered(subset).length === chapters.length) minCover = subset;
  }
  const winnersOf = chapterId => loadoutNames.filter(name => !failing[name].has(chapterId));
  return {
    chapters: chapters.length,
    wonAnyLoadout: rows.filter(row => row.won).length,
    games: rows.length,
    perLoadout: Object.fromEntries(loadoutNames.map(name =>
      [name, rows.filter(row => status(row, name) === 'WIN').length])),
    perLoadoutFailingChapters: Object.fromEntries(loadoutNames.map(name =>
      [name, [...failing[name]].sort((a, b) => a - b)])),
    // Chapters that ONLY one loadout clears: these are the ones that pin the cover.
    soleLoadoutChapters: Object.fromEntries(loadoutNames.map(name => [name, chapters
      .filter(chapterId => winnersOf(chapterId).length === 1 && winnersOf(chapterId)[0] === name)])),
    // How many chapters each loadout single-handedly clears; the minimum through the
    // list is "what one fixed loadout gets you", which is the pessimistic number.
    chaptersByWinnerCount: chapters.reduce((acc, chapterId) => {
      const n = winnersOf(chapterId).length; acc[n] = (acc[n] || 0) + 1; return acc;
    }, {}),
    minCover,
    minCoverClears: minCover ? covered(minCover).length : 0
  };
}

// Read shard files written by `--out` / run-pool.js. Accepts a directory or a file.
function loadRows(target) {
  const fs = require('node:fs'), path = require('node:path');
  const stat = fs.statSync(target);
  const files = stat.isDirectory()
    ? fs.readdirSync(target).filter(name => name.endsWith('.json')).sort().map(name => path.join(target, name))
    : [target];
  const rows = [];
  for (const file of files) {
    const payload = JSON.parse(fs.readFileSync(file, 'utf8'));
    rows.push(...(payload.rows || []));
  }
  return { rows, files: files.length };
}

function runOne(chapterId, seed, skills, life, solver = SOLVERS.historical) {
  const adapter = createAdapter({ life, skills, seed });
  const started = Date.now();
  try {
    const result = play(adapter, chapterId, { ...solver, life, skills, seed });
    return { chapterId, seed, skills, status: result.status, life: result.final.life,
      turn: result.final.turn, actions: result.actions, elapsedMs: Date.now() - started };
  } catch (error) {
    return { chapterId, seed, skills, status: 'ERROR', error: String(error.message || error) };
  }
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);

  // Analysis-only path: no games are played, so this is cheap enough to run after every
  // sweep and cannot disagree with the sweep it reads.
  if (args.from) {
    const { rows, files } = loadRows(args.from);
    // Take the loadout names FROM THE ROWS, not from the current LOADOUTS table. Stored
    // shards outlive the table: a loadout that has since been renamed, renamed out of
    // LOADOUTS, or refuted still has real measurements in the file, and filtering by
    // today's table silently dropped them and reported `perLoadout: {}`. That happened
    // to `single` here, so the argument is only a FILTER when explicitly given.
    const present = [];
    for (const row of rows) {
      for (const attempt of row.attempts || []) {
        if (!present.includes(attempt.loadout)) present.push(attempt.loadout);
      }
    }
    const loadoutNames = args.loadoutsExplicit
      ? present.filter(name => args.loadouts.includes(name))
      : present;
    const payload = JSON.stringify({
      source: args.from, files, life: args.life, loadouts: loadoutNames,
      ...summarize(rows, loadoutNames)
    }, null, 2) + '\n';
    if (args.out) {
      const fs = require('node:fs'), path = require('node:path');
      fs.mkdirSync(path.dirname(args.out), { recursive: true });
      fs.writeFileSync(args.out, payload);
    }
    process.stdout.write(payload);
    return;
  }

  const table = createAdapter({ seed: 1 });
  // Real chapters only by default: tutorial lessons ignore the equipped four (the engine
  // clears player.skillIds for them), so including them would report loadout differences that
  // cannot exist. Pass explicit ids to study the lessons.
  const ids = args.chapters ||
    chapters.partition(table.engine.md.getAll('chapters')).real.map(chapter => chapter.id);
  const jobs = [];
  for (const chapterId of ids) for (const seed of args.seeds) jobs.push({ chapterId, seed });
  const mine = args.shard
    ? jobs.filter((_, index) => index % args.shard.count === args.shard.index)
    : jobs;

  const solver = SOLVERS[args.solver];
  if (!solver) throw new Error('unknown solver ' + args.solver + ' (use ' + Object.keys(SOLVERS).join(', ') + ')');
  const rows = [];
  for (let i = 0; i < mine.length; i++) {
    const { chapterId, seed } = mine[i];
    // Try each loadout and keep every result, so the report can show per-loadout detail
    // rather than only the winner (a loadout that wins slowly is still worth knowing).
    const attempts = args.loadouts.map(name => {
      const skills = LOADOUTS[name];
      if (!skills) throw new Error('unknown loadout ' + name);
      return { loadout: name, ...runOne(chapterId, seed, skills, args.life, solver) };
    });
    const winner = attempts.find(a => a.status === 'WIN');
    rows.push({
      chapterId, seed,
      won: !!winner, bestLoadout: winner ? winner.loadout : null,
      statuses: Object.fromEntries(attempts.map(a => [a.loadout, a.status])),
      attempts
    });
    process.stderr.write(`\r${chapterId}#${seed} ${winner ? winner.loadout : 'none'} ${i + 1}/${mine.length}   `);
  }
  if (mine.length) process.stderr.write('\n');

  const payload = JSON.stringify({ life: args.life, solver: args.solver, loadouts: args.loadouts,
    seeds: args.seeds,
    // Under --shard the rows are a slice, so the summary below is NOT the headline: a
    // shard can hold one seed of a chapter and miss the loadout that wins another.
    // Re-derive the real numbers with `--from <dir>` over all shards.
    partial: !!args.shard,
    ...summarize(rows, args.loadouts), rows }, null, 2) + '\n';
  if (args.out) {
    const fs = require('node:fs'), path = require('node:path');
    fs.mkdirSync(path.dirname(args.out), { recursive: true });
    fs.writeFileSync(args.out, payload);
  }
  process.stdout.write(payload);
}

module.exports = { LOADOUTS, CANDIDATE, REFUTED, runOne, parseArgs, summarize, loadRows };
if (require.main === module) main();

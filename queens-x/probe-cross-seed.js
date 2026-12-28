'use strict';

// Cross-seed warm start: can one seed's WINNING action string clear another seed of the same
// chapter?
//
// WHY THIS EXISTS
// Exact-state caching only pays when two runs reach the *same* state, which needs the same deck,
// RNG and enemy state. That is rare across seeds. But the ACTION STRING can still be reused as a
// CANDIDATE: replay it on the target seed through the original engine, stop at the first illegal
// move, and if it reaches `isWin()` it is a certificate for that seed too. This distinguishes two
// situations that both look like "exact-cache miss rate 100%":
//   (a) the preparation genuinely differs per seed, or
//   (b) the same preparation works, the states simply never coincide.
//
// COST: one replay is at most `maxActions` (600) engine transitions, and we only replay strings
// from seeds that actually won. Nothing here changes any verdict: a replay that stops early is a
// MISS, not a loss.
//
// REPLAY CORRECTNESS: the replay must NOT call `adapter.actions()` between applies. That call
// consumes the node's RNG (listActions runs under it), which shifts every later shuffle and makes
// the replay diverge from the string it is replaying. Only `apply` is used, and an error from
// `apply` means "this action is not legal here".
const { play } = require('./cli');
const { createAdapter } = require('./adapter');
const { SAVE } = require('./loadouts');

const TRIAL = { budget: 20000, ms: 6000 };
const CERTIFIED = { budget: 90000, ms: 45000, maxExpanded: 4000, baseCap: 400 };
const BASE = { maxTurns: 40, maxActions: 600, maxExpanded: 800, baseCap: 400 };

// Play one (chapter, seed) and return its verdict plus the action string when it won.
function runGame(chapterId, seed, options) {
  const config = { life: options.life ?? 50, skills: options.skills ?? SAVE, seed };
  const started = Date.now();
  const result = play(createAdapter({ ...config }), chapterId,
    { ...config, ...options.budget });
  return {
    seed,
    status: result.status,
    life: result.final.life,
    turn: result.final.turn,
    elapsedMs: Date.now() - started,
    actions: result.trace.map(entry => entry.action)
  };
}

// Replay an action string on a fresh adapter. Never calls `actions()` (see header).
//
// `portable` mode rewrites each `play` to the CURRENT hand position (`idx`) instead of the
// original card id. Card ids are seed-specific, so a literal string is illegal at move 0 on any
// other seed (measured: 1405#1's 34-action string → illegalAt 0 on #2). Positional replay is the
// only way a plan can even start on a sibling seed; whether it survives is exactly what this
// probe measures.
function replayString(chapterId, seed, actions, options) {
  const config = { life: options.life ?? 50, skills: options.skills ?? SAVE, seed };
  const adapter = createAdapter({ ...config });
  let node = adapter.initial(chapterId, config);
  let applied = 0;
  let illegalAt = null;
  let remapped = 0;
  for (const action of actions) {
    if (node.state.isGameEnd()) break;
    let effective = action;
    if (options.portable && action.kind === 'play') {
      const hand = node.state.player.hand.cards;
      const card = hand[action.idx ?? -1];
      if (!card) { illegalAt = applied; break; }
      effective = { kind: 'play', cardId: card.id, idx: action.idx };
      remapped += 1;
    }
    try {
      const next = adapter.apply(node, effective);
      if (!next) { illegalAt = applied; break; }
      node = next;
      applied += 1;
    } catch (error) {
      illegalAt = applied;
      break;
    }
  }
  return {
    applied,
    total: actions.length,
    illegalAt,
    remapped,
    status: node.state.isGameEnd() ? (node.state.isLose() ? 'LOSE' : 'WIN') : 'LIMIT',
    life: node.state.player.life,
    turn: node.state.turn
  };
}

function probe(chapterId, seeds, options = {}) {
  const games = seeds.map(seed => runGame(chapterId, seed, options));
  const winners = games.filter(game => game.status === 'WIN');
  const losers = games.filter(game => game.status !== 'WIN');
  const reuses = [];
  for (const loser of losers) {
    for (const winner of winners) {
      const replay = replayString(chapterId, loser.seed, winner.actions, options);
      reuses.push({
        fromSeed: winner.seed,
        onSeed: loser.seed,
        stringLength: winner.actions.length,
        ...replay
      });
    }
  }
  const wins = reuses.filter(r => r.status === 'WIN').length;
  return {
    chapterId,
    budget: options.budget,
    seeds: games.map(g => ({ seed: g.seed, status: g.status, life: g.life,
      turn: g.turn, actions: g.actions.length, elapsedMs: g.elapsedMs })),
    losers: losers.map(g => g.seed),
    winners: winners.map(g => g.seed),
    // Each row is one (winning seed -> failing seed) string replay.
    reuse: reuses,
    reuseSummary: { attempts: reuses.length, wins, illegal: reuses.filter(r => r.illegalAt != null).length,
      losses: reuses.filter(r => r.status === 'LOSE').length }
  };
}

function main(argv = process.argv.slice(2)) {
  const numbers = argv.filter(arg => /^\d+$/.test(arg)).map(Number);
  const chapterIds = numbers.length ? numbers : [1405, 3201];
  const certified = argv.includes('--certified');
  const seedsFlag = argv.indexOf('--seeds');
  const seeds = seedsFlag >= 0
    ? String(argv[seedsFlag + 1] || '1,2,3,4,5,6').split(',').filter(Boolean).map(Number)
    : [1, 2, 3, 4, 5, 6];
  const outFlag = argv.indexOf('--out');
  const options = { budget: certified ? CERTIFIED : TRIAL, portable: argv.includes('--portable') };
  const reports = chapterIds.map(id => probe(id, seeds, options));
  process.stdout.write(JSON.stringify(reports, null, 2) + '\n');
  if (outFlag >= 0) {
    const file = argv[outFlag + 1];
    require('node:fs').writeFileSync(file, JSON.stringify(reports, null, 2) + '\n');
  }
  for (const report of reports) {
    const summary = report.reuseSummary;
    process.stderr.write(`${report.chapterId}: winners ${report.winners.join(',')} | ` +
      `reuse ${summary.wins}/${summary.attempts} win, ${summary.illegal} illegal, ` +
      `${summary.losses} lose\n`);
  }
  return reports;
}

module.exports = { probe, runGame, replayString, TRIAL, CERTIFIED };
if (require.main === module) main();

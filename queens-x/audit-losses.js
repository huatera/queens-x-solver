'use strict';

// Anatomy of the remaining offline losses: for each game that loses on the real save,
// classify WHY it lost, so "keep tuning the score" and "this deal cannot win" stop
// being guesswork.
//
// The categories are deliberately mechanical, not judgement calls:
//
//   through        died with an EMPTY hand and objectives left. Card supply, not card
//                  choice, was the binding constraint that turn.
//   locked         died holding cards that could not legally follow the board. No play
//                  existed; the loss was dealt, not chosen.
//   pressure       a legal play existed AND it did not lose. The only category where
//                  the scorer had a real choice left, so the only one where tuning can help.
//   doomed         a legal play existed but every line still ended below 1 life. Holding
//                  cards here is not headroom; the position was already lost.
//
// FE14 rule-6 violations are counted separately as forced vs avoidable using the
// original-engine reachability search (fe14-rule6.js), because in those chapters
// ending a turn illegally is a defect only when combo 4/8 was still reachable.
//
// Usage:
//   node queens-x/audit-losses.js                  # real save, seeds 1-3
//   node queens-x/audit-losses.js --seeds 1,2      # narrower
//   node queens-x/audit-losses.js --life 100      # the other baseline scenario
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { classify } = require('./fe14-rule6');

function parseArgs(args) {
  const out = { seeds: [1, 2, 3], life: 50, skills: [501, 203, 301, 305] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--seeds') out.seeds = String(args[++i]).split(',').filter(Boolean).map(Number);
    else if (args[i] === '--life') out.life = Number(args[++i]);
    else if (args[i] === '--skills') out.skills = String(args[++i]).split(',').filter(Boolean).map(Number);
  }
  return out;
}

const OPTIONS = { budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, maxActions: 600 };

// Is there ANY legal play from this node? Ask the engine, not the hand size.
function hasLegalPlay(adapter, node) {
  try {
    return adapter.actions(node).some(action => action.kind === 'play');
  } catch {
    return false;
  }
}

// Does any legal play actually AVOID death? A play that exists but still loses is not
// "a choice the scorer got wrong" -- there was nothing to get right.
//
// This distinction mattered: the first version of this audit classified 3101 seed 1 as
// `pressure` because a play action existed, then inspection showed life 5 against 20
// incoming with every legal play ending at life <= 0 (the play itself dies, ending the
// turn dies harder). Calling that "tuning headroom" would have sent me chasing a fix
// for a position that was already lost.
function hasSurvivablePlay(adapter, node) {
  let actions;
  try { actions = adapter.actions(node); } catch { return false; }
  for (const action of actions) {
    if (action.kind !== 'play') continue;
    let child;
    try { child = adapter.apply(node, action); } catch { continue; }
    if (child.state.isLose()) continue;
    if (!child.state.isGameEnd()) return true;
  }
  return false;
}

function auditOne(chapterId, seed, config) {
  const adapter = createAdapter({ ...config, seed });
  const options = { ...OPTIONS, ...config, seed };
  const result = play(adapter, chapterId, options);
  if (result.status !== 'LOSE') return { chapterId, seed, status: result.status };

  // Replay to the LAST player decision before death, and inspect that state.
  let node = adapter.initial(chapterId, options);
  let lastPlayerState = null;
  let lastPlayerNode = null;
  const forcedViolations = [];
  let avoidableViolations = 0;
  for (const step of result.trace) {
    if (node.state.phase === 'player_select') {
      lastPlayerNode = node;
      lastPlayerState = node.state;
    }
    if (step.action.kind === 'endTurn') {
      const verdict = classify(adapter, node);
      if (!verdict.legal) {
        if (verdict.avoidable) avoidableViolations += 1;
        else forcedViolations.push({ turn: node.state.turn, board: verdict.board });
      }
    }
    node = adapter.apply(node, step.action);
  }

  const hand = lastPlayerState ? lastPlayerState.player.hand.cards.length : 0;
  const playable = lastPlayerNode ? hasLegalPlay(adapter, lastPlayerNode) : false;
  const survivable = lastPlayerNode ? hasSurvivablePlay(adapter, lastPlayerNode) : false;
  // Ordering matters. `doomed` comes first: holding cards and even having a legal play
  // is meaningless if every line still ends below 1 life. Only then do the card-supply
  // distinctions apply, and `pressure` is reserved for "a play existed AND it survived".
  let category;
  if (survivable) category = 'pressure';
  else if (hand === 0) category = 'through';
  else if (!playable) category = 'locked';
  else category = 'doomed';

  return {
    chapterId,
    seed,
    status: result.status,
    turn: result.final.turn,
    life: result.final.life,
    category,
    handAtDeath: hand,
    playableAtDeath: playable,
    survivablePlay: survivable,
    remaining: (result.final.conds || []).map(c => `${c.type}:${c.count}/${c.maxCount}`),
    forcedViolations: forcedViolations.length,
    avoidableViolations
  };
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const config = { life: args.life, skills: args.skills };
  const adapter = createAdapter({ seed: 1 });
  const ids = adapter.engine.md.getAll('chapters').map(chapter => chapter.id);

  const rows = [];
  for (const chapterId of ids) {
    for (const seed of args.seeds) {
      try {
        const row = auditOne(chapterId, seed, config);
        if (row.status === 'LOSE') rows.push(row);
      } catch (error) {
        rows.push({ chapterId, seed, status: 'ERROR', error: String(error.message || error) });
      }
    }
    process.stderr.write(`\r${chapterId}   `);
  }
  process.stderr.write('\n');

  const byCategory = {};
  for (const row of rows) byCategory[row.category] = (byCategory[row.category] || 0) + 1;
  const losses = rows.filter(row => row.status === 'LOSE');

  const output = {
    config,
    seeds: args.seeds,
    games: ids.length * args.seeds.length,
    losses: losses.length,
    // Every loss in exactly one bucket. `pressure` is the only one where a legal play
    // existed at death, i.e. the only bucket where a scoring change can still matter.
    byCategory,
    pressure: losses.filter(row => row.category === 'pressure')
      .map(row => ({ chapterId: row.chapterId, seed: row.seed, turn: row.turn,
        hand: row.handAtDeath, remaining: row.remaining })),
    locked: losses.filter(row => row.category === 'locked')
      .map(row => ({ chapterId: row.chapterId, seed: row.seed, hand: row.handAtDeath,
        remaining: row.remaining })),
    fe14Forced: losses.filter(row => row.forcedViolations > 0)
      .map(row => ({ chapterId: row.chapterId, seed: row.seed, forced: row.forcedViolations })),
    fe14Avoidable: losses.filter(row => row.avoidableViolations > 0)
      .map(row => ({ chapterId: row.chapterId, seed: row.seed, avoidable: row.avoidableViolations })),
    all: losses
  };
  process.stdout.write(JSON.stringify(output, null, 2) + '\n');
}

module.exports = { auditOne, hasLegalPlay, hasSurvivablePlay };
if (require.main === module) main();

'use strict';

// Does MORE SEARCH win the games the scorer currently loses?
//
// `audit-losses.js` showed the remaining real-save losses are all `locked` /
// `through` / `doomed`, with `pressure` at zero -- i.e. no *scoring* change can
// rescue them, because at the last decision point there was no surviving choice.
// That result is about the score function, not about the search. A game can still be
// lost because the receding-horizon search stopped expanding before it found the line
// that existed. This file separates those two claims.
//
// The measured question: take a game that loses at the default budget and re-run it
// with a strictly larger expansion/clock budget, same score function, same seed.
//   WIN now         -> the loss was a SEARCH budget artifact, and the budget is the lever.
//   still LOSE      -> not reachable by expanding harder at this horizon; the deal, the
//                      horizon (`turns`), or the score is the constraint.
//
// Two knobs are kept apart on purpose, because they answer different questions:
//   `more`  = same horizon (turns=2), more expansions and clock. Pure search effort.
//   `wider` = more effort AND more breadth/horizon. Changing `turns` changes what the
//             search can even represent (turn-end refunds, retain, next-turn draw), so
//             it is not the same experiment and must not be reported as one.
//
// Sharded so several processes can run it at once (one process per shard):
//   node queens-x/audit-deepen.js --level more --shard 0/5
//
// Usage:
//   node queens-x/audit-deepen.js --level more --chapters 1105,1106 --seeds 1
//   node queens-x/audit-deepen.js --level more --seeds 1,2,3 --shard 2/6
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const fs = require('node:fs');
const path = require('node:path');

const BASE = { budget: 90000, ms: 45000, maxExpanded: 400, maxTurns: 40, maxActions: 600 };

const LEVELS = {
  base: BASE,
  // Pure effort: 10x the expansion cap, ~4.4x the clock. Horizon unchanged.
  more: { ...BASE, maxExpanded: 4000, budget: 400000, ms: 90000 },
  // Effort AND reach: a wider beam, a deeper single-horizon look and a third turn.
  // A flip here is not evidence that the budget alone was the problem.
  wider: { ...BASE, maxExpanded: 12000, budget: 900000, ms: 120000, beam: 16, depth: 40, turns: 3 },
  // Extra effort, but expansions past BASE's cap may not replace the plan that cap would
  // have chosen unless they reach a terminal win. This is the fix described in
  // docs/OPEN_QUESTION.md; `guarded` is the only level that passes `baseCap`.
  guarded: { ...BASE, maxExpanded: 4000, baseCap: 400 },
  // The same guard at six seeds, so the stability claim can be checked from one sweep.
  guarded6: { ...BASE, maxExpanded: 4000, baseCap: 400, seedsHint: 6 },
  // Guard + certifier: extra budget may only replace the base plan with a VERIFIED win
  // (see certify.js). This is the round-2 experiment: can setup be told from gamble?
  certified: { ...BASE, maxExpanded: 4000, baseCap: 400, certify: true },
  // The same, at six seeds, for the stability comparison.
  certified6: { ...BASE, maxExpanded: 4000, baseCap: 400, certify: true, seedsHint: 6 }
};

function parseArgs(args) {
  const out = { seeds: [1], life: 50, skills: [501, 203, 301, 305], level: 'more',
    chapters: null, shard: null };
  for (let i = 0; i < args.length; i++) {
    const key = args[i];
    if (key === '--seeds') out.seeds = String(args[++i]).split(',').filter(Boolean).map(Number);
    else if (key === '--life') out.life = Number(args[++i]);
    else if (key === '--skills') {
      const raw = String(args[++i]);
      out.skills = raw === 'none' || raw === '' ? [] : raw.split(',').filter(Boolean).map(Number);
    } else if (key === '--level') out.level = String(args[++i]);
    else if (key === '--chapters') out.chapters = String(args[++i]).split(',').filter(Boolean).map(Number);
    else if (key === '--shard') {
      const [index, count] = String(args[++i]).split('/').map(Number);
      if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) || count < 1 ||
          index < 0 || index >= count) throw new Error('--shard must look like 0/6');
      out.shard = { index, count };
    } else if (key === '--nodes') out.nodes = Number(args[++i]);
    else if (key === '--out') out.out = String(args[++i]);
  }
  if (!LEVELS[out.level]) throw new Error('--level must be one of ' + Object.keys(LEVELS).join(', '));
  return out;
}

// One game at a named budget level, or at an explicit options object (so callers can
// vary ONE knob and hold the rest fixed). Kept tiny because this is the unit that gets
// sharded across processes.
function runOne(chapterId, seed, config, level) {
  const budget = typeof level === 'string' ? LEVELS[level] : level;
  const options = { ...budget, ...config, seed };
  const adapter = createAdapter({ life: config.life, skills: config.skills, seed });
  const started = Date.now();
  let result;
  try {
    result = play(adapter, chapterId, options);
  } catch (error) {
    return { chapterId, seed, level, status: 'ERROR', error: String(error.message || error) };
  }
  return {
    chapterId, seed, level,
    status: result.status,
    life: result.final.life,
    turn: result.final.turn,
    actions: result.actions,
    expanded: result.expanded,
    elapsedMs: Date.now() - started
  };
}

function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const config = { life: args.life, skills: args.skills };
  // `--nodes` overrides only the expansion cap. Isolation runs need to raise ONE knob and
  // hold the clock and horizon fixed, or a flip cannot be credited to a specific limit.
  const level = args.nodes == null ? args.level
    : { ...LEVELS[args.level], maxExpanded: args.nodes };
  const table = createAdapter({ seed: 1 });
  const ids = args.chapters || table.engine.md.getAll('chapters').map(chapter => chapter.id);

  const jobs = [];
  for (const chapterId of ids) for (const seed of args.seeds) jobs.push({ chapterId, seed });
  const mine = args.shard
    ? jobs.filter((_, index) => index % args.shard.count === args.shard.index)
    : jobs;

  const rows = [];
  for (let i = 0; i < mine.length; i++) {
    const row = runOne(mine[i].chapterId, mine[i].seed, config, level);
    rows.push(row);
    // Progress on stderr so a shard can be watched without parsing stdout.
    process.stderr.write(`\r${row.chapterId}#${row.seed} ${row.status} ${i + 1}/${mine.length}   `);
  }
  if (mine.length) process.stderr.write('\n');

  const counts = {};
  for (const row of rows) counts[row.status] = (counts[row.status] || 0) + 1;
  const payload = JSON.stringify({
    level: args.level, config, seeds: args.seeds, shard: args.shard,
    options: typeof level === 'string' ? LEVELS[level] : level, games: rows.length, counts, rows
  }, null, 2) + '\n';
  // Write the shard's own file when asked, so run-pool.js can collect results without
  // depending on a pipe staying open for the whole (possibly very long) run.
  if (args.out) { fs.mkdirSync(path.dirname(args.out), { recursive: true }); fs.writeFileSync(args.out, payload); }
  process.stdout.write(payload);
}

module.exports = { LEVELS, BASE, runOne, parseArgs };
if (require.main === module) main();

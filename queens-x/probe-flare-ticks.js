'use strict';

// Real-time pressure in the Flare chapters (field effect 51).
//
// WHY THIS EXISTS
// The offline engine advances the game only when an action is applied. But the real game runs a
// `setInterval` (FieldEffect51Area.mounted) that calls `controller.tick()` while the player is on
// their turn: every `chapter.fieldEffectParams[0]` ms the player loses life equal to the number
// of triangle-option cards in hand (`isFlareDamageActive` requires board cards > 0). Life floors
// at 1, so the tick never kills directly -- but it does eat the margin the win depends on.
//
// Measured parameters: 5101/5102/5103/5105/5106 tick every 700 ms, 5104 every 210 ms, lesson
// 15101 every 800 ms.
//
// So a solver result for those chapters is "you win if thinking is free". This tool puts a price
// on thinking: it replays the solver's own action trace while inserting the ticks a human would
// have received, and reports whether the win survives, at several thinking speeds.
//
// It does not change the solver: the trace is exactly the plan the solver produced.
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { SAVE } = require('./loadouts');

const OPTS = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600,
  maxExpanded: 4000, baseCap: 400 };

function flareInterval(adapter, chapterId) {
  const chapter = adapter.engine.md.get('chapters', chapterId);
  if (!chapter || chapter.fieldEffectId !== 51) return null;
  return chapter.fieldEffectParams?.[0] ?? null;
}

// Replay the plan with `thinkSeconds` of pondering before every action. Ticks are inserted on
// the real controller, so the damage accounting is the game's own code, not a reimplementation.
//
// IMPORTANT: this must not call `adapter.actions()` on the replay node. That call runs
// `listActions` under the node's RNG and consumes it, which shifts every later shuffle -- the
// replay then diverges from the trace it is replaying. (Found the hard way: probing legality
// per step made a 75/75 replay fail at action 74.) Only `apply` is called here.
function replayWithTicks(adapter, chapterId, actions, intervalMs, thinkSeconds, config) {
  let node = adapter.initial(chapterId, config);
  const ticksPerAction = Math.max(1, Math.floor(thinkSeconds * 1000 / intervalMs));
  let ticks = 0;
  let lifeLost = 0;
  let applied = 0;
  let divergence = null;
  for (const action of actions) {
    if (node.state.isGameEnd()) break;
    // Pondering happens BEFORE the move; the game only ticks while the player's turn is open.
    for (let i = 0; i < ticksPerAction && !node.state.isGameEnd(); i++) {
      const before = node.state.player.life;
      node.state.controller.tick();
      lifeLost += before - node.state.player.life;
      ticks++;
    }
    try {
      const next = adapter.apply(node, action);
      if (!next) throw new Error('apply returned nothing');
      node = next;
      applied++;
    } catch (error) {
      divergence = `action ${applied}: ${error.message.slice(0, 120)}`;
      break;
    }
  }
  return { node, ticks, lifeLost, applied, divergence, status: node.state.isGameEnd()
    ? (node.state.isLose() ? 'LOSE' : 'WIN') : 'LIMIT' };
}

function probe(chapterId, seed, thinkSecondsList, options = {}) {
  const config = { life: 50, skills: options.skills || SAVE, seed };
  const adapter = createAdapter({ ...config });
  const intervalMs = flareInterval(adapter, chapterId);
  if (intervalMs == null) {
    throw new Error(`chapter ${chapterId} has no flare field effect (51); nothing to probe`);
  }
  const result = play(createAdapter({ ...config }), chapterId,
    { ...config, ...OPTS, ...options.budget });
  const rows = [{ thinkSeconds: 0, status: result.status, life: result.final.life,
    actions: result.actions, ticks: 0, lifeLost: 0 }];
  for (const thinkSeconds of thinkSecondsList) {
    const { node, ticks, lifeLost, status, applied, divergence } = replayWithTicks(
      createAdapter({ ...config }), chapterId, result.trace.map(entry => entry.action),
      intervalMs, thinkSeconds, config);
    rows.push({ thinkSeconds, status, life: node.state.player.life, ticks, lifeLost,
      // A replay that cannot finish is reported as such, not as a loss: the plan is the
      // solver's, and if the ticks made it unexecutable that is exactly the finding.
      replayed: `${applied}/${result.actions}`, divergence,
      objectives: node.state.enemy.breakConditions.map(c => `${c.count}/${c.maxCount}`).join(',')
    });
  }
  return { chapterId, seed, intervalMs, solver: { status: result.status,
    life: result.final.life, actions: result.actions }, rows };
}

function main(argv = process.argv.slice(2)) {
  const chapterId = Number(argv[0] || 5101);
  const seed = Number(argv[1] || 1);
  const think = (argv[2] || '2,5,10').split(',').filter(Boolean).map(Number);
  const report = probe(chapterId, seed, think);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  const summary = report.rows.map(row => `${row.thinkSeconds}s→${row.status}/${row.life}`).join(' ');
  process.stderr.write(`${chapterId}#${seed} interval=${report.intervalMs}ms ${summary}\n`);
  return report;
}

module.exports = { probe, flareInterval, replayWithTicks, OPTS };
if (require.main === module) main();

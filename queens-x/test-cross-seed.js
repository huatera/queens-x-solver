'use strict';

// Pins the two facts that make cross-seed plan reuse structurally impossible in this game:
//   1. a winning action string is faithful when replayed on its OWN seed (control);
//   2. the same string is illegal at move 0 on a DIFFERENT seed, because `play` actions carry
//      card ids and each seed deals different cards;
//   3. positional replay (remap by hand index) gets past the opening but is also not a transfer
//      mechanism -- it is only there to measure how far it gets.
//
// Without this, "reuse another seed's plan" looks like a free win when it is actually a dead
// branch (measured: 1405#1 -> #2 dies at step 0; positional dies at step 6).
const assert = require('node:assert');
const { play } = require('./cli');
const { replayString, runGame, TRIAL } = require('./probe-cross-seed');
const { SAVE } = require('./loadouts');

const CONFIG = { life: 50, skills: SAVE, seed: 1 };

// --- 1. Control: a string replays to a win on its own seed -------------------------------
{
  const game = runGame(1101, 1, { budget: TRIAL });
  assert.strictEqual(game.status, 'WIN', `1101#1 must win; got ${game.status}`);
  const replay = replayString(1101, 1, game.actions, { ...CONFIG });
  assert.strictEqual(replay.status, 'WIN',
    'the probe must replay a winning string faithfully; a failure here is a probe bug, not a ' +
    'statement about the game');
  assert.strictEqual(replay.illegalAt, null);
}

// --- 2. The same string is illegal on another seed, at the very first move ---------------
{
  const game = runGame(1101, 1, { budget: TRIAL });
  const foreign = replayString(1101, 2, game.actions, { ...CONFIG, seed: 2 });
  assert.strictEqual(foreign.illegalAt, 0,
    'card ids are seed-specific, so a literal replay on another seed cannot even start');
  assert.strictEqual(foreign.applied, 0);
}

// --- 3. Positional replay gets past move 0 but is not a transfer mechanism ----------------
{
  const game = runGame(1101, 1, { budget: TRIAL });
  const portable = replayString(1101, 2, game.actions, { ...CONFIG, seed: 2, portable: true });
  assert.ok(portable.remapped > 0, 'portable mode must actually remap plays by hand index');
  assert.ok(portable.applied > 0, 'remapping by position lets the string start on a sibling seed');
  assert.notStrictEqual(portable.status, 'WIN',
    'it must NOT be presented as a working cross-seed transfer: the cards differ, so the line ' +
    'breaks at the first move whose legality depends on the card face');
}

console.log('test-cross-seed: own-seed replay is faithful, cross-seed literal dies at move 0, ' +
  'positional remap starts but does not transfer -- all hold');

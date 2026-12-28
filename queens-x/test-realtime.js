'use strict';

// Pins the one place where the real game runs a clock the offline engine does not: the Flare
// chapters (field effect 51). If this behavior is ever "fixed" in the adapter by silently
// applying ticks, or if the advisor stops warning about it, a solver verdict on those chapters
// would be quoted as if thinking were free.
//
// THE MECHANISM (read from the bundle, then asserted here):
//   - FieldEffect51Area.mounted sets `setInterval(maybeTick, chapter.fieldEffectParams[0])`.
//   - maybeTick calls `controller.tick()` only while `phase === "player_select"` and while
//     `isFlareDamageActive` (board has cards AND the hand holds triangle-option cards).
//   - tick() removes life equal to `triangleCountInHand(state)`, floored at 1.
//   - Enemy skill 908 クレアシオン applies buff `creation`, and Stack.doIsValid refuses every
//     card while `life <= 1` and that buff is up. So slow play in these chapters does not merely
//     cost life: it can remove your ability to play anything but "end turn".
const assert = require('node:assert');
const { createAdapter } = require('./adapter');
const { probe, flareInterval } = require('./probe-flare-ticks');
const { SAVE } = require('./loadouts');

const chapterIds = [5101, 5102, 5103, 5104, 5105, 5106];
const expectedIntervals = { 5101: 700, 5102: 700, 5103: 700, 5104: 210, 5105: 700, 5106: 700 };

// --- 1. Only field effect 51 has this clock, and the intervals are the measured ones ---------
{
  const adapter = createAdapter({ seed: 1 });
  assert.strictEqual(flareInterval(adapter, 1101), null, '1101 has no flare clock');
  assert.strictEqual(flareInterval(adapter, 5205), null, '5205 has no flare clock');
  for (const id of chapterIds) {
    assert.strictEqual(flareInterval(adapter, id), expectedIntervals[id],
      `chapter ${id} must tick every ${expectedIntervals[id]} ms (fieldEffectParams[0])`);
  }
  assert.strictEqual(flareInterval(adapter, 15101), 800, 'the flare tutorial lesson ticks at 800 ms');
}

// --- 2. The tick itself: life falls by the number of triangle cards, and only then ----------
{
  const config = { life: 50, skills: SAVE, seed: 1 };
  const adapter = createAdapter({ ...config });
  let node = adapter.initial(5101, config);
  const startLife = node.state.player.life;

  // With nothing on the board the condition is false, so the clock is harmless. That is what
  // makes the first move of a turn safe and every later second unsafe.
  node.state.controller.tick();
  assert.strictEqual(node.state.player.life, startLife,
    'the flare clock must do nothing while the board is empty');

  // Put a card on the board, then mark two hand cards as triangles (the burn mechanic turns
  // burned cards into exactly this state, option === "triangle").
  const boardCard = node.state.player.hand.cards.pop();
  node.state.board.cards.push(boardCard);
  const triangles = node.state.player.hand.cards.slice(0, 2);
  assert.ok(triangles.length === 2, 'chapter 5101 must start with enough hand cards for this');
  for (const card of triangles) card.option = 'triangle';

  const before = node.state.player.life;
  node.state.controller.tick();
  assert.strictEqual(node.state.player.life, before - 2,
    'one tick must remove life equal to the triangle count in hand');

  // The floor is 1, not 0: the tick can never kill.
  node.state.player.life = 1;
  node.state.controller.tick();
  assert.strictEqual(node.state.player.life, 1, 'the flare tick floors life at 1 and never kills');
}

// --- 3. Life 1 + Creacion removes every play action, leaving only end turn -------------------
{
  const config = { life: 50, skills: SAVE, seed: 1 };
  const adapter = createAdapter({ ...config });
  const node = adapter.initial(5101, config);

  const playable = adapter.actions(node).filter(action => action.kind === 'play').length;
  assert.ok(playable > 0, 'normally the hand has playable cards, or this test proves nothing');

  node.state.player.life = 1;
  node.state.player.buffState.addBuff(908, 1, -1);  // enemy skill 908 クレアシオン
  const afterBuff = adapter.actions(node);
  // Card PLAY is what the buff forbids. Skills are still usable, which is exactly why the
  // in-game escape is "use a skill" (the achievement behind Recover exists for this state).
  assert.strictEqual(afterBuff.filter(action => action.kind === 'play').length, 0,
    'with life 1 and the creation buff, no card can be played -- and in a flare chapter the clock ' +
    'will put you there, so the turn ends whether or not a timer says so');
  assert.ok(afterBuff.some(action => action.kind === 'endTurn'),
    'ending the turn must remain possible, otherwise the state would be dead');
}

// --- 4. The probe exists and prices thinking, instead of asserting a win is a win -----------
{
  assert.strictEqual(typeof probe, 'function');
  const source = require('node:fs').readFileSync(require.resolve('./probe-flare-ticks'), 'utf8');
  // The probe must not claim a verdict it did not measure: a replay that breaks under the ticks
  // has to be reported as a broken plan, not as a loss.
  assert.ok(source.includes('divergence'),
    'the probe must report a replay that the ticks made unexecutable');
}

console.log('test-realtime: flare clock is real, offline ignores it, and life 1 + Creacion ' +
  'removes every play action -- all hold');

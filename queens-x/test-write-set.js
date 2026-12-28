'use strict';

// Pins the write-set audit's mechanics on a toy graph, so the numbers it reports later can be
// trusted: a changed leaf is detected, array growth is detected, slots are normalised, and the
// copy-on-write ancestor set contains the object that owns the write (and its parents) only.
const assert = require('node:assert');
const { snapshot, diffPaths, signature, objectAncestors } = require('./audit-write-set');

const card = { n: 3, suit: 'h', option: null };
const graph = {
  player: { life: 50, mp: 2, hand: { cards: [{ n: 1, suit: 's' }, card] } },
  board: { cards: [] },
  deck: { cards: [{ n: 4, suit: 'd' }] }
};

// --- 1. A leaf write is detected, and only the owning path is dirty -----------------------
{
  const before = snapshot(graph);
  card.n = 2;                       // engine-style in-place write
  const after = snapshot(graph);
  const events = diffPaths(before, after);
  assert.strictEqual(events.length, 1, `one field changed, got ${JSON.stringify(events)}`);
  assert.strictEqual(events[0].kind, 'change');
  assert.ok(events[0].path.includes('player.hand.cards[1].n'), events[0].path);

  const dirty = objectAncestors(events[0].path, after.objects);
  assert.deepStrictEqual(dirty.sort(), [
    'state',
    'state.player',
    'state.player.hand',
    'state.player.hand.cards',
    'state.player.hand.cards[1]'
  ].sort(), 'COW copies the card and its containers, not the whole graph');
  assert.ok(!dirty.includes('state.board.cards'), 'an untouched sibling must not be in the copy set');
}

// --- 2. Structural change (a card entering the board) is detected -------------------------
{
  const before = snapshot(graph);
  graph.board.cards.push({ n: 1, suit: 's' });
  const after = snapshot(graph);
  const events = diffPaths(before, after);
  const kinds = events.map(e => `${e.kind}:${e.path}`).sort();
  assert.ok(kinds.some(k => k.includes('board.cards[0]')), `expected an add, got ${kinds}`);
  assert.ok(kinds.some(k => k === 'change:state.board.cards|length'), `expected length change, got ${kinds}`);
}

// --- 3. Slot normalisation: index changes do not create new slots ------------------------
{
  assert.strictEqual(signature('state.player.hand.cards[0].n'), 'state.player.hand.cards[].n');
  assert.strictEqual(signature('state.deck.cards|length'), 'state.deck.cards|length');
  assert.strictEqual(signature('state.player.buffState.map{901}'), 'state.player.buffState.map{}');
}

console.log('test-write-set: leaf writes and structural adds detected, COW ancestor set is exact, ' +
  'slot signatures ignore array positions -- all hold');

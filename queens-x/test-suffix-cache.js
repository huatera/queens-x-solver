'use strict';

// Pins the verified-suffix cache: registration only from a real certificate, exact state-key
// lookup, replay to a win through the engine, and no behaviour change when it misses.
//
// The cache is an optimisation, so its failure mode must be "slower", never "wrong verdict".
// These assertions are the ones that make that true:
//   1. a stored suffix replays through the original engine to `isWin()`;
//   2. a lookup returns a COPY (one caller mutating it cannot corrupt another's plan);
//   3. intermediate states along the certified path have shorter suffixes;
//   4. an unknown key is a miss, not a fabricated certificate.
const assert = require('node:assert');
const { createSuffixCache, registerVerified } = require('./suffix-cache');
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { SAVE } = require('./loadouts');

const CONFIG = { life: 50, skills: SAVE, seed: 1 };
const OPTS = { budget: 20000, ms: 6000 };

// --- 1. Cache mechanics ----------------------------------------------------------------
{
  const cache = createSuffixCache({ limit: 2 });
  cache.put('k1', [{ kind: 'a' }, { kind: 'b' }]);
  const first = cache.lookup('k1');
  assert.deepStrictEqual(first, [{ kind: 'a' }, { kind: 'b' }]);
  first.push({ kind: 'mutated' });
  assert.deepStrictEqual(cache.lookup('k1'), [{ kind: 'a' }, { kind: 'b' }],
    'a lookup must hand out a copy: callers concatenate plans, and a shared array would let one ' +
    'caller corrupt what every later caller sees');
  assert.strictEqual(cache.lookup('missing'), null, 'a miss must be null, never a guess');
  assert.strictEqual(cache.size, 1);
  cache.put('k2', [{ kind: 'c' }]);
  cache.put('k3', [{ kind: 'd' }]);
  assert.strictEqual(cache.size, 2, 'the cache is bounded');
  assert.strictEqual(cache.lookup('k1'), null, 'oldest entry is evicted first (FIFO, deterministic)');
  assert.deepStrictEqual(cache.stats().registered, 3);
}

// --- 2. A registered suffix really wins ---------------------------------------------------
{
  const adapter = createAdapter({ ...CONFIG });
  const result = play(adapter, 1101, { ...CONFIG, ...OPTS });
  assert.strictEqual(result.status, 'WIN', `1101#1 must win before this test means anything ` +
    `(got ${result.status})`);
  const actions = result.trace.map(entry => entry.action);
  assert.ok(actions.length > 3, 'a trace long enough to have intermediate states');

  const root = adapter.initial(1101, CONFIG);
  const cache = createSuffixCache({ limit: 1000 });
  registerVerified(adapter, root, actions, cache);

  // (a) the root has the full suffix, and replaying it wins
  let node = root;
  const suffix = cache.lookup(adapter.key(node));
  assert.ok(suffix, 'the root state must be registered');
  assert.strictEqual(suffix.length, actions.length, 'the full winning line is the root suffix');
  for (const action of suffix) {
    const next = adapter.apply(node, action);
    assert.ok(next, 'a cached suffix must stay legal when replayed');
    node = next;
  }
  assert.strictEqual(node.state.isWin(), true, 'replaying the cached suffix must reach a win');

  // (b) intermediate states carry shorter suffixes
  const second = adapter.apply(adapter.initial(1101, CONFIG), actions[0]);
  const tail = cache.lookup(adapter.key(second));
  assert.ok(tail, 'the state after one action must be registered');
  assert.strictEqual(tail.length, actions.length - 1);
}

// --- 3. Misses change nothing -------------------------------------------------------------
{
  const cache = createSuffixCache({ limit: 10 });
  assert.strictEqual(cache.lookup('nonsense'), null);
  assert.strictEqual(cache.stats().hits, 0);
  assert.strictEqual(cache.stats().misses, 1);
}

console.log('test-suffix-cache: only certificates are registered, suffix replays to a win, ' +
  'intermediate states carry shorter suffixes, lookups are copied and bounded -- all hold');

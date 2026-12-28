'use strict';

// A cache of VERIFIED winning suffixes.
//
// WHY: `certify()` re-derives the same winning line from scratch on every attempt. A state that
// has already been proven to lead to `isWin()` does not need to be re-searched: its suffix is a
// certificate. Registering the suffix for every state along a certified path turns later
// attempts into a key lookup, which is exactly the "verified suffix cache" the design calls for.
//
// THE SAFETY ARGUMENT (and its limits):
//   The cache key is `adapter.key(state)`, which is also the key the search uses to decide that
//   two states are interchangeable. So a cache hit claims exactly what dedup already claims:
//   "same future". If that claim is wrong, the search is already wrong; the cache does not add a
//   new assumption. It does add one requirement: `key` must include everything that constrains
//   the future (RNG, deck order, enemy state, limits counters). That is what the dedup relies on
//   too, and `test-suffix-cache.js` pins it by replaying the cached suffix through the engine.
//
// EVICTION: bounded size, FIFO. A cache is an optimisation, never a correctness dependency, so a
// simple bound is enough; evicting too much only makes certification slower.
//
// SCOPE: one cache per game run (see cli.js). Cross-chapter reuse would need the chapter id in the
// namespace, and the benefit (identical states across chapters) has never been observed.
function createSuffixCache({ limit = 2000 } = {}) {
  const entries = new Map();
  let hits = 0;
  let misses = 0;
  let registered = 0;
  let evicted = 0;

  function lookup(key) {
    const suffix = entries.get(key);
    if (!suffix) { misses += 1; return null; }
    hits += 1;
    // Return a copy: callers concatenate it into plans, and a shared array would let one caller
    // corrupt what every later caller sees.
    return suffix.slice();
  }

  function put(key, actions) {
    if (!actions || !actions.length) return;
    if (entries.has(key)) return;
    if (entries.size >= limit) {
      // FIFO. The first inserted entry is evicted; deterministic, so cache behaviour cannot make
      // a run depend on Map insertion luck.
      const oldest = entries.keys().next().value;
      entries.delete(oldest);
      evicted += 1;
    }
    entries.set(key, actions.slice());
    registered += 1;
  }

  return {
    lookup,
    put,
    get size() { return entries.size; },
    stats: () => ({ size: entries.size, hits, misses, registered, evicted })
  };
}

// Walk `actions` from `node`, recording for every state along the way the suffix that reaches the
// same end state. `actions` must be a VERIFIED win from `node` (a certificate, not a guess): the
// cache has no way to tell, and storing a losing suffix as verified would be a false certificate.
function registerVerified(adapter, node, actions, cache) {
  if (!cache || !actions || !actions.length) return { registered: 0 };
  let current = node;
  let registered = 0;
  for (let index = 0; index < actions.length; index += 1) {
    cache.put(adapter.key(current), actions.slice(index));
    registered += 1;
    const next = adapter.apply(current, actions[index]);
    if (!next) break;
    current = next;
  }
  return { registered, endState: current.state };
}

module.exports = { createSuffixCache, registerVerified };

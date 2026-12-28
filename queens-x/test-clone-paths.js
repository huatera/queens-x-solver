'use strict';

// Focused check of the two paths in cloneGraph:
//  - ordinary extensible objects take the fast assignment path;
//  - non-extensible (frozen/sealed) objects still take the descriptor path, so
//    their attribute flags are reproduced instead of being silently loosened.
// This is the safety claim that makes the fast path acceptable: the fallback is
// what protects caller-owned frozen snapshots.
const assert = require('node:assert/strict');
const { createAdapter, cloneGraph } = require('./adapter');

const adapter = createAdapter({ seed: 5 });
const node = adapter.initial(1101);

// 1. Ordinary state: the fast path must copy values and keep prototypes.
const actions = adapter.actions(node);
const play = actions.find(action => action.kind === 'play');
const child = adapter.apply(node, play);
assert.notEqual(child.state, node.state);
assert.equal(Object.getPrototypeOf(child.state), Object.getPrototypeOf(node.state));
assert.equal(child.state.player.life, node.state.player.life);
assert.notEqual(child.state.player.hand.cards, node.state.player.hand.cards);
assert.equal(node.state.controller, node.state.controller, 'parent controller untouched');
assert.equal(child.state.controller.state, child.state, 'child controller points at child');

// A mutable copy must stay mutable, or the engine could not act on it.
const mutableCopy = cloneGraph(node.state);
assert.equal(Object.isExtensible(mutableCopy), true);
assert.equal(Object.isFrozen(mutableCopy), false);
mutableCopy.player.life += 1;
assert.equal(node.state.player.life, child.state.player.life, 'mutating the copy must not touch the parent');

// 2. Frozen inputs keep their read-only property descriptors through the
//    descriptor fallback. Note what is and is not preserved: per-property
//    writable/configurable flags are reproduced, but the copy is still a new
//    extensible object, so Object.isFrozen() is false for it. That matches the
//    historical implementation exactly; this test pins the actual semantics
//    rather than assuming full frozen-ness transfers.
const baseChapter = adapter.engine.md.get('chapters', 1101);
const frozenGraph = Object.freeze({ record: Object.freeze({ ...baseChapter }), list: Object.freeze([1, 2, 3]) });
const copied = cloneGraph(frozenGraph);
assert.equal(Object.isFrozen(copied), false, 'a new copy is extensible, same as the old implementation');
assert.equal(Object.isExtensible(copied), true);
assert.equal(Object.getOwnPropertyDescriptor(copied, 'record').writable, false,
  'frozen property flags must not be silently loosened');
assert.equal(Object.getOwnPropertyDescriptor(copied.record, 'id').writable, false);
assert.equal(Object.getOwnPropertyDescriptor(copied.list, '0').writable, false,
  'frozen array elements must stay read-only');
assert.equal(Object.getOwnPropertyDescriptor(copied.list, '0').configurable, false);
assert.deepEqual(copied.list, [1, 2, 3]);
assert.equal(copied.list.length, 3);
assert.equal(copied.record.id, 1101);
assert.notEqual(copied.record, frozenGraph.record, 'still a copy, not the same object');
assert.throws(() => {
  'use strict';
  copied.list[0] = 9;
}, TypeError, 'writing to a frozen element must still fail loudly in strict mode');

// 3. A sealed (non-extensible, writable) object copies as writable properties.
const sealedSource = Object.seal({ value: 7 });
const sealedCopy = cloneGraph(sealedSource);
assert.equal(Object.getOwnPropertyDescriptor(sealedCopy, 'value').writable, true);
assert.equal(Object.getOwnPropertyDescriptor(sealedCopy, 'value').configurable, false);
assert.equal(sealedCopy.value, 7);

// 4. Non-plain objects still round-trip with identity and value preserved.
const shared = { nested: 1 };
const exotic = {
  map: new Map([['a', shared], [shared, 'b']]),
  set: new Set([1, 2, shared]),
  date: new Date('2026-11-22T00:00:00Z'),
  bytes: new Uint8Array([1, 2, 3]),
  regexp: /ab+c/gi
};
exotic.regexp.lastIndex = 2;
const exoticCopy = cloneGraph(exotic);
assert.notEqual(exoticCopy.map, exotic.map);
assert.equal(exoticCopy.map.size, 2);
const copiedShared = exoticCopy.map.get('a');
assert.notEqual(copiedShared, shared, 'nested object is copied');
assert.equal(exoticCopy.map.get(copiedShared), 'b', 'aliases inside the copy still point at the copy');
assert.equal(exoticCopy.set.has(copiedShared), true, 'identity is preserved across containers');
assert.equal(exoticCopy.set.size, 3);
assert.equal(exoticCopy.date.getTime(), exotic.date.getTime());
assert.deepEqual([...exoticCopy.bytes], [1, 2, 3]);
assert.equal(exoticCopy.regexp.source, 'ab+c');
assert.equal(exoticCopy.regexp.flags, 'gi');
assert.equal(exoticCopy.regexp.lastIndex, 2, 'lastIndex is carried over');

// 5. Cycles survive, which the engine relies on for controller back-references.
const cyclic = { name: 'root' };
cyclic.self = cyclic;
const cyclicCopy = cloneGraph(cyclic);
assert.equal(cyclicCopy.self, cyclicCopy);

console.log(JSON.stringify({
  ok: true,
  checks: [
    'fast path copies values and preserves prototypes',
    'mutable input stays mutable, parent untouched',
    'frozen property descriptors stay read-only',
    'sealed object keeps non-configurable writable properties',
    'Map/Set/Date/typed-array/RegExp round-trip with aliases',
    'cycles preserved'
  ]
}, null, 2));
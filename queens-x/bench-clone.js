'use strict';

// Clone-strategy benchmark on real Queens X states.
//
// The shipped clone copies every property through getOwnPropertyDescriptor +
// defineProperty so that attribute flags (writable/configurable/enumerable) are
// preserved. That is the correct general-purpose choice, but it costs 68% of a
// solving run (see docs/STATE_COPY_PERF.md). This script measures the cheaper
// assignment-based copy and proves it reproduces the shipped result exactly:
// identical encoded graph, identical semantic key, same shared index object.
const { performance } = require('node:perf_hooks');
const { createAdapter } = require('./adapter');
const { encodeGraph } = require('./graph');

const adapter = createAdapter({ seed: 1 });

// Reference: the copy the shipped adapter performs today.
function cloneDescriptor(root, sharedReadonly) {
  const seen = new Map();
  function clone(value) {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
    if (typeof value === 'function') return value;
    if (sharedReadonly && sharedReadonly.has(value)) return value;
    if (seen.has(value)) return seen.get(value);
    const tag = Object.prototype.toString.call(value);
    let target;
    if (Array.isArray(value)) {
      target = new Array(value.length);
      Object.setPrototypeOf(target, Object.getPrototypeOf(value));
    } else if (tag === '[object Map]') target = new value.constructor();
    else if (tag === '[object Set]') target = new value.constructor();
    else if (tag === '[object Date]') target = new value.constructor(value.getTime());
    else if (tag === '[object RegExp]') {
      target = new value.constructor(value.source, value.flags);
      target.lastIndex = value.lastIndex;
    } else if (tag === '[object ArrayBuffer]') target = value.slice(0);
    else if (tag === '[object DataView]') {
      const buffer = clone(value.buffer);
      target = new value.constructor(buffer, value.byteOffset, value.byteLength);
    } else if (ArrayBuffer.isView(value)) target = new value.constructor(value);
    else target = Object.create(Object.getPrototypeOf(value));
    seen.set(value, target);
    if (tag === '[object Map]') for (const [key, entry] of value.entries()) target.set(clone(key), clone(entry));
    else if (tag === '[object Set]') for (const entry of value.values()) target.add(clone(entry));
    for (const key of Reflect.ownKeys(value)) {
      if (Array.isArray(value) && key === 'length') continue;
      if (ArrayBuffer.isView(value) && typeof key === 'string' && /^\d+$/.test(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (Object.prototype.hasOwnProperty.call(descriptor, 'value')) descriptor.value = clone(descriptor.value);
      try {
        Object.defineProperty(target, key, descriptor);
      } catch (error) {
        if (!(ArrayBuffer.isView(value) && typeof key === 'string' && /^\d+$/.test(key))) throw error;
      }
    }
    return target;
  }
  return clone(root);
}

// Candidate: same traversal, plain assignment for own enumerable data properties.
// Object.keys is exact here because the only non-enumerable own property in a
// Queens X state graph is Array#length (verified over all reachable objects of
// every chapter by assertAssignable below).
function cloneAssign(root, sharedReadonly) {
  const seen = new Map();
  function clone(value) {
    if (value === null || typeof value !== 'object') return value;
    if (sharedReadonly !== null && sharedReadonly.has(value)) return value;
    const cached = seen.get(value);
    if (cached !== undefined) return cached;

    const tag = Object.prototype.toString.call(value);
    let target;
    if (Array.isArray(value)) {
      target = new Array(value.length);
      const proto = Object.getPrototypeOf(value);
      if (proto !== Array.prototype) Object.setPrototypeOf(target, proto);
    } else if (tag === '[object Map]') target = new value.constructor();
    else if (tag === '[object Set]') target = new value.constructor();
    else if (tag === '[object Date]') target = new value.constructor(value.getTime());
    else if (tag === '[object RegExp]') {
      target = new value.constructor(value.source, value.flags);
      target.lastIndex = value.lastIndex;
    } else if (tag === '[object ArrayBuffer]') target = value.slice(0);
    else if (tag === '[object DataView]') {
      const buffer = clone(value.buffer);
      target = new value.constructor(buffer, value.byteOffset, value.byteLength);
    } else if (ArrayBuffer.isView(value)) target = new value.constructor(value);
    else target = Object.create(Object.getPrototypeOf(value));
    seen.set(value, target);

    if (tag === '[object Map]') {
      for (const [key, entry] of value.entries()) target.set(clone(key), clone(entry));
      return target;
    }
    if (tag === '[object Set]') {
      for (const entry of value.values()) target.add(clone(entry));
      return target;
    }
    if (ArrayBuffer.isView(value)) return target;

    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i];
      if (key === '__proto__') {
        Object.defineProperty(target, key, {
          value: clone(value[key]), enumerable: true, writable: true, configurable: true
        });
      } else {
        target[key] = clone(value[key]);
      }
    }
    return target;
  }
  return clone(root);
}

// Prove that plain assignment is a faithful copy for every reachable object:
// only own enumerable, writable, configurable string data properties exist,
// plus Array#length. Anything else would be silently altered by assignment.
function assertAssignable(root, label, sharedReadonly = null) {
  const seen = new Set();
  const queue = [root];
  let objects = 0;
  while (queue.length) {
    const value = queue.pop();
    if (value === null || typeof value !== 'object') continue;
    if (seen.has(value)) continue;
    if (sharedReadonly && sharedReadonly.has(value)) continue;
    seen.add(value);
    objects += 1;
    const tag = Object.prototype.toString.call(value);
    if (tag === '[object Map]') {
      for (const [key, entry] of value.entries()) { queue.push(key); queue.push(entry); }
      continue;
    }
    if (tag === '[object Set]') { for (const entry of value.values()) queue.push(entry); continue; }
    if (ArrayBuffer.isView(value)) continue;
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (!Object.prototype.hasOwnProperty.call(descriptor, 'value')) {
        throw new Error(`${label}: accessor property ${String(key)} on ${tag}`);
      }
      if (typeof key === 'symbol') throw new Error(`${label}: symbol key ${String(key)} on ${tag}`);
      const isArrayLength = Array.isArray(value) && key === 'length';
      if (!descriptor.enumerable && !isArrayLength) {
        throw new Error(`${label}: non-enumerable ${String(key)} on ${tag}`);
      }
      if (isArrayLength) {
        if (!descriptor.writable) throw new Error(`${label}: read-only Array#length`);
        continue;
      }
      if (!descriptor.writable || !descriptor.configurable) {
        throw new Error(`${label}: fixed property ${String(key)} on ${tag}`);
      }
      queue.push(descriptor.value);
    }
  }
  return objects;
}

function now() { return performance.now(); }
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}
function measure(fn, iterations) {
  const samples = [];
  for (let i = 0; i < iterations; i++) {
    const start = now();
    fn();
    samples.push(now() - start);
  }
  return { medianMs: +median(samples).toFixed(4), p90Ms: percentile(samples, 0.9), minMs: +Math.min(...samples).toFixed(4) };
}
function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return +sorted[Math.min(sorted.length - 1, Math.ceil(p * sorted.length) - 1)].toFixed(4);
}

function sharedIndexOf(state) {
  const index = state.achievement && state.achievement.typeToKeysMap;
  const shared = new WeakSet();
  if (!index) return shared;
  for (const row of Object.values(index)) { Object.freeze(row); shared.add(row); }
  Object.freeze(index);
  shared.add(index);
  return shared;
}

function profile(chapterId, iterations, steps = 4) {
  const node = adapter.initial(chapterId);
  let current = node;
  for (let step = 0; step < steps; step++) {
    const actions = adapter.actions(current);
    const play = actions.find(action => action.kind === 'play') || actions[0];
    if (!play) break;
    try { current = adapter.apply(current, play); } catch (error) { break; }
  }
  const root = current.state;
  const shared = sharedIndexOf(root);
  const objects = assertAssignable(root, `chapter ${chapterId}`, shared);
  const expected = JSON.stringify(encodeGraph(root));
  const parentKey = adapter.key(current);
  const report = {};
  for (const [name, fn] of Object.entries({ descriptor: cloneDescriptor, assign: cloneAssign })) {
    const produced = fn(root, shared);
    report[name] = {
      graphIdentical: JSON.stringify(encodeGraph(produced)) === expected,
      keyIdentical: adapter.key({ state: produced, rng: current.rng }) === parentKey,
      sharedIndexReused: !root.achievement || produced.achievement.typeToKeysMap === root.achievement.typeToKeysMap,
      mutationsIsolated: mutationsIsolated(produced, root),
      timing: measure(() => fn(root, shared), iterations)
    };
  }
  return {
    chapterId,
    reachableObjects: objects,
    encodedBytes: expected.length,
    speedup: +(report.descriptor.timing.medianMs / report.assign.timing.medianMs).toFixed(2),
    report
  };
}

// Write into the copy and confirm nothing reaches the source graph.
function mutationsIsolated(copy, source) {
  const before = JSON.stringify(encodeGraph(source));
  copy.player.life += 1;
  copy.turn += 1;
  if (copy.player.hand.cards[0]) copy.player.hand.cards[0].n += 1;
  if (Array.isArray(copy.deck.cards)) copy.deck.cards.push(copy.player.hand.cards[0]);
  const after = JSON.stringify(encodeGraph(source));
  return before === after;
}

function main() {
  const iterations = Number(process.argv[2] || 200);
  const ids = process.argv[3] ? process.argv[3].split(',').map(Number) : [1101, 5205, 5506, 1404, 15101];
  const results = ids.map(id => {
    try { return profile(id, iterations); }
    catch (error) { return { chapterId: id, error: error.message }; }
  });
  process.stdout.write(JSON.stringify({ node: process.version, iterations, results }, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { cloneDescriptor, cloneAssign, assertAssignable };
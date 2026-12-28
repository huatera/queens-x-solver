'use strict';

// Controlled A/B timing for the state-copy change only.
//
// Two things had to be fixed to get an honest number:
//  1. Wall-clock totals from separate runs are not comparable here; the same
//     adapter measured 125 s and 184 s in two sweeps because unrelated node
//     processes were competing for CPU. So both variants run in ONE process,
//     alternating every game, and the ratio is reported instead.
//  2. The saved v1 adapter is not a valid control: it also predates the
//     advanceToDecision continuation fix, so it diverges for reasons unrelated
//     to copying. Instead this harness takes the CURRENT adapter source and
//     swaps ONLY the cloneGraph body back to the historical descriptor copy.
//     Everything else — phases, scoring, search, key() — stays byte-identical.
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { performance } = require('node:perf_hooks');

const adapterFile = path.join(__dirname, 'adapter.js');

// Historical implementation, kept verbatim from before the change.
const DESCRIPTOR_CLONE = `function cloneGraph(root, sharedReadonly = null) {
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
      if (ArrayBuffer.isView(value) && typeof key === 'string' && /^\\d+$/.test(key)) continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor) continue;
      if (Object.prototype.hasOwnProperty.call(descriptor, 'value')) descriptor.value = clone(descriptor.value);
      try {
        Object.defineProperty(target, key, descriptor);
      } catch (error) {
        if (!(ArrayBuffer.isView(value) && typeof key === 'string' && /^\\d+$/.test(key))) throw error;
      }
    }
    return target;
  }
  return clone(root);
}
`;

function loadWithDescriptorClone() {
  const source = fs.readFileSync(adapterFile, 'utf8');
  const start = source.indexOf('function cloneGraph(');
  const end = source.indexOf('function safeJsonValue(');
  if (start < 0 || end < 0 || end <= start) throw new Error('cloneGraph splice boundaries not found in adapter.js');
  const patched = source.slice(0, start) + DESCRIPTOR_CLONE + '\n' + source.slice(end);
  if (!patched.includes('Object.defineProperty(target, key, descriptor);')) {
    throw new Error('descriptor clone was not spliced in');
  }
  if (!patched.includes('function canonicalKeySignature')) {
    // No canonical helper exists; nothing to assert, this is just a sentinel-free path.
  }
  const filename = adapterFile;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.require = Module.createRequire(filename);
  loaded._compile(patched, filename);
  return loaded.exports;
}

const descriptorAdapter = loadWithDescriptorClone();
const assignmentAdapter = require('./adapter');
const { play } = require('./cli');

function runGame(adapterModule, chapterId, seed, options) {
  const adapter = adapterModule.createAdapter({ ...options, seed });
  const started = performance.now();
  const result = play(adapter, chapterId, options);
  return {
    elapsedMs: performance.now() - started,
    status: result.status,
    actions: result.actions,
    expanded: result.expanded,
    life: result.final.life,
    turn: result.final.turn,
    remaining: result.final.conds ? result.final.conds.length : null,
    failedTransitions: result.failedTransitions
  };
}

const OUTCOME_FIELDS = ['status', 'actions', 'expanded', 'life', 'turn', 'remaining', 'failedTransitions'];

function sameOutcome(a, b) {
  return OUTCOME_FIELDS.every(field => a[field] === b[field]);
}

function median(values) {
  const sorted = [...values].sort((x, y) => x - y);
  return sorted[Math.floor(sorted.length / 2)];
}

function main() {
  const rounds = Number(process.argv[2] || 3);
  const ids = (process.argv[3] || '1101,5205,5506,1404,5303,5406,5206,3201').split(',').map(Number);
  const options = {
    budget: 90000, ms: 45000, beam: 10, depth: 28, life: 100, skills: [],
    maxActions: 600, maxTurns: 40, strict: true, maxExpanded: 400
  };
  const perRound = [];
  const outcomeMismatches = [];
  for (let round = 0; round < rounds; round++) {
    let descriptorMs = 0, assignmentMs = 0;
    for (const chapterId of ids) {
      // Alternate which variant goes first so warm JIT/cache cannot favor one.
      const order = round % 2 === 0 ? ['descriptor', 'assignment'] : ['assignment', 'descriptor'];
      const results = {};
      for (const which of order) {
        const module = which === 'descriptor' ? descriptorAdapter : assignmentAdapter;
        results[which] = runGame(module, chapterId, 1, options);
      }
      if (!sameOutcome(results.descriptor, results.assignment)) {
        outcomeMismatches.push({
          round, chapterId,
          descriptor: { ...results.descriptor, elapsedMs: undefined },
          assignment: { ...results.assignment, elapsedMs: undefined }
        });
      }
      descriptorMs += results.descriptor.elapsedMs;
      assignmentMs += results.assignment.elapsedMs;
    }
    perRound.push({ round, descriptorMs: +descriptorMs.toFixed(0), assignmentMs: +assignmentMs.toFixed(0),
      speedup: +(descriptorMs / assignmentMs).toFixed(2) });
    process.stderr.write(JSON.stringify(perRound.at(-1)) + '\n');
  }
  const speedups = perRound.map(entry => entry.speedup);
  const summary = {
    node: process.version,
    rounds,
    chapters: ids,
    options,
    note: 'same process, same source except the cloneGraph body; alternating order per round',
    perRound,
    medianSpeedup: +median(speedups).toFixed(2),
    minSpeedup: +Math.min(...speedups).toFixed(2),
    maxSpeedup: +Math.max(...speedups).toFixed(2),
    identicalOutcomes: outcomeMismatches.length === 0,
    outcomeMismatches
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
  if (outcomeMismatches.length) process.exitCode = 1;
}

if (require.main === module) main();
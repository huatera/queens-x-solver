'use strict';

// Recorded comparison of two ways to produce the canonical key():
//   A. JSON.stringify(stable(tree))  -- build a sorted mirror, then native stringify
//   B. a single pure-JS pass          -- emit canonical JSON without the mirror
// Both produce byte-identical strings on every sample, but B measured about
// twice as slow, so the shipped adapter keeps A. This script preserves the
// measurement (and the rejected variant) behind that decision. The solver does
// not import it.
const { performance } = require('node:perf_hooks');
const { createAdapter } = require('./adapter');

const adapter = createAdapter({ seed: 1 });

// Shipped canonical form.
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = stable(value[key]);
  return out;
}

// Rejected variant, kept verbatim so the numbers remain reproducible.
function canonicalJson(value) {
  const parts = [];
  write(value, parts);
  return parts.join('');
}
function isArrayIndexKey(key) {
  if (typeof key !== 'string' || key === '') return false;
  const length = key.length;
  if (key.charCodeAt(0) === 48) return length === 1;
  for (let digits = 0; digits < length; digits++) {
    const code = key.charCodeAt(digits);
    if (code < 48 || code > 57) return false;
  }
  return length <= 10 && Number(key) < 4294967295;
}
function write(value, parts) {
  if (value === null) { parts.push('null'); return; }
  const type = typeof value;
  if (type === 'number') { parts.push(Number.isFinite(value) ? JSON.stringify(value) : 'null'); return; }
  if (type === 'string') { parts.push(JSON.stringify(value)); return; }
  if (type === 'boolean') { parts.push(value ? 'true' : 'false'); return; }
  if (type !== 'object') { parts.push('null'); return; }
  if (Array.isArray(value)) {
    parts.push('[');
    for (let index = 0; index < value.length; index++) {
      if (index) parts.push(',');
      write(value[index], parts);
    }
    parts.push(']');
    return;
  }
  const keys = Object.keys(value).sort();
  const indexKeys = [], namedKeys = [];
  for (let index = 0; index < keys.length; index++) {
    const key = keys[index];
    if (isArrayIndexKey(key)) indexKeys.push(key); else namedKeys.push(key);
  }
  // OrdinaryOwnPropertyKeys puts ordinal indices first, ascending numerically.
  indexKeys.sort((a, b) => Number(a) - Number(b));
  let emitted = 0;
  parts.push('{');
  for (const key of indexKeys) if (writeProperty(value, key, parts, emitted)) emitted++;
  for (const key of namedKeys) if (writeProperty(value, key, parts, emitted)) emitted++;
  parts.push('}');
}
function writeProperty(value, key, parts, emitted) {
  const child = value[key];
  const childType = typeof child;
  if (child === undefined || childType === 'function' || childType === 'symbol') return false;
  if (emitted) parts.push(',');
  parts.push(JSON.stringify(key), ':');
  write(child, parts);
  return true;
}

function now() { return performance.now(); }
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return +sorted[Math.floor(sorted.length / 2)].toFixed(4);
}
function measure(fn, iterations) {
  const samples = [];
  let sink = 0;
  for (let i = 0; i < iterations; i++) {
    const start = now();
    const value = fn();
    samples.push(now() - start);
    sink ^= value.length;
  }
  return { medianMs: median(samples), sink };
}

function profile(chapterId, iterations, steps = 4) {
  let node = adapter.initial(chapterId);
  for (let step = 0; step < steps; step++) {
    const actions = adapter.actions(node);
    const play = actions.find(a => a.kind === 'play') || actions[0];
    if (!play) break;
    try { node = adapter.apply(node, play); } catch (error) { break; }
  }
  const keyString = adapter.key(node);
  const tree = JSON.parse(keyString);
  const stableTree = stable(tree);
  const stringifyMs = measure(() => JSON.stringify(stableTree), iterations);
  const canonicalMs = measure(() => canonicalJson(tree), iterations);
  const builtStableMs = measure(() => stable(tree), iterations);
  const totalA = builtStableMs.medianMs + stringifyMs.medianMs;
  return {
    chapterId,
    keyBytes: keyString.length,
    equivalence: {
      identical: JSON.stringify(stableTree) === canonicalJson(tree),
      reproducesShippedKey: canonicalJson(tree) === keyString
    },
    stableOnly: builtStableMs.medianMs,
    stringifyOnly: stringifyMs.medianMs,
    canonicalOnly: canonicalMs.medianMs,
    pipelineA_ms: +totalA.toFixed(4),
    pipelineB_ms: canonicalMs.medianMs,
    speedup: +(totalA / Math.max(canonicalMs.medianMs, 1e-6)).toFixed(2)
  };
}

function main() {
  const iterations = Number(process.argv[2] || 500);
  const ids = process.argv[3] ? process.argv[3].split(',').map(Number) : [1101, 5205, 5506, 1404, 15101];
  const results = ids.map(id => {
    try { return profile(id, iterations); }
    catch (error) { return { chapterId: id, error: error.message }; }
  });
  process.stdout.write(JSON.stringify({ node: process.version, iterations, results }, null, 2) + '\n');
}

if (require.main === module) main();
module.exports = { profile, canonicalJson, stable };
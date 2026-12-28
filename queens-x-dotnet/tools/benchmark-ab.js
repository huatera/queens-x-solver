'use strict';

// Alternating, warmed, fixed-expansion search-loop benchmark. Engine and root setup are cached
// in both runtimes; process startup is excluded, and ClearScript runs as long-lived `serve`.
const { spawn } = require('node:child_process');
const { createInterface } = require('node:readline');
const { performance } = require('node:perf_hooks');
const path = require('node:path');
const { createAdapter } = require('../../queens-x/adapter');
const { search } = require('../../queens-x/search');

const root = path.resolve(__dirname, '../..');
const dll = path.join(root, 'queens-x-dotnet', 'bin', 'Release', 'net8.0', 'queens-x-dotnet.dll');
const warmups = Number(process.env.QX_BENCH_WARMUPS || 5);
const runs = Number(process.env.QX_BENCH_RUNS || 20);
const maxExpanded = Number(process.env.QX_BENCH_NODES || 100);
const requestBase = { mode: 'bench', seed: 1, life: 50, skills: [501, 101, 110, 104],
  ms: 60000, beam: 10, depth: 28, maxExpanded };
const cases = (process.env.QX_BENCH_CASES || '5106,1405,1503,5205,5506')
  .split(',').map(value => Number(value.trim())).filter(Number.isFinite);
const runtimeInfo = { node: process.version, nodeV8: process.versions.v8, clearScript: '7.5.1.1', target: '.NET 8' };

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
const nodeCache = new Map();
function runNode(request) {
  const cacheKey = JSON.stringify([request.chapterId, request.seed, request.life, request.skills]);
  let cached = nodeCache.get(cacheKey);
  if (!cached) {
    const adapter = createAdapter(request);
    const node = adapter.initial(request.chapterId);
    cached = { adapter, node, view: adapter.view(node), actions: adapter.actions(node), key: adapter.key(node) };
    nodeCache.set(cacheKey, cached);
  }
  const start = performance.now();
  const parsedRequest = JSON.parse(JSON.stringify(request));
  const plan = search(cached.adapter, cached.node, { ms: parsedRequest.ms, beam: parsedRequest.beam,
    depth: parsedRequest.depth, maxExpanded: parsedRequest.maxExpanded });
  const result = { expanded: plan.expanded, failedTransitions: plan.failedTransitions,
    pathLength: plan.path.length, actionCount: cached.actions.length, semanticKeyLength: cached.key.length,
    phase: cached.view.phase, turn: cached.view.turn };
  JSON.stringify(result);
  return { result, elapsedMs: performance.now() - start };
}
function sameWork(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function main() {
  if (!require('node:fs').existsSync(dll)) throw new Error(`Missing ${dll}; build Release first.`);
  const child = spawn('dotnet', [dll, '--mode', 'serve'], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let closed = false;
  child.once('close', () => { closed = true; });
  async function runClearScript(request) {
    if (closed) throw new Error('ClearScript serve process exited.');
    child.stdin.write(JSON.stringify(request) + '\n');
    const next = await lines.next();
    if (next.done) throw new Error('ClearScript serve closed before replying.');
    const envelope = JSON.parse(next.value);
    if (envelope.status !== 'ok') throw new Error(envelope.error || 'ClearScript request failed.');
    return { result: envelope.state.bench, elapsedMs: envelope.hostExecutionMs };
  }
  try {
    for (const chapterId of cases) {
      const request = { ...requestBase, chapterId };
      let reference = null;
      const nodeTimes = [], clearTimes = [];
      const total = warmups + runs;
      for (let i = 0; i < total; i++) {
        const order = i % 2 === 0 ? ['node', 'clear'] : ['clear', 'node'];
        let pair = {};
        for (const runtime of order) {
          pair[runtime] = runtime === 'node' ? runNode(request) : await runClearScript(request);
        }
        if (!sameWork(pair.node.result, pair.clear.result)) {
          throw new Error(`Work mismatch on chapter ${chapterId}: ${JSON.stringify(pair)}`);
        }
        if (reference && !sameWork(reference, pair.node.result)) {
          throw new Error(`Node result changed between fixed-work runs on chapter ${chapterId}.`);
        }
        reference = pair.node.result;
        if (i >= warmups) {
          nodeTimes.push(pair.node.elapsedMs);
          clearTimes.push(pair.clear.elapsedMs);
        }
      }
      const nodeMedian = median(nodeTimes), clearMedian = median(clearTimes);
      process.stdout.write(JSON.stringify({ ...runtimeInfo, chapterId, expansionCap: maxExpanded,
        expansions: reference.expanded, warmups, runs,
        nodeMedianMs: +nodeMedian.toFixed(3), clearScriptMedianMs: +clearMedian.toFixed(3),
        clearScriptSpeedup: +(nodeMedian / clearMedian).toFixed(3),
        nodeRangeMs: [+Math.min(...nodeTimes).toFixed(3), +Math.max(...nodeTimes).toFixed(3)],
        clearScriptRangeMs: [+Math.min(...clearTimes).toFixed(3), +Math.max(...clearTimes).toFixed(3)] }) + '\n');
    }
  } finally {
    child.stdin.end();
  }
}

main().catch(error => { process.stderr.write(error.stack + '\n'); process.exitCode = 1; });

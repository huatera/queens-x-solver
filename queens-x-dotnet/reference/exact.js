'use strict';
const { performance } = require('node:perf_hooks');
const { score } = require('./search');
// Bounded DFS for fixed-deck lessons. Only a reached original-engine win is a proof.
function searchExact(adapter, root, options = {}) {
  const ms = options.ms ?? 5000, deadline = performance.now() + ms;
  const maxDepth = options.depth ?? 45, nodeLimit = options.nodes ?? 12000;
  const visited = new Map();
  let expanded = 0, failedTransitions = 0, timeout = false;
  function visit(node, path) {
    if (node.state.isLose()) return null;
    if (node.state.isWin()) return { node, path };
    if (path.length >= maxDepth) return null;
    if (performance.now() >= deadline || expanded >= nodeLimit) { timeout = true; return null; }
    const key = adapter.key(node);
    if (visited.has(key) && visited.get(key) <= path.length) return null;
    visited.set(key, path.length);
    const candidates = [];
    for (const action of adapter.actions(node)) {
      if (performance.now() >= deadline || expanded >= nodeLimit) { timeout = true; break; }
      let next;
      try { next = adapter.apply(node, action); }
      catch (error) { if (options.strict) throw error; failedTransitions++; continue; }
      expanded++;
      if (next.state.isLose()) continue;
      if (next.state.isWin()) return { node: next, path: path.concat(action) };
      if (next.state.turn > root.state.turn + (options.turns ?? 4)) continue;
      candidates.push({ node: next, action, value: score(next, root) - (action.kind === 'endTurn' ? 500 : 0) });
    }
    candidates.sort((a, b) => b.value - a.value);
    for (const candidate of candidates) {
      const found = visit(candidate.node, path.concat(candidate.action));
      if (found) return found;
      if (timeout) break;
    }
    return null;
  }
  const result = visit(root, []);
  return { ...(result || { node: root, path: [] }), solved: !!result,
    proof: result ? 'reached-engine-win' : timeout ? 'budget-exhausted' : 'bounded-tree-exhausted',
    expanded, failedTransitions, elapsedMs: Math.round(ms - (deadline - performance.now())) };
}
module.exports = { searchExact };

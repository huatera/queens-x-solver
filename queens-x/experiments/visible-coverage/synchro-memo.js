'use strict';

// Isolated candidate over the frozen v0.2.0 policy. Keep its original scoring
// and prefix limits, but charge repeated calculations to the prefix only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const file = require.resolve('./visible-policy');
const { sources } = require('../../../results/manifest.json');
const raw = fs.readFileSync(file);
assert.equal(createHash('sha256').update(raw).digest('hex'), sources.visiblePolicy);

let source = raw.toString('utf8');
function replaceOnce(before, after) {
  assert.equal(source.split(before).length, 2, 'Expected one frozen insertion point');
  source = source.replace(before, after);
}

replaceOnce('  const answer = action => ({ action, expanded });', `  let reusedEdges = 0;
  const cache = hard && field === 54 ? new Map() : null;
  const faceCodes = cache && new WeakMap();
  if (cache) {
    const codes = new Map();
    for (const c of hand) {
      const face = JSON.stringify([c.n, c.suit, c.option]);
      if (!codes.has(face)) codes.set(face, String.fromCharCode(32 + codes.size));
      faceCodes.set(c, codes.get(face));
    }
  }
  const answer = action => ({ action, expanded: expanded - reusedEdges });`);

replaceOnce(`    if (!depth || !rest.length) return 0;
    let best = 0;`, `    if (!depth || !rest.length) return 0;
    const start = expanded;
    let key;
    if (cache) {
      // The list's order matters to the frozen prefix cap.
      key = String.fromCharCode(depth + (reverse ? 8 : 0)) + faceCodes.get(a);
      for (const c of rest) key += faceCodes.get(c);
      const hit = cache.get(key);
      if (hit && start + hit.edges <= budget) {
        expanded += hit.edges;
        reusedEdges += hit.edges;
        return hit.value;
      }
    }
    let best = 0;`);

replaceOnce(`    return best;
  };
  const candidates`, `    // Do not reuse a score that might have been cut short by the prefix cap.
    if (cache && expanded < budget) cache.set(key, { value: best, edges: expanded - start });
    return best;
  };
  const candidates`);

const loaded = { exports: {} };
new Function('module', source)(loaded);
module.exports = loaded.exports;

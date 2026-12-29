'use strict';

const assert = require('node:assert/strict');
const { createAdapter } = require('../../adapter');
const { stages } = require('../../stages');
const { test } = require('./check');
const base = require('./visible-policy');
const memo = require('./synchro-memo');
const { sources } = require('../../../results/manifest.json');
const archive = new Map(require('../../../results/visible-v0.2.0.json').map(r => [`${r.stage}/${r.seed}`, r]));

const mode = process.argv[2];
assert.ok(['full', 'heldout'].includes(mode), 'Use full or heldout');
const seeds = mode === 'full' ? [1, 2, 3] : Array.from({ length: 64 }, (_, i) => 700001 + i);
const selected = mode === 'full' ? stages : stages.filter(s => /^Ex4-[1-6]$/.test(s.stage));
const { engine } = createAdapter();
assert.equal(engine.sha256, sources.engine);
const shop = engine.md.getAll('skills');
const fields = ['result', 'turn', 'life', 'steps', 'expanded'];

function run(stage, seed, gear, policy) {
  const actions = [];
  const game = test(createAdapter({ seed }), stage.chapter, false, gear, {
    hints: policy.hints,
    recommend(view, guide) {
      const pick = policy.recommend(view, guide);
      actions.push(pick.action);
      return pick;
    }
  }, 120000);
  return { game, actions };
}

for (const seed of seeds) for (const stage of selected) {
  const key = `${stage.stage}/${seed}`;
  const gear = stage.equipment.map(name => shop.find(s => s['name-zh_cn'] === name && s.price != null).id);
  const before = seed % 2 ? run(stage, seed, gear, base) : null;
  const b = run(stage, seed, gear, memo);
  const a = before ?? run(stage, seed, gear, base);
  const original = archive.get(key);
  if (original) for (const field of fields) assert.equal(a.game[field], original[field], `${key}/${field}`);
  assert.equal(a.game.startHash, b.game.startHash, key);
  const shared = Math.min(a.game.steps, b.game.steps);
  assert.deepEqual(b.actions.slice(0, shared), a.actions.slice(0, shared), key);
  assert.ok(b.game.steps >= a.game.steps, key);
  if (a.game.result !== 'EXPANSION_LIMIT') assert.equal(b.game.result, a.game.result, key);
  console.log(JSON.stringify({ stage: stage.stage, seed, equipment: stage.equipment, baseline: a.game, candidate: b.game }));
}

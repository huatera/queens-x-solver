'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { fairRunManifest } = require('./live');
const { nextGame, stages, earlyStages, trialFieldEffect } = require('./tools/live-pokatoro-pair');

const args = {
  chapterId: 1404,
  worlds: 16,
  seed: 0x51a770,
  maxAttempts: 3,
  maxActions: 160,
  budget: 300000,
  delay: 0,
  freshStart: false
};
const manifest = fairRunManifest(args);
assert.equal(manifest.type, 'run-start');
assert.equal(manifest.policy, 'public-observation supported-field-effect belief adviser');
assert.equal(manifest.chapterId, args.chapterId);
assert.equal(manifest.worlds, args.worlds);
assert.equal(manifest.seed, args.seed);
assert.equal(manifest.maxAttempts, args.maxAttempts);
assert.equal(manifest.maxActions, args.maxActions);
assert.equal(manifest.budgetMs, args.budget);
assert.equal(manifest.delayMs, args.delay);
assert.equal(manifest.freshStart, false);
assert.equal(manifest.allowFocus, true);
assert.equal(fairRunManifest({ ...args, allowFocus: false }).allowFocus, false);
assert.equal(manifest.immediateViolationVeto, true);
assert.equal(manifest.missedStopVeto, true);
assert.equal(manifest.fe151ObjectiveFirst, false);
assert.equal(manifest.fe151MarginFirst, false);
assert.equal(manifest.fe151Horizon, 6);
assert.equal(manifest.fe151LifeSlack, 0);
assert.equal(manifest.fe151SequenceSearch, false);
assert.equal(manifest.fe151SequenceDepth, 12);
assert.equal(manifest.fe151SequenceBeam, 2);
assert.equal(manifest.fe151SequenceBudget, 2048);
assert.equal(manifest.fe151PositiveMarginVeto, false);
assert.match(manifest.posterior, /public history is incomplete/);
assert.deepEqual(Object.keys(manifest.sourceSha256).sort(),
  ['adapter', 'adviser', 'bridge', 'bundle', 'engine', 'live'].sort());
for (const name of Object.keys(manifest.sourceSha256)) {
  assert.match(manifest.sourceSha256[name], /^[0-9a-f]{64}$/);
}

const readAndHash = relative => crypto.createHash('sha256')
  .update(fs.readFileSync(path.join(__dirname, relative))).digest('hex');
assert.equal(manifest.sourceSha256.adviser, readAndHash('belief-adviser.js'));
assert.equal(manifest.sourceSha256.bridge, readAndHash('bridge.js'));
assert.equal(manifest.sourceSha256.engine, readAndHash('engine.js'));
if (fs.existsSync(path.join(__dirname, 'data/public-baseline-1f3ba22f3b14/belief-adviser.js'))) {
  const archived = fairRunManifest({ ...args, benchmarkBaseline: true });
  for (const [key, file] of [['adviser', 'belief-adviser.js'], ['adapter', 'adapter.js']]) {
    assert.equal(archived.sourceSha256[key], readAndHash('data/public-baseline-1f3ba22f3b14/' + file));
  }
  assert.equal(archived.sourceSha256.engine, manifest.sourceSha256.engine);
}
const fe151Manifest = fairRunManifest({ ...args, chapterId: 1503 });
assert.match(fe151Manifest.posterior, /visible FE151 enemy hand/);
const freshManifest = fairRunManifest({ ...args, chapterId: 1503, freshStart: true });
assert.equal(freshManifest.freshStart, true);
const fe151CandidateManifest = fairRunManifest({
  ...args, chapterId: 1503, fe151ObjectiveFirst: true, fe151Horizon: 12, fe151LifeSlack: 12
});
assert.equal(fe151CandidateManifest.fe151ObjectiveFirst, true);
assert.equal(fe151CandidateManifest.fe151Horizon, 12);
assert.equal(fe151CandidateManifest.fe151LifeSlack, 12);
const fe151MarginManifest = fairRunManifest({
  ...args, chapterId: 1503, fe151MarginFirst: true, fe151Horizon: 12, fe151LifeSlack: 12
});
assert.equal(fe151MarginManifest.fe151MarginFirst, true);
const fe151SequenceManifest = fairRunManifest({
  ...args, chapterId: 1503, fe151MarginFirst: true, fe151Horizon: 12,
  fe151LifeSlack: 12, fe151SequenceSearch: true, fe151SequenceDepth: 12,
  fe151SequenceBeam: 2, fe151SequenceBudget: 2048, fe151PositiveMarginVeto: true
});
assert.equal(fe151SequenceManifest.fe151SequenceSearch, true);
assert.equal(fe151SequenceManifest.fe151PositiveMarginVeto, true);
assert.equal(fe151SequenceManifest.posterior,
  'visible FE151 enemy hand; hidden deck/discard partition is uniform; enemy-hand selection bias and prior draws are not conditioned');

function checkSchedule(chapters, history = []) {
  const wins = history.filter(row => row.result === 'WIN').length;
  const retries = history.length - new Set(history.map(row => row.chapterId)).size;
  assert.ok(retries <= 8, 'Retries must be shared across chapters');
  const next = nextGame(history, chapters);
  if (!next) {
    assert.ok(wins === 2 || (retries === 8 && history.at(-1).result === 'LOSE'));
    return;
  }
  assert.ok(wins < 2);
  assert.equal(next.chapterId, chapters[wins]);
  assert.equal(next.retries, retries + Number(history.at(-1)?.chapterId === next.chapterId));
  for (const result of ['WIN', 'LOSE']) checkSchedule(chapters, [...history, { ...next, result }]);
}
assert.deepEqual(stages, [1505, 1506]);
assert.deepEqual(earlyStages, [1503, 1504]);
checkSchedule(stages);
checkSchedule(earlyStages);
for (let n = 1; n <= 6; n++) {
  assert.equal(trialFieldEffect(1400 + n), 14);
  assert.equal(trialFieldEffect(1500 + n), n < 3 ? 15 : 151);
}
for (const id of [1400, 1401.5, 1407, 1507, 11401, 11501]) {
  assert.throws(() => trialFieldEffect(id), /Unsupported live trial/);
}

console.log(JSON.stringify({
  passed: true,
  sourceHashes: Object.keys(manifest.sourceSha256).length,
  checks: ['public policy and parameters recorded', 'fresh-start mode recorded',
    'FE151 baseline and candidate parameters recorded',
    'core source hashes match current files', 'shared retry limit across both live chapters']
}, null, 2));

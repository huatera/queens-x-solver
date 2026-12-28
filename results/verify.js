'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const manifest = require('./manifest.json');
const {compare, totals} = require('../queens-x/experiments/visible-coverage/magic-ex25-compare');
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const fields = ['result', 'steps', 'expanded', 'ms', 'cpuMs', 'turn', 'life'];
const keys = ['base', 'flame'];
const header = ['seed', 'openingSHA256', ...keys.flatMap(k => fields.map(f => `${k}_${f}`))];

function readPairs() {
  const bytes = fs.readFileSync(path.join(__dirname, 'ex2-6.csv'));
  assert.equal(sha(bytes), manifest.csvSHA256, 'CSV contents differ from the published sample');
  const [columns,...lines] = bytes.toString('utf8').trimEnd().split('\n');
  assert.equal(columns, header.join(','));
  const expected = manifest.batches.flatMap(b => Array.from({length:b.count}, (_,i) => b.first+i));
  assert.equal(lines.length, expected.length);
  return lines.map((line, index) => {
    const parts = line.split(',');
    assert.equal(parts.length, header.length);
    const seed = Number(parts.shift()), opening = parts.shift(), games = {};
    assert.equal(seed, expected[index], `seed at line ${index+2}`);
    assert.match(opening, /^[a-f0-9]{64}$/);
    for (const key of keys) {
      const g = games[key] = {};
      for (const field of fields) {
        const value = parts.shift();
        if (field === 'result') g[field] = value;
        else {
          assert.match(value, /^-?\d+$/);
          g[field] = Number(value);
          assert.ok(field === 'life' || g[field] >= 0);
        }
      }
      assert.ok(g.steps <= manifest.maxActions && g.expanded <= manifest.maxExpanded);
      if (g.result === 'LIMIT') assert.equal(g.steps, manifest.maxActions);
    }
    return {seed, opening, games};
  });
}

function summarize(rows) {
  const diff = compare(rows, 'base', 'flame');
  console.table(keys.map(arm => {
    const t = totals(rows, arm);
    return {arm, winRate:(100*t.wins/rows.length).toFixed(2)+'%', ...t};
  }));
  console.log({pairs:rows.length, gains:diff.gains.length, regressions:diff.regressions.length,
    net:diff.net, percentagePoints:Number((100*diff.net/rows.length).toFixed(2))});
  return diff;
}

function verifyLiveSummary() {
  const games = require('./hard-games.json');
  const attempts = new Map(), cleared = new Set();
  for (const g of games) {
    assert.ok(['win','lose'].includes(g.result));
    assert.ok(!cleared.has(g.stage));
    assert.equal(g.attempt, (attempts.get(g.stage) || 0) + 1);
    attempts.set(g.stage, g.attempt);
    assert.equal(new Set(g.equipment).size, 4);
    assert.match(g.equipment[0], /^透视眼镜·[技命]$/);
    assert.equal(g.equipment.filter(x => x.startsWith('透视眼镜')).length, 1);
    if (g.result === 'win') cleared.add(g.stage);
  }
  const live = {games:games.length, cleared:cleared.size,
    firstWins:[...attempts.values()].filter(n => n === 1).length, retries:games.length-attempts.size,
    versions:new Set(games.map(g=>g.policy)).size};
  assert.deepEqual(live,{games:80,cleared:73,firstWins:67,retries:7,versions:18});
  console.log('Hard mode, historical live runs',live);
}

if (require.main === module) {
  require('./report')();
  verifyLiveSummary();
  const rows = readPairs();
  const d = summarize(rows);
  assert.deepEqual([rows.length,d.baseWins,d.trialWins,d.gains.length,d.regressions.length], [3072,2009,2332,766,443]);
}
module.exports = { readPairs, summarize };

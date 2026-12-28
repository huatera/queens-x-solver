'use strict';

const assert = require('node:assert/strict');

function compare(rows, base, trial) {
  const gains = [], regressions = [];
  const seen = new Set();
  let baseWins = 0, trialWins = 0;
  for (const {seed, games} of rows) {
    assert.ok(!seen.has(seed), `Duplicate seed ${seed}`);
    seen.add(seed);
    const [before, after] = [base, trial].map(key => {
      const r = games[key].result;
      assert.ok(['WIN', 'LOSE', 'LIMIT', 'EXPANSION_LIMIT'].includes(r));
      return r === 'WIN';
    });
    baseWins += Number(before);
    trialWins += Number(after);
    if (after && !before) gains.push(seed);
    if (before && !after) regressions.push(seed);
  }
  const net = trialWins - baseWins;
  assert.equal(gains.length - regressions.length, net);
  return {baseWins, trialWins, gains, regressions, net};
}

function totals(rows, key) {
  const games = rows.map(row => row.games[key]);
  const count = result => games.filter(g => g.result === result).length;
  const sum = field => games.reduce((n,g) => n + g[field], 0);
  return {wins:count('WIN'), losses:count('LOSE'), stepLimit:count('LIMIT'),
    expansionLimit:count('EXPANSION_LIMIT'), expanded:sum('expanded'),
    steps:sum('steps'), ms:sum('ms'), cpuMs:sum('cpuMs')};
}

module.exports = {compare, totals};

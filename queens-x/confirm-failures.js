'use strict';

// Serial re-run of the games a SHARDED sweep reported as failures.
//
// RULE THIS ENFORCES (learned the hard way, twice): a sharded parallel sweep may PROPOSE a
// failure, but only a serial re-run confirms one. The search is wall-clock bound, so three
// workers on an 8-core box turn slow wins into LOSE/TIMEOUT. In this very run, 4 of 30
// "failures" won serially (1106#2, 1106#6, 5205#1, 1503#2), which would have inflated the
// failure count by 13%.
//
// Usage: node queens-x/confirm-failures.js <shard-dir> [--life 50] [--skills a,b,c,d]
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('./adapter');
const { play } = require('./cli');

const OPTS = { budget: 90000, ms: 45000, maxTurns: 40, maxActions: 600,
  maxExpanded: 4000, baseCap: 400 };

function parse(argv) {
  const flags = { dir: argv[0], life: 50, skills: require('./loadouts').SAVE };
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--life') flags.life = Number(argv[++i]);
    else if (argv[i] === '--skills') flags.skills = argv[++i].split(',').filter(Boolean).map(Number);
  }
  if (!flags.dir) throw new Error('usage: node queens-x/confirm-failures.js <shard-dir>');
  return flags;
}

function failuresFrom(dir, skills) {
  const files = fs.readdirSync(dir).filter(name => name.endsWith('.json'));
  const rows = [];
  for (const file of files) {
    const payload = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    for (const row of payload.rows || []) {
      const won = row.won === true || row.status === 'WIN';
      if (!won) rows.push({ chapterId: row.chapterId, seed: row.seed, status: row.status });
    }
  }
  // Dedupe: the same game can appear in two shard files if a run was restarted.
  const seen = new Set();
  return rows.filter(row => {
    const key = `${row.chapterId}#${row.seed}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function confirm(dir, flags) {
  const proposed = failuresFrom(dir, flags.skills);
  const results = [];
  for (const { chapterId, seed, status } of proposed) {
    const adapter = createAdapter({ life: flags.life, skills: flags.skills, seed });
    const started = Date.now();
    const result = play(adapter, chapterId, { life: flags.life, skills: flags.skills, seed, ...OPTS });
    const final = result.final || {};
    results.push({
      chapterId, seed, sweepStatus: status, serialStatus: result.status,
      turn: final.turn, life: final.life,
      objectives: (final.conds || []).map(c => `${c.count}/${c.maxCount}`).join(' '),
      elapsedMs: Date.now() - started,
      // A serial WIN means the sweep's failure was a contention artifact, not a real loss.
      wasFalseAlarm: result.status === 'WIN'
    });
    process.stderr.write(`\r${results.length}/${proposed.length} ${chapterId}#${seed} ` +
      `${status} -> ${result.status}   `);
  }
  process.stderr.write('\n');
  const confirmed = results.filter(r => r.serialStatus !== 'WIN');
  return {
    proposedBySweep: proposed.length,
    confirmedFailures: confirmed.length,
    falseAlarms: results.filter(r => r.wasFalseAlarm).length,
    // A TIMEOUT is not a loss; it means the serial run also ran out of clock.
    lossVsTimeout: {
      LOSE: confirmed.filter(r => r.serialStatus === 'LOSE').length,
      TIMEOUT: confirmed.filter(r => r.serialStatus === 'TIMEOUT').length
    },
    note: 'serial re-run at the certified budget; a sweep that reports these as failures is ' +
      'measuring CPU contention when the host is oversubscribed',
    results
  };
}

function main(argv = process.argv.slice(2)) {
  const flags = parse(argv);
  const report = confirm(flags.dir, flags);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.stderr.write(`${report.confirmedFailures} of ${report.proposedBySweep} confirmed ` +
    `(${report.falseAlarms} false alarms; ${report.lossVsTimeout.LOSE} LOSE, ` +
    `${report.lossVsTimeout.TIMEOUT} TIMEOUT)\n`);
}

module.exports = { confirm, failuresFrom, OPTS };
if (require.main === module) main();

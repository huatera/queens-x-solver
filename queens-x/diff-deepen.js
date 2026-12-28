'use strict';

// Diff two sharded audit-deepen.js runs game-by-game, and report the two numbers that
// decide whether a bigger expansion cap is acceptable:
//   flips        losses that become wins  (the benefit)
//   regressions  wins that stop winning   (the cost)
//
// A budget change that flips 8 up and 1 down is a TIE at best, not an improvement. The
// default budget may only be raised when the diff is clean: flips > 0, regressions == 0.
const fs = require('node:fs');
const path = require('node:path');

function load(dir, pattern) {
  const rows = [];
  for (const file of fs.readdirSync(dir)) {
    if (!pattern.test(file)) continue;
    const text = fs.readFileSync(path.join(dir, file), 'utf8');
    if (!text.trim()) continue;                     // a shard still being written
    rows.push(...JSON.parse(text).rows);
  }
  return rows;
}

function counts(rows) {
  const out = {};
  for (const row of rows) out[row.status] = (out[row.status] || 0) + 1;
  return out;
}

function diff(dirA, reA, dirB, reB) {
  const a = load(dirA, reA), b = load(dirB, reB);
  const A = new Map(a.map(row => [`${row.chapterId}#${row.seed}`, row]));
  const B = new Map(b.map(row => [`${row.chapterId}#${row.seed}`, row]));
  const flips = [], regressions = [], bothLose = [];
  for (const [key, before] of A) {
    const after = B.get(key);
    if (!after) continue;
    if (before.status !== 'WIN' && after.status === 'WIN') flips.push(key);
    else if (before.status === 'WIN' && after.status !== 'WIN') regressions.push(`${key}:${after.status}`);
    else if (before.status !== 'WIN' && after.status !== 'WIN') bothLose.push(key);
  }
  return {
    a: { games: a.length, counts: counts(a), ms: a.reduce((n, r) => n + (r.elapsedMs || 0), 0) },
    b: { games: b.length, counts: counts(b), ms: b.reduce((n, r) => n + (r.elapsedMs || 0), 0) },
    flips, regressions, bothLose,
    verdict: a.length !== b.length ? 'INCOMPLETE'
      : regressions.length ? 'REGRESSIONS' : flips.length ? 'CLEAN GAIN' : 'NO CHANGE'
  };
}

module.exports = { load, diff, counts };
if (require.main === module) {
  const [dirA, reA, dirB, reB] = process.argv.slice(2);
  if (!dirA || !dirB) {
    console.log('node queens-x/diff-deepen.js <dirA> <fileRegexA> <dirB> <fileRegexB>');
    process.exitCode = 2;
  } else {
    const result = diff(dirA, new RegExp(reA || '.*'), dirB, new RegExp(reB || '.*'));
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    if (result.verdict !== 'CLEAN GAIN' && result.verdict !== 'NO CHANGE') process.exitCode = 1;
  }
}

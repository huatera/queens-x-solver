'use strict';

// Does the certifier SEPARATE setup from gamble? Two groups, measured the same way.
//
// WHY THIS EXISTS
// `certify.js` decides whether a deep, unsolved candidate is worth adopting, and the whole
// argument depends on one empirical claim: it says WIN when a real winning line exists, and
// UNKNOWN when the candidate is just a high-scoring dead end. If it said WIN for both, the
// cap-4000 regressions would come straight back. If it said UNKNOWN for both, the guard would
// have no upside and the +16 wins would be impossible.
//
// So this pins both directions on the games where the two groups are known:
//   GAINS   the 8 games cap 4000 legitimately wins   -> certification must succeed
//   LOSSES  the 13 games cap 4000 wrongly loses      -> certification must NOT succeed
// A mis-certified LOSSES entry is a hard failure: it would mean adopting a gamble.
const { createAdapter } = require('./adapter');
const { search } = require('./search');
const { certify } = require('./certify');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };
const SEARCH = { ms: 45000, beam: 10, depth: 28, turns: 2, maxExpanded: 4000 };

// The 8 legitimate cap-4000 wins and the 13 unjustified cap-4000 losses, from the 267-game
// real-save sweep (`data/deepen` vs `data/deepen4`).
const GAINS = ['1505#1', '3101#1', '5102#3', '5104#3', '5202#3', '1502#2', '1506#2', '5401#2'];
const LOSSES = ['3201#1', '5506#1', '5202#2', '5504#2', '5506#2', '1503#3', '5504#3',
  '1506#1', '1206#2', '1406#2', '1504#2', '1406#3', '1506#3'];

// Walk to the end of the first plan the cap-4000 policy proposes, then certify from there.
// The first plan is exactly the "setup candidate" under test: adopting it is only safe if a
// winning line exists past it.
function probe(pair, options = {}) {
  const [chapterId, seed] = pair.split('#').map(Number);
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  const first = search(adapter, node, SEARCH);
  if (first.solved) {
    return { pair, kind: 'WIN_CERTIFIED', reason: 'first-plan-already-solved',
      proposalLen: first.path.length, suffixLen: 0, searches: 1 };
  }
  if (!first.path.length) return { pair, kind: 'UNKNOWN', reason: 'empty-first-plan', searches: 0 };
  for (const action of first.path) {
    const before = adapter.key(node);
    const next = adapter.apply(node, action);
    if (!next || adapter.key(next) === before) break;
    node = next;
  }
  if (node.state.isGameEnd()) {
    return { pair, kind: node.state.isWin() ? 'WIN_CERTIFIED' : 'LOSS_PROVED',
      reason: 'plan-ended-game', proposalLen: first.path.length, suffixLen: 0, searches: 1 };
  }
  const started = Date.now();
  const verdict = certify(adapter, node, { ms: options.ms ?? 30000,
    maxSearches: options.maxSearches ?? 12 });
  return { pair, kind: verdict.kind, reason: verdict.reason,
    proposalLen: first.path.length, suffixLen: verdict.suffix.length,
    searches: verdict.searches.length,
    expanded: verdict.searches.reduce((n, s) => n + s.expanded, 0),
    elapsedMs: Date.now() - started };
}

function main(argv = process.argv.slice(2)) {
  const rows = [];
  for (const [group, pairs] of [['gains', GAINS], ['losses', LOSSES]]) {
    for (const pair of pairs) {
      const row = { group, ...probe(pair) };
      rows.push(row);
      process.stderr.write(`\r${group} ${pair} ${row.kind} ${row.reason}   `);
    }
    process.stderr.write('\n');
  }
  const certifiedGains = rows.filter(r => r.group === 'gains' && r.kind === 'WIN_CERTIFIED');
  const certifiedLosses = rows.filter(r => r.group === 'losses' && r.kind === 'WIN_CERTIFIED');
  process.stdout.write(JSON.stringify({
    // The separation: gains SHOULD certify, losses MUST NOT.
    gainsCertified: certifiedGains.length, gainsTotal: GAINS.length,
    lossesCertified: certifiedLosses.length, lossesTotal: LOSSES.length,
    // A non-empty list here means the certifier adopted a gamble: the cap-4000 regressions
    // would return. Kept as the primary failure signal.
    misCertified: certifiedLosses.map(r => r.pair),
    rows
  }, null, 2) + '\n');
  if (certifiedLosses.length) process.exitCode = 1;
}

module.exports = { probe, GAINS, LOSSES };
if (require.main === module) main();

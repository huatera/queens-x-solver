'use strict';

// Pins the certifier's SEPARATION property and its safety rule (UNKNOWN never adopts).
//
// WHY THIS EXISTS
// `certify.js` is the only thing standing between "extra budget may adopt a deep candidate"
// and the 13 regressions that the freeze guard removed. It works only because it can tell a
// real winning line from a high-scoring dead end, and because it refuses to adopt anything it
// could not prove. Both halves are pinned here:
//
//   1. a genuine setup candidate must certify (8/8 on the known cap-4000 gains)
//   2. a gamble must NOT certify (0/13 on the known cap-4000 losses)
//   3. `UNKNOWN` must leave the base plan alone -- the failure mode that would silently
//      reintroduce regressions is "treat unknown as gamble/adopt", so it is asserted directly
//   4. a certificate must be REPLAYABLE: applying it through the engine must reach isWin()
//
// Point 4 matters because the adopted plan is `proposal.path + suffix`, executed by play() in
// the real game. If the suffix were recorded against a different state than the one the real
// game reaches, the game would diverge and the "verified" win would be a fiction.
const assert = require('node:assert');
const { createAdapter } = require('./adapter');
const { search } = require('./search');
const { certify } = require('./certify');
const { probe } = require('./probe-certify-separation');

const CONFIG = { life: 50, skills: require('./loadouts').SAVE };
const SEARCH = { ms: 45000, beam: 10, depth: 28, turns: 2, maxExpanded: 4000 };

// --- 1/2. Separation: a known gain certifies, a known loss does not --------------------
{
  const gain = probe('3101#1');
  assert.strictEqual(gain.kind, 'WIN_CERTIFIED',
    `3101#1 is a known legitimate cap-4000 gain and must certify (got ${gain.kind}/${gain.reason})`);
  const loss = probe('3201#1');
  assert.strictEqual(loss.kind, 'UNKNOWN',
    `3201#1 is a known cap-4000 regression (a gamble); certifying it would restore that ` +
    `regression (got ${loss.kind}/${loss.reason})`);
}

// --- 3. A certificate replays through the engine to a real win ------------------------
// The adopted plan is prefix+suffix applied by play(); so the concatenation must actually
// finish the game. Tested by rebuilding it here exactly as cli.js does.
{
  const [chapterId, seed] = [3101, 1];
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  const first = search(adapter, node, SEARCH);
  assert.ok(!first.solved, 'fixture drift: 3101#1 first plan should not be solved');
  const prefix = first.path.slice();
  for (const action of prefix) {
    const before = adapter.key(node);
    const next = adapter.apply(node, action);
    if (!next || adapter.key(next) === before) break;
    node = next;
  }
  const verdict = certify(adapter, node, { ms: 30000, maxSearches: 12 });
  assert.strictEqual(verdict.kind, 'WIN_CERTIFIED');

  // Replay prefix + suffix from the ROOT, as the real game would.
  let replay = adapter.initial(chapterId, { ...CONFIG, seed });
  for (const action of prefix.concat(verdict.suffix)) {
    if (replay.state.isGameEnd()) break;
    const before = adapter.key(replay);
    const next = adapter.apply(replay, action);
    assert.ok(next && adapter.key(next) !== before, 'certificate action was not applicable');
    replay = next;
  }
  assert.ok(replay.state.isWin(),
    'the certified prefix+suffix must reach a real win when replayed through the engine; ' +
    'otherwise the certificate describes a state the game never reaches');
}

// --- 4. UNKNOWN must not be treated as a licence to adopt ----------------------------
// The rule is enforced by cli.js (`only WIN_CERTIFIED adopts`), so this asserts the contract
// the caller depends on: a failed certification still returns a well-formed verdict whose
// kind is not a win, so no caller can mistake it for approval.
{
  const [chapterId, seed] = [3201, 1];
  const adapter = createAdapter({ ...CONFIG, seed });
  let node = adapter.initial(chapterId, { ...CONFIG, seed });
  const first = search(adapter, node, SEARCH);
  for (const action of first.path) {
    const before = adapter.key(node);
    const next = adapter.apply(node, action);
    if (!next || adapter.key(next) === before) break;
    node = next;
  }
  // A deliberately tiny budget: it cannot finish the line, so the verdict must be UNKNOWN
  // and must still report WHY (so a failure is diagnosable, not just "no gain").
  const verdict = certify(adapter, node, { ms: 1, maxSearches: 12 });
  assert.notStrictEqual(verdict.kind, 'WIN_CERTIFIED',
    'a 1ms budget cannot certify anything; if it can, the budget check is not wired');
  assert.ok(typeof verdict.reason === 'string' && verdict.reason.length > 0,
    'a non-certifying verdict must carry a reason (budget / policy / dead clone)');
}

console.log('test-certify: separation holds (gain certifies, gamble does not), certificate replays, unknown never adopts');

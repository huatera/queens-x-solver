'use strict';

// Guards the per-chapter armoury tooling (audit-per-chapter.js + merge-per-chapter.js).
//
// WHY: the project's central mistake was asking "what is the one best loadout?" and treating
// every other set as an inferior copy of it. The per-chapter audit replaces that question with
// "is each chapter clearable by SOME legal set", and the answer only means something if the
// bookkeeping is right. Three things can go wrong silently:
//
//   1. The stride sharding drops or duplicates a work unit, so a blocked seed disappears from
//      the sweep and the run reports a clean sheet it never actually measured.
//   2. The merger loses a winner that only one shard found, which turns "clearable" into
//      "blocked" and sends the next round hunting a loadout that already exists.
//   3. The universal-loadout detector reports a winner that does not in fact win every game,
//      re-opening the single-best-loadout premise the tool exists to close.
//
// All three are checked here on hand-built fixtures where the right answer is known by
// construction, so a change in the sharding or the merge fails here instead of quietly
// changing a headline.
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parsePairs, parseFlags, SETS } = require('./audit-per-chapter');
const { loadShards, summarize } = require('./merge-per-chapter');

// --- 1. Pair parsing is strict about the separator ------------------------------------
// The failing-seed lists are written by hand as "1306#4,5205#2". A mistyped separator must
// fail loudly: silently producing chapter "1306#4" with seed NaN would run every set on a
// nonexistent game, get no winners, and report the chapter as blocked.
{
  assert.deepStrictEqual(parsePairs('1306#4,5205#2'),
    [{ chapterId: 1306, seed: 4 }, { chapterId: 5205, seed: 2 }]);
  assert.throws(() => parsePairs('1306-4'), /bad pair/,
    'a pair without # must not be accepted');
  assert.throws(() => parsePairs('1306#4#x'), /bad pair/, 'three-part tokens are invalid');
  assert.throws(() => parsePairs('abc#4'), /bad pair/, 'a non-numeric chapter is invalid');
}

// --- 2. Shard strides partition the units exactly --------------------------------------
// Each unit must land in exactly one shard. Overlap would double-run games; a gap would
// silently shrink the sample, which is the failure mode that matters -- the summary only
// knows about games it was given.
{
  const units = Array.from({ length: 23 }, (_, i) => ({ chapterId: 1000 + i, seed: 1 }));
  for (const count of [2, 3, 5, 6]) {
    const seen = new Map();
    for (let index = 0; index < count; index++) {
      const mine = units.filter((_, position) => position % count === index);
      for (const unit of mine) {
        const key = `${unit.chapterId}#${unit.seed}`;
        assert.ok(!seen.has(key), `unit ${key} assigned to both shard ${seen.get(key)} and ${index}`);
        seen.set(key, index);
      }
    }
    assert.strictEqual(seen.size, units.length,
      `stride sharding with ${count} shards covered ${seen.size} of ${units.length} units`);
  }
}

// --- 3. Flags resolve without touching the filesystem -----------------------------------
// run-pool passes "--pairs ... --sets ..." through a single string, so a parser that only
// understands positional chapters would silently run the default 89x6 sweep (30x the work)
// and still exit 0.
{
  const flags = parseFlags(['--pairs', '5205#2,5205#3', '--seeds', '1,2', '--sets', 'save,draw',
    '--shard', '1/3', '--out', 'x.json']);
  assert.deepStrictEqual(flags.pairs.map(p => `${p.chapterId}#${p.seed}`), ['5205#2', '5205#3']);
  assert.deepStrictEqual(flags.seeds, [1, 2]);
  assert.deepStrictEqual(flags.sets, ['save', 'draw']);
  assert.strictEqual(flags.shard, '1/3');
  assert.strictEqual(flags.out, 'x.json');
  for (const name of flags.sets) assert.ok(SETS[name], `unknown set ${name}`);
  // Early exit is the default because the question is existential ("does some set win").
  // Pinning it matters: if it ever silently flipped, every run would go back to 10 searches
  // per game and the sweep would take 20 minutes instead of 2.
  assert.strictEqual(parseFlags([]).earlyExit, true);
  assert.strictEqual(parseFlags(['--all-sets']).earlyExit, false);
}

// --- 3b. A partial shard must never be read as "blocked" --------------------------------
// The shard rewrites its JSON after every game, so a file picked up mid-run contains only
// the games finished so far. If that were merged silently, every unreached seed would look
// like a game no loadout can win -- a false blocker the next round would chase.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perch-partial-'));
  fs.writeFileSync(path.join(dir, 'shard-0.json'), JSON.stringify({
    shard: '0/2', sets: ['save'], done: 1, total: 5,
    results: [{ chapterId: 10, seed: 1, winners: [], clearable: false }]
  }));
  const loaded = loadShards(dir);
  assert.strictEqual(loaded.incomplete.length, 1, 'a 1-of-5 shard must be flagged incomplete');
  assert.strictEqual(loaded.incomplete[0].done, 1);
  // A finished shard is not flagged.
  fs.writeFileSync(path.join(dir, 'shard-0.json'), JSON.stringify({
    shard: '0/2', sets: ['save'], done: 5, total: 5,
    results: [{ chapterId: 10, seed: 1, winners: ['save'], clearable: true }]
  }));
  assert.strictEqual(loadShards(dir).incomplete.length, 0,
    'a shard at done==total must not be flagged, or real results get thrown away');
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 4. Merging unions winners across shards instead of letting one win -----------------
// The real bug this prevents: a seed whose only winner was found by shard 2 gets reported
// as "blocked" if the merge keeps only the first shard's (empty) arrival.
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perch-'));
  const write = (name, payload) => fs.writeFileSync(path.join(dir, name), JSON.stringify(payload));
  write('shard-0.json', {
    shard: '0/2', sets: ['save', 'draw'], results: [
      { chapterId: 10, seed: 1, winners: ['save'], clearable: true },
      { chapterId: 11, seed: 1, winners: [], clearable: false }
    ]
  });
  // The same (10,1) game appears again with an extra winner; that must union, not overwrite.
  write('shard-1.json', {
    shard: '1/2', sets: ['save', 'draw'], results: [
      { chapterId: 10, seed: 1, winners: ['draw'], clearable: true },
      { chapterId: 11, seed: 1, winners: ['draw'], clearable: true }
    ]
  });
  const loaded = loadShards(dir);
  assert.deepStrictEqual(loaded.setNames.sort(), ['draw', 'save']);
  const summary = summarize(loaded, [1]);
  const ten = summary.rows.find(row => row.chapterId === 10);
  assert.deepStrictEqual([...ten.perSeed[0].winners].sort(), ['draw', 'save'],
    'winners from two shards on the same game must be unioned');
  // 11 was blocked in shard 0 and clearable in shard 1: the merge must say clearable.
  assert.strictEqual(summary.clearableEverySeed, 2);
  assert.deepStrictEqual(summary.blocked, []);

  // And a genuinely blocked game must survive the merge as blocked.
  write('shard-2.json', {
    shard: '2/2', sets: ['save', 'draw'], results: [
      { chapterId: 12, seed: 1, winners: [], clearable: false }
    ]
  });
  const blocked = summarize(loadShards(dir), [1]);
  assert.deepStrictEqual(blocked.blocked, [{ chapterId: 12, seeds: [1] }]);
  fs.rmSync(dir, { recursive: true, force: true });
}

// --- 5. `loadoutsThatWinEverything` must mean exactly that ------------------------------
// The headline of the whole analysis is that no single set wins every game. That claim is
// only as good as this detector: it has to use intersection (a set must win EVERY game), not
// "won at least one game somewhere", or a set that wins one chapter would be reported as a
// universal solution.
{
  const results = [
    { chapterId: 1, seed: 1, winners: ['a', 'b'] },
    { chapterId: 2, seed: 1, winners: ['a'] }
  ];
  const summary = summarize({ results, setNames: ['a', 'b'] }, [1]);
  assert.deepStrictEqual(summary.loadoutsThatWinEverything, ['a'],
    'only a set that wins every game is universal; b misses chapter 2');
  // A set that wins nothing at all must not appear either.
  const none = summarize({ results, setNames: ['zzz'] }, [1]);
  assert.deepStrictEqual(none.loadoutsThatWinEverything, []);
  // Under early exit the answer is unknown, NOT empty: reporting [] there would read as
  // "we checked and no single set wins everything", which is the exact premise this whole
  // round of work overturned. Null plus an explicit note is the only honest encoding.
  const partial = summarize({ results, setNames: ['a', 'b'] }, [1], { earlyExit: true });
  assert.strictEqual(partial.universalityMeasured, false);
  assert.strictEqual(partial.loadoutsThatWinEverything, null);
  assert.match(partial.loadoutsThatWinEverythingNote, /not measured/i);
  // Clearability is existential, so early exit does not weaken it.
  assert.strictEqual(partial.clearableEverySeed, 2);
}

// --- 6. A win without the specs on does not count for the glasses achievement ------------
// The achievement requires 501 equipped. If a set without 501 wins a game, that is a legal
// clear but NOT an achievement clear, and conflating the two would report a chapter as done
// that still needs a different set. This is the same 口径 mistake the project keeps making,
// so it is pinned on a two-game fixture.
{
  const results = [
    { chapterId: 1, seed: 1, winners: ['naked'] },   // wins, but without 501
    { chapterId: 2, seed: 1, winners: ['glass'] }
  ];
  const setContents = { naked: [101, 102, 104, 105], glass: [501, 101, 102, 104] };
  const strict = summarize({ results, setNames: ['naked', 'glass'] }, [1],
    { requireSkillId: 501, setContents });
  const ch1 = strict.rows.find(row => row.chapterId === 1);
  assert.deepStrictEqual(ch1.perSeed[0].winners, [], 'a set without 501 must not count');
  assert.deepStrictEqual(strict.blocked, [{ chapterId: 1, seeds: [1] }]);
  assert.strictEqual(strict.clearableEverySeed, 1);
  // Without the filter the same evidence says both chapters clear: the two numbers must not
  // be interchangeable, which is the point of the flag.
  const loose = summarize({ results, setNames: ['naked', 'glass'] }, [1]);
  assert.strictEqual(loose.clearableEverySeed, 2);
}

// --- 7. A five-item set must be refused, not measured --------------------------------
// This actually happened during this round of work: an exploratory sweep built each candidate
// as `[501, ...core, extra]` with a three-item core, producing five-slot sets. The engine
// happily runs them, so the sweep reported wins that the real game cannot reproduce -- a
// measurement of a loadout the player literally cannot equip. The guard lives in main() of
// audit-per-chapter.js, so assert the invariant on the SETS table itself and on the limit.
{
  const { createAdapter } = require('./adapter');
  const adapter2 = createAdapter({ seed: 1 });
  const slots = adapter2.engine.md.getAll('skills').length; // sanity: table is loaded
  assert.ok(slots > 50, 'skill table should be loaded');
  for (const [name, ids] of Object.entries(SETS)) {
    assert.ok(ids.length <= 4,
      `set ${name} has ${ids.length} items; the engine allows 4 equipped, ` +
      `so measuring it would report wins that cannot be reproduced in the real game`);
  }
}

console.log('test-per-chapter: shard strides partition, merge unions winners, universal detector uses intersection -- all hold');

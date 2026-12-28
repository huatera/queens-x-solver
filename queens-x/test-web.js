'use strict';

// Guards the player-facing advisor (advice.js + web/server.js).
//
// The failure modes this catches are the ones that would mislead a player rather than crash:
//   1. A recommended loadout that the game cannot equip (>4 items) or that does not wear the
//      specs (so a clear would not count for the achievement).
//   2. The advice table drifting from the measurements it summarises -- a chapter silently
//      dropped back to "no change needed" would tell the player to keep a loadout that loses.
//   3. The server accepting a loadout it cannot actually run, or serving files outside public/.
//   4. Conflating the trial budget with the certified one, which is the project's recurring
//      measurement mistake.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('./adapter');
const advice = require('./advice');

const adapter = createAdapter({ seed: 1 });

// --- 1. Every recommended loadout is legal and wears the specs -------------------------
{
  const aliases = Object.keys(advice.SET_INFO);
  assert.ok(aliases.length >= 7, `expected the advisor to offer the measured loadouts (${aliases.length})`);
  for (const alias of aliases) {
    const described = advice.describe(alias);
    assert.strictEqual(described.ids.length, 4,
      `${alias} has ${described.ids.length} items but only 4 can be equipped, so the UI would ` +
      'recommend something the player cannot wear');
    assert.ok(described.ids.includes(501), `${alias} does not wear the specs (501), so a clear ` +
      'with it would not count for the achievement');
    for (const id of described.ids) {
      assert.ok(adapter.engine.md.get('skills', id), `${alias} references unknown skill ${id}`);
    }
    assert.ok(described.name && described.blurb, `${alias} needs a player-facing name and blurb`);
  }
}

// --- 2. Every real chapter gets a preset, classified by evidence ------------------------
// The ten chapters where save loses must recommend an alternate; measured faster alternatives
// remain optional; all remaining chapters get the honest baseline preset, not an unsubstantiated
// claim that the preset is globally optimal.
{
  // Chapters where the save loadout LOSES at least one seed — the "you must change gear" list.
  const MEASURED_NEEDING_CHANGE = [1306, 1401, 1402, 1403, 1404, 1405, 1406, 3201, 5205, 5206];
  const FASTER_ALTERNATIVES = {
    1501: 'stealDraw', 1502: 'stealDraw', 1503: 'stealDraw', 1504: 'stealDraw',
    1505: 'stealDraw', 1506: 'stealDraw', 3106: 'stealDraw',
    1102: 'magic', 1205: 'magic', 1303: 'magic',
    3102: 'draw2', 5102: 'magic', 5106: 'magic', 5503: 'magic'
  };
  const chaptersModule = require('./chapters');
  const split = chaptersModule.partition(adapter.engine.md.getAll('chapters'));
  assert.strictEqual(split.real.length, 73, 'real chapters');
  assert.strictEqual(split.lessons.length, 16, 'tutorial lessons');

  for (const { id: chapterId } of split.real) {
    const entry = advice.adviceFor(chapterId);
    const expectedChange = MEASURED_NEEDING_CHANGE.includes(chapterId);
    assert.strictEqual(entry.isLesson, false);
    assert.ok(entry.recommended && entry.recommended.ids.length === 4,
      `${chapterId}: every real chapter must have one 4-slot preset`);
    assert.ok(['required-alternative', 'faster-alternative', 'measured-default'].includes(entry.recommendationKind),
      `${chapterId}: recommendation must identify its evidence class`);
    assert.ok(entry.evidenceNote.length > 0, `${chapterId}: explain evidence scope`);
    assert.strictEqual(entry.needsChange, expectedChange,
      `${chapterId}: advice says needsChange=${entry.needsChange} but measurement says ` +
      `${expectedChange}`);
    assert.deepStrictEqual(entry.warnings, [], `${chapterId} must not carry loadout warnings`);
    // Chapters where the default wins but another set is faster: recommend it, without pretending
    // the default loses.
    if (FASTER_ALTERNATIVES[chapterId]) {
      assert.strictEqual(entry.needsChange, false,
        `${chapterId}: the default wins in the tested seeds, so needsChange must stay false`);
      assert.strictEqual(entry.recommended.alias, FASTER_ALTERNATIVES[chapterId],
        `${chapterId}: recommendation must match the measured optional faster set`);
    }
    // Either way the chain starts with something playable.
    assert.ok(advice.loadoutIds(entry.chain[0].alias).length === 4);
  }
  // Lessons are the exception, and they must say so rather than silently recommending gear the
  // game discards.
  for (const { id: lessonId } of split.lessons) {
    const entry = advice.adviceFor(lessonId);
    assert.strictEqual(entry.isLesson, true, `lesson ${lessonId} must be marked as a lesson`);
    assert.strictEqual(entry.recommended, null, `lesson ${lessonId} must not recommend a loadout`);
    assert.deepStrictEqual(entry.chain, [], `lesson ${lessonId} must not offer fallbacks`);
    assert.ok(entry.warnings.length > 0, `lesson ${lessonId} must explain why there is no advice`);
  }
  // Every chapter in the table must be a real chapter, or the UI would offer advice for a
  // chapter that cannot be selected.
  for (const key of Object.keys(advice.CHAPTER_CHAINS)) {
    assert.ok(split.real.some(c => c.id === Number(key)),
      `CHAPTER_CHAINS mentions ${key}, which is not a real chapter`);
  }
  const presetFile = path.join(__dirname, 'fixtures', 'advice-presets-73.json');
  const presetSnapshot = JSON.parse(fs.readFileSync(presetFile, 'utf8'));
  assert.strictEqual(presetSnapshot.realChapterCount, 73);
  assert.strictEqual(presetSnapshot.rows.length, 73);
  for (const saved of presetSnapshot.rows) {
    const current = advice.adviceFor(saved.id);
    assert.strictEqual(current.recommended.alias, saved.recommended.alias,
      `${saved.id}: exported preset snapshot drift; regenerate data/advice-presets-73.json`);
    assert.strictEqual(current.recommendationKind, saved.recommendationKind,
      `${saved.id}: exported preset classification drift; regenerate the snapshot`);
  }
  const kinds = presetSnapshot.rows.reduce((out, row) => {
    out[row.recommendationKind] = (out[row.recommendationKind] || 0) + 1; return out;
  }, {});
  assert.deepStrictEqual(kinds, {
    'measured-default': 49, 'required-alternative': 10, 'faster-alternative': 14
  }, '73 chapter presets: baseline / required / optional-faster counts');
  const comparison = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures',
    'default-save-vs-draw-summary.json'), 'utf8'));
  assert.strictEqual(comparison.chapters, 56);
  assert.ok(comparison.method.startsWith('cap-only'), 'comparison must remove the game wall-clock limit');
  assert.strictEqual(comparison.totals.pairs, 336);
  assert.strictEqual(comparison.totals.saveWins, 336);
  assert.strictEqual(comparison.totals.drawWins, 331);
  assert.deepStrictEqual(comparison.totals.w2l.sort(),
    ['5202#6', '5506#1', '5506#4', '5506#5', '5506#6'].sort());
  assert.deepStrictEqual(comparison.totals.l2w, []);
  const triComparison = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures',
    'default-save-vs-tri-summary.json'), 'utf8'));
  assert.strictEqual(triComparison.method.startsWith('cap-only'), true);
  assert.strictEqual(triComparison.totals.saveWins, 336);
  assert.strictEqual(triComparison.totals.triWins, 331);
  assert.deepStrictEqual(triComparison.totals.w2l.sort(),
    ['5506#1', '5506#2', '5506#3', '5506#5', '5506#6'].sort());
  const draw2Comparison = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures',
    'default-save-vs-draw2-summary.json'), 'utf8'));
  assert.strictEqual(draw2Comparison.chapters, 56);
  assert.strictEqual(draw2Comparison.totals.saveWins, 336);
  assert.strictEqual(draw2Comparison.totals.draw2Wins, 330);
  assert.deepStrictEqual(draw2Comparison.totals.w2l.sort(),
    ['1206#1', '5506#1', '5506#2', '5506#4', '5506#5', '5506#6'].sort());
  assert.deepStrictEqual(draw2Comparison.totals.l2w, []);
}

// --- 3. The specific loadouts that were expensive to find must stay recommended ---------
// Each of these cleared a game that no other tested set cleared, so dropping one would send
// the player back to a loadout that loses that seed.
{
  assert.ok(advice.adviceFor(5205).chain.map(c => c.alias).includes('monostack'),
    '5205 seed 10 is only cleared by monostack');
  assert.ok(advice.adviceFor(5205).chain.map(c => c.alias).includes('monosnow'),
    '5205 seed 11 is only cleared by monosnow');
  assert.ok(advice.adviceFor(5206).chain.map(c => c.alias).includes('mirror'),
    '5206 fresh-seed games need mirror');
  assert.ok(advice.adviceFor(5206).chain.map(c => c.alias).includes('magic'),
    '5206 seed 3 is only cleared by magic');
  assert.ok(advice.adviceFor(5205).chain.length >= 3,
    'a chapter that needs four different sets per seed must expose a fallback chain');
  // Coverage-derived first choices (coverage-sweep.js + certified re-check): these replaced the
  // old draw-first order, and reverting them silently would send players to a weaker set.
  assert.strictEqual(advice.adviceFor(5205).recommended.alias, 'tri',
    '5205: tri is the only set covering all six seeds');
  assert.strictEqual(advice.adviceFor(5206).recommended.alias, 'magic',
    '5206: magic wins all six seeds at the certified budget, including seed 3');
  assert.strictEqual(advice.adviceFor(5202).recommended.alias, 'save',
    '5202#6 is WIN with save and LOSE with draw in the all-default sweep');
  assert.strictEqual(advice.adviceFor(5506).recommended.alias, 'save',
    '5506#1/#4/#5/#6 regress from WIN to LOSE with draw');
}

// --- 5. The documented port may be unusable, and the server must survive that -------------
// Windows hands whole ranges of ports to Hyper-V/WSL/Docker, and binding inside one fails with
// EACCES -- which reads like a firewall problem but is a reserved range. It really happened to
// this advisor (8791 ended up inside 8702-8801 after a reboot, and `npm run web` died), so the
// fallback chain is tested rather than trusted.
async function portFallbackHolds() {
  const http = require('node:http');
  const { listenWithFallback, PORT_CANDIDATES } = require('./web/server');
  assert.strictEqual(PORT_CANDIDATES[0], 8791, 'the documented port must be tried first');
  assert.strictEqual(PORT_CANDIDATES[PORT_CANDIDATES.length - 1], 0,
    'an ephemeral port must remain as the last resort');
  const occupied = http.createServer();
  await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
  const busy = occupied.address().port;
  const probe = http.createServer();
  try {
    const result = await listenWithFallback([busy, 0], probe);
    assert.notStrictEqual(result.port, busy, 'a busy port must never be reported as bound');
    assert.deepStrictEqual(result.failures.map(failure => failure.port), [busy],
      'the skipped port must be recorded and reported, not silently swallowed');
  } finally {
    occupied.close();
    probe.close();
  }
}

// --- 4. The server refuses what the game could not do -----------------------------------
{
  const { server, MODES, jobs, advice: serverAdvice } = require('./web/server');
  assert.strictEqual(serverAdvice, advice, 'the server must use the same advice module');
  // Trial and certified must stay distinct: if they ever converge, the UI's mode switch is a
  // lie and a 6-second result would be presented with 45-second authority.
  assert.notDeepStrictEqual(MODES.trial, MODES.certified,
    'trial and certified budgets must differ');
  assert.strictEqual(MODES.certified.ms, 45000,
    'the certified mode must match the measurement conditions in the docs');
  assert.ok(MODES.trial.ms < MODES.certified.ms);

  server.listen(0, '127.0.0.1', async () => {
    const port = server.address().port;
    const base = `http://127.0.0.1:${port}`;
    const check = async (label, fn) => {
      try { await fn(); } catch (error) {
        console.error(`FAILED: ${label}: ${error.message}`);
        process.exitCode = 1;
      }
    };
    // Solves are queued, so every end-to-end check has to poll. One helper keeps the deadline
    // and the done/error distinction in one place.
    const waitForJob = async submitted => {
      const deadline = Date.now() + 90000;
      let job = null;
      while (Date.now() < deadline) {
        job = await (await fetch(`${base}/api/solve/${submitted.id}`)).json();
        if (job.status === 'done' || job.status === 'error') break;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      assert.strictEqual(job.status, 'done', `job did not finish: ${JSON.stringify(job)}`);
      return job;
    };
    try {
      await check('port fallback survives a busy port', portFallbackHolds);
      // Health and metadata.
      await check('health', async () => {
        const health = await (await fetch(`${base}/api/health`)).json();
        assert.strictEqual(health.ok, true);
      });
      await check('meta lists chapters and lessons separately', async () => {
        const meta = await (await fetch(`${base}/api/meta`)).json();
        // 73 real chapters + 16 tutorial lessons. Keeping them in one list would invite the
        // reader to look for loadout advice for lessons, which ignore equipment entirely.
        assert.strictEqual(meta.chapters.length, 73, 'real chapters');
        assert.strictEqual((meta.lessons || []).length, 16, 'tutorial lessons are listed apart');
        assert.ok(meta.modes.trial && meta.modes.certified);
      });
      await check('equipment catalogue is equipment only, with derived space numbers', async () => {
        const skills = await (await fetch(`${base}/api/skills`)).json();
        // The picker must not be limited to the eight measured sets: a player may own or buy
        // something no audit ever combined, and "no set wins" claims are always scoped to the
        // list that was tried.
        assert.strictEqual(skills.items.length, 59, 'the catalogue lists every shop entry');
        assert.strictEqual(skills.shopAllCount, 59);
        // ...but only equipment may be offered as a slot. The ten 生命+20 entries (shop tab 4)
        // are permanent saved-life upgrades with no in-chapter effect.
        assert.strictEqual(skills.shopCount, 49, '49 of the 59 shop entries are equipment');
        assert.strictEqual(skills.items.filter(item => item.equippable).length, 49);
        assert.strictEqual(skills.items.find(item => item.id === 401).equippable, false,
          '401 is a life upgrade, not equipment');
        assert.strictEqual(skills.items.find(item => item.id === 101).equippable, true);
        assert.strictEqual(skills.ownedCount, 48, 'owned per the save snapshot');
        assert.strictEqual(skills.ownedEquippableCount, 38);
        assert.strictEqual(skills.ownedUpgradeCount, 10);
        assert.deepStrictEqual(skills.upgradeIds, [401, 402, 403, 404, 405, 406, 407, 408, 409, 410]);
        assert.ok(skills.items.find(item => item.id === 501).glasses, '501 wears the specs');
        assert.ok(skills.items.find(item => item.id === 503).glasses,
          '503 applies the same glass buff, so it counts for the achievement too');
        assert.ok(skills.items.find(item => item.id === 510).cheat,
          '510 is the 1-coin tier that clamps an objective to 1');
        // The game's `isSecret` flag also covers the 100-coin rings (504-506), so "secret" must
        // not be shown as "cheat": only the 1-coin items are the cheat 口径.
        assert.strictEqual(skills.items.find(item => item.id === 504).secret, true);
        assert.strictEqual(skills.items.find(item => item.id === 504).cheat, false,
          'a 100-coin secret ring is not a cheat item');
        for (const item of skills.items) {
          assert.ok(Number.isSafeInteger(item.id) && item.name && item.tab >= 1 && item.tab <= 6,
            `item ${item.id} must carry id/name/tab`);
          assert.strictEqual(typeof item.owned, 'boolean', `item ${item.id} must state ownership`);
          assert.strictEqual(typeof item.equippable, 'boolean',
            `item ${item.id} must state whether it is equipment`);
        }
        // The "how big is the space" sentence must be computed, not typed: these equal the
        // inventory module's own arithmetic over the EQUIPABLE entries.
        const inv = require('./inventory');
        const snapshot = inv.readSaveSkills(inv.DEFAULT_SAVE);
        const md = require('./adapter').createAdapter({ seed: 1 }).engine.md;
        const tabOf = id => { const record = md.get('skills', id); return record ? record.shopTabId : null; };
        const summary = inv.summarize(snapshot.owned, snapshot.equipped, tabOf,
          skills.items.map(item => item.id));
        assert.strictEqual(skills.space.combinations.ownedAnyFour, summary.combinations.ownedAnyFour);
        assert.strictEqual(skills.space.specsLoadouts,
          summary.combinations.ownedWearingGlassesEither,
          'the specs-wearing count is C(38,4) - C(36,4)');
        assert.strictEqual(skills.space.specsLoadouts, 14910);
        assert.strictEqual(skills.space.combinations.ownedAnyFour, 73815);
        // One chapter, one seed, at the certified 45 s per game: ~8 CPU days. If that ever drops
        // to hours, the page would be claiming exhaustive verification is cheap.
        assert.ok(skills.space.daysPerChapterSeed >= 4 && skills.space.daysPerChapterSeed <= 14,
          `exhaustive specs sweep on one chapter should be ~8 days, got ${skills.space.daysPerChapterSeed}`);
        assert.strictEqual(skills.snapshotError, null, 'the snapshot must parse');
      });
      await check('advice endpoint agrees with the module', async () => {
        const remote = await (await fetch(`${base}/api/advice?chapter=5205`)).json();
        const local = advice.adviceFor(5205);
        assert.strictEqual(remote.recommended.alias, local.recommended.alias);
        assert.ok(Array.isArray(remote.objectives) && remote.objectives.length > 0,
          'the objective breakdown must come from the engine, not be empty');
        assert.strictEqual(remote.takesEquipment, true, 'a real chapter takes equipment');
      });
      await check('flare chapters carry their real-time warning', async () => {
        // The offline engine does not run FieldEffect51Area's setInterval, so a verdict on these
        // chapters is "wins if thinking is free". The API must say that where the advice is.
        for (const [chapterId, intervalMs] of [[5101, 700], [5104, 210]]) {
          const remote = await (await fetch(`${base}/api/advice?chapter=${chapterId}`)).json();
          assert.ok(remote.realTime, `${chapterId} must carry a realTime block`);
          assert.strictEqual(remote.realTime.kind, 'flare');
          assert.strictEqual(remote.realTime.intervalMs, intervalMs,
            `${chapterId} ticks every ${intervalMs} ms`);
          assert.ok(remote.realTime.note.includes('创生'),
            'and the note must mention the life-1 play lock (Creacion), or the warning understates it');
        }
        const quiet = await (await fetch(`${base}/api/advice?chapter=1101`)).json();
        assert.strictEqual(quiet.realTime, null, '1101 has no real-time clock, so no warning');
      });
      await check('a tutorial lesson gets no loadout advice', async () => {
        const remote = await (await fetch(`${base}/api/advice?chapter=11001`)).json();
        assert.strictEqual(remote.isLesson, true);
        assert.strictEqual(remote.recommended, null,
          'a lesson must not carry a recommended loadout: the engine clears its skills, so the ' +
          'advice would be silently ignored by the game');
        assert.strictEqual(remote.takesEquipment, false);
        assert.ok(remote.warnings.length > 0, 'and it must say why');
      });
      await check('rejects a five-item loadout', async () => {
        const response = await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50,
            skills: [501, 203, 301, 305, 101] }) });
        assert.strictEqual(response.status, 400,
          'a five-item loadout must be rejected: the engine would run it and report wins that ' +
          'cannot be reproduced in the real game');
      });
      await check('rejects an unknown skill', async () => {
        const response = await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50, skills: [501, 203, 301, 99999] }) });
        assert.strictEqual(response.status, 400);
      });
      await check('rejects a duplicated item', async () => {
        const response = await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50, skills: [501, 501, 301, 305] }) });
        assert.strictEqual(response.status, 400,
          'the shop sells one copy of each item, so a repeated id is a loadout nobody can build');
      });
      await check('rejects a bad seed', async () => {
        const response = await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 0, life: 50, alias: 'save' }) });
        assert.strictEqual(response.status, 400);
      });
      await check('serves the page and its assets', async () => {
        for (const file of ['/', '/app.js', '/style.css']) {
          const response = await fetch(base + file);
          assert.strictEqual(response.status, 200, `${file} must be served`);
        }
      });
      await check('does not serve files outside public/', async () => {
        // Encoded traversal: the server must resolve and contain the path, not trust the URL.
        const response = await fetch(`${base}/..%2f..%2fadapter.js`);
        assert.ok([403, 404].includes(response.status),
          `path traversal must be refused (got ${response.status})`);
      });
      // A real end-to-end trial: small budget, so this stays fast in a test.
      await check('runs a trial solve and reports its mode', async () => {
        const submitted = await (await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50, alias: 'save', mode: 'trial' }) })).json();
        assert.ok(submitted.id, 'the submit must return a job id immediately (otherwise the ' +
          'page would block for the whole search)');
        const job = await waitForJob(submitted);
        assert.strictEqual(job.result.mode, 'trial', 'the result must carry its own mode');
        // The verdict must be one the engine can actually produce; a made-up status here would
        // mean the UI displays something the solver never said.
        assert.ok(['WIN', 'LOSE', 'TIMEOUT', 'LIMIT'].includes(job.result.status), job.result.status);
        assert.strictEqual(job.result.won, job.result.status === 'WIN');
        assert.deepStrictEqual(job.result.skills, advice.loadoutIds('save'),
          'the verdict must carry the loadout it was measured with');
        assert.strictEqual(job.result.glasses, true);
        assert.strictEqual(jobs.size >= 1, true);
      });
      // The player may pick any four items, so the server must actually run an arbitrary legal
      // set -- and it must say out loud when the pick does not satisfy the achievement's
      // precondition (specs) or when it uses the secret tier.
      await check('runs an arbitrary four-item loadout and states its conditions', async () => {
        const submitted = await (await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50,
            skills: [101, 102, 104, 203], mode: 'trial' }) })).json();
        assert.deepStrictEqual(submitted.skills, [101, 102, 104, 203],
          'a custom pick must be run as given, not silently replaced by a preset');
        assert.strictEqual(submitted.glasses, false);
        assert.ok(submitted.note.includes('没戴透视眼镜'),
          'a specs-free pick must say that a win would not count for the achievement');
        const job = await waitForJob(submitted);
        assert.deepStrictEqual(job.result.skills, [101, 102, 104, 203]);
        assert.strictEqual(job.result.glasses, false);
      });
      await check('flags the secret (cheat) tier in the response', async () => {
        const submitted = await (await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 1101, seed: 1, life: 50,
            skills: [501, 510, 102, 104], mode: 'trial' }) })).json();
        assert.strictEqual(submitted.glasses, true);
        assert.ok(submitted.note.includes('作弊口径'),
          '510 clamps the objective to 1, so the response must label it as a cheat 口径');
        await waitForJob(submitted);
      });
      await check('a flare verdict carries its real-time caveat', async () => {
        const submitted = await (await fetch(`${base}/api/solve`, { method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ chapterId: 5101, seed: 1, life: 50,
            skills: [501, 203, 301, 305], mode: 'trial' }) })).json();
        assert.strictEqual(submitted.realTime.intervalMs, 700);
        assert.ok(submitted.note.includes('思考不花时间'),
          'a Flare result must be labelled as measured with the clock stopped');
        const job = await waitForJob(submitted);
        assert.deepStrictEqual(job.result.realTime, { kind: 'flare', intervalMs: 700 },
          'the verdict must keep the caveat, not drop it after the run');
      });
    } finally {
      server.close();
    }
    if (!process.exitCode) {
      console.log('test-web: advice legal & measured, arbitrary 4-item loadouts run with their ' +
        'conditions stated, server validates slots/modes/paths, end-to-end trial carries its ' +
        'mode -- all hold');
    }
  });
  server.on('error', error => { console.error(error.message); process.exitCode = 1; });
}

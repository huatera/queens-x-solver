'use strict';

// How many of the possible loadouts actually WIN a game? Sampled, never claimed as exhaustive.
//
// 31,395 specs-wearing loadouts exist for this save. At the certified budget that is ~16 days of
// CPU per game, so the question is answered by sampling and the answer is stated as a sample.
// Every number this prints carries its own (chapter, seed, budget, sample size) so it can never
// be read as "the fraction over all loadouts".
//
// The sample is drawn deterministically from the inventory (same seed -> same loadouts), so a
// rerun reproduces it instead of quietly sampling a different corner of the space.
const { createAdapter } = require('./adapter');
const { play } = require('./cli');
const { readSaveSkills, nCk, GLASSES_IDS, UPGRADE_TAB_ID } = require('./inventory');
const path = require('node:path');

const DEFAULT_SAVE = path.join(__dirname, 'fixtures', 'example-inventory.json');
const TRIAL = { budget: 20000, ms: 6000, maxTurns: 40, maxActions: 600, maxExpanded: 800, baseCap: 400 };

// A tiny deterministic PRNG (mulberry32). Not for security, just reproducible sampling.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleLoadouts(owned, count, options = {}) {
  const specsOnly = options.specsOnly !== false;
  const random = rng(options.sampleSeed ?? 20261127);
  const pool = owned;
  const seen = new Set();
  const picked = [];
  while (picked.length < count) {
    const four = [];
    const used = new Set();
    while (four.length < 4) {
      const index = Math.floor(random() * pool.length);
      const id = pool[index];
      if (used.has(id)) continue;
      used.add(id);
      four.push(id);
    }
    if (specsOnly && !four.some(id => GLASSES_IDS.includes(id))) continue;
    const key = [...four].sort((a, b) => a - b).join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push({ skills: four, key });
  }
  return picked;
}

function probe(chapterId, seed, options = {}) {
  const save = readSaveSkills(options.savePath || DEFAULT_SAVE);
  // Sample from EQUIPMENT only. Ten of the owned entries are shop-tab-4 生命+20 upgrades: they
  // occupy a slot and do nothing in a chapter, so sampling them would spend a sample on a
  // loadout that is effectively three items.
  const md = createAdapter({ seed: 1 }).engine.md;
  const tabOf = id => { const record = md.get('skills', id); return record ? record.shopTabId : null; };
  const pool = save.owned.filter(id => tabOf(id) !== UPGRADE_TAB_ID);
  const samples = sampleLoadouts(pool, options.count ?? 24, options);
  const rows = [];
  for (const sample of samples) {
    const adapter = createAdapter({ life: options.life ?? 50, skills: sample.skills, seed });
    const started = Date.now();
    const result = play(adapter, chapterId, { life: options.life ?? 50,
      skills: sample.skills, seed, ...TRIAL });
    const target = (result.final.conds || [])[0];
    rows.push({ skills: sample.skills, status: result.status,
      progress: target ? `${target.count}/${target.maxCount}` : null,
      turn: result.final.turn, life: result.final.life,
      elapsedMs: Date.now() - started });
    process.stderr.write(`\r${rows.length}/${samples.length} ${result.status}   `);
  }
  process.stderr.write('\n');
  const wins = rows.filter(row => row.status === 'WIN').length;
  const timeouts = rows.filter(row => row.status === 'TIMEOUT').length;
  const losses = rows.filter(row => row.status === 'LOSE').length;
  return {
    chapterId, seed, sampleSize: rows.length, wins, losses, timeouts,
    // Stated as a sample fraction with its conditions attached. Never a claim about all
    // loadouts: the denominator is the sample, not 31,395.
    sampleWinRate: `${wins}/${rows.length}`,
    budget: TRIAL,
    population: {
      equipableOwned: pool.length,
      // The denominator the sample speaks to: specs-wearing loadouts buildable from the 38
      // equipable owned entries (ten owned entries are life upgrades and cannot be worn).
      specsWearingLoadouts: nCk(pool.length, 4) - nCk(pool.filter(id => !GLASSES_IDS.includes(id)).length, 4)
    },
    caveat: 'sampled, not exhaustive: the denominator is the sample size and the budget is the ' +
      'trial budget, so this is not a win rate over the whole space',
    rows
  };
}

function main(argv = process.argv.slice(2)) {
  const chapterId = Number(argv[0] ?? 1101);
  const seed = Number(argv[1] ?? 1);
  const countFlag = argv.indexOf('--count');
  const count = countFlag >= 0 ? Number(argv[countFlag + 1]) : 24;
  const report = probe(chapterId, seed, { count });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.stderr.write(`${report.chapterId}#${report.seed}: ${report.wins}/${report.sampleSize} sampled loadouts won ` +
    `(${report.losses} lose, ${report.timeouts} timeout) at the trial budget\n`);
}

module.exports = { probe, sampleLoadouts, rng, TRIAL };
if (require.main === module) main();

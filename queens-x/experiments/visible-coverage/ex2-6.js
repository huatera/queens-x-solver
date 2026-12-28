'use strict';

// Reproduce the two reported arms without the local inventory, live logs or other ablations.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const {createAdapter} = require('../../adapter');
const {dataDir} = require('../../config');
const {test} = require('./check');
const base = require('./visible-policy');
const {makeChooser} = require('./magic-routes');
const {makePolicy} = require('./magic-planner');
const {readPairs, summarize} = require('../../../results/verify');
const manifest = require('../../../results/manifest.json');
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const chapter = 5206;
const gear = {base:[501,205,301,609], flame:[501,203,301,609]};

function gatedChoice(md) {
  const rewards = md.master.levelUpRewards.map(r => ({id:r.id, category:r.category,
    grade:r.grade, cost:r.cost, repeat:r.type === 'skill', value:md.get('skills',r.skillId).effectValue1}));
  const choose = makeChooser(rewards);
  return (view, guide, fallback, history) => {
    const pick = choose(view, guide, fallback, history);
    const {player:p, enemy:e} = view;
    const attack = Math.max(0, e.currentAtk - (e.buffs.find(b => b.id === 204)?.value || 0));
    const flat = p.skillIds.includes(301) && (p.usedSkills?.[301] || 0) < 3 && p.mp >= 10;
    if (pick.route === 'survive' && attack >= p.life && !flat) return pick;
    if (pick.route === 'mana' && p.mp < guide.magicPanel.cost + 10) return pick;
    return fallback;
  };
}

function run(adapter, key, policy) {
  let opening, firstMenu;
  const actor = {hints:base.hints, recommend(view, guide) {
    if (!opening) {
      assert.equal(view.player.life, 50);
      assert.deepEqual([...view.player.skillIds], gear[key]);
      const {skillIds,usedSkills,...player} = view.player;
      opening = hash(JSON.stringify({...view,player}));
      assert.ok(guide.rewards?.length);
      firstMenu = hash(JSON.stringify(guide.rewards));
    }
    return policy.recommend(view, guide);
  }};
  const game = test(adapter,chapter,false,gear[key],actor,manifest.maxExpanded);
  assert.ok(opening && game.steps <= manifest.maxActions && game.expanded <= manifest.maxExpanded);
  return {opening,firstMenu,...game};
}

function playPair(seed, choose) {
  const adapter = createAdapter({seed});
  const a = run(adapter,'base',base);
  const b = run(adapter,'flame',makePolicy(base,choose));
  assert.equal(a.opening, b.opening, `Different public starts at seed ${seed}`);
  assert.equal(a.firstMenu, b.firstMenu, `Different first menus at seed ${seed}`);
  return {seed,opening:a.opening,games:{base:a,flame:b}};
}

function main() {
  const args = process.argv.slice(2);
  const all = args[0] === '--all';
  const first = Number(args[0] ?? 22970), count = Number(args[1] ?? 3);
  if (all ? args.length !== 1 : args.length > 2 || !Number.isInteger(first) || first < 1 ||
      !Number.isInteger(count) || count < 1 || first + count > 2**32) {
    throw Error('Usage: npm run pairs -- [FIRST_SEED COUNT | --all]');
  }
  const {engine} = createAdapter();
  assert.equal(engine.sha256, manifest.sources.engine);
  for (const [key, filename] of Object.entries({adapter:'../../adapter', check:'./check',
    visiblePolicy:'./visible-policy', magicPlanner:'./magic-planner', magicRoutes:'./magic-routes',
    'bench-public-fe151-loadout':'../../tools/bench-public-fe151-loadout', compare:'./magic-ex25-compare'})) {
    assert.equal(hash(fs.readFileSync(require.resolve(filename))),manifest.sources[key],`Source changed: ${filename}`);
  }
  for (const [key,skills] of Object.entries(gear)) {
    assert.deepEqual(skills.map(id=>engine.md.get('skills',id)['name-zh_cn']),
      key === 'base' ? manifest.baseline : manifest.candidate);
  }
  const choose = gatedChoice(engine.md);
  const archived = new Map(readPairs().map(r => [r.seed,r]));
  const seeds = all ? [...archived.keys()] : Array.from({length:count},(_,i) => first+i);
  fs.mkdirSync(dataDir, {recursive:true});
  const file = path.join(dataDir, `ex2-6-${Date.now()}.jsonl`);
  fs.writeFileSync(file, '', {flag:'wx'});
  console.log('Ex2-6', file);
  const rows = [];
  let matched = 0;
  for (const seed of seeds) {
    const row = playPair(seed, choose);
    fs.appendFileSync(file,JSON.stringify(row)+'\n');
    const expected = archived.get(seed);
    if (expected) {
      assert.equal(row.opening,expected.opening,`Opening at seed ${seed}`);
      for (const key of Object.keys(gear)) {
        for (const field of ['result','steps','expanded','turn','life']) {
          assert.equal(row.games[key][field],expected.games[key][field],`${seed} ${key} ${field}`);
        }
      }
      matched++;
    }
    rows.push(row);
    if (seeds.length <= 10) console.log(seed,row.games.base.result,'->',row.games.flame.result);
    if (rows.length % 32 === 0) console.log(`${rows.length}/${seeds.length}`);
  }
  console.log('Matched archived pairs:',matched);
  summarize(rows);
}
main();

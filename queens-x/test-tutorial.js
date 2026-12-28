'use strict';

// Pins what the in-game tutorials establish, because those texts are the official statement of
// the rules and two things went wrong without them:
//
//   1. In-game chapters are 73 real chapters PLUS 16 tutorial lessons, but every audit in this
//      project called all 89 of them "chapters". The lessons have FIXED setups, so measuring
//      them on six seeds counted 16 distinct games 96 times. No result changes; the accounting
//      and the wording did.
//   2. The interviews state "the turn you complete an objective, damage becomes 0". That is
//      implemented as a stun (`applyBreak` -> `stunTurn++`, and `estimatedAtk` returns 0 while
//      stunned). If the scoring ever stopped reading `estimatedAtk`/`stunTurn`, that mechanic
//      would silently drop out of the search.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('./adapter');

const adapter = createAdapter({ seed: 1 });
const SAVE = require('./loadouts').SAVE;

// --- 1. 73 real chapters + 16 tutorial lessons ---------------------------------------
{
  const all = adapter.engine.md.getAll('chapters');
  const lessons = all.filter(c => c.puzzleLessonSkitId != null);
  const normal = all.filter(c => c.puzzleLessonSkitId == null);
  assert.strictEqual(all.length, 89,
    'the selectable units total 89; if this changes, every "89 chapters" claim in the docs ' +
    'needs re-reading');
  assert.strictEqual(lessons.length, 16, 'exactly 16 tutorial lessons');
  assert.strictEqual(normal.length, 73, 'exactly 73 real chapters');
  // The lesson ids are the 11xxx/13xxx/15xxx range; a real chapter appearing in that set (or
  // vice versa) would mean the split is being read wrong.
  for (const lesson of lessons) {
    assert.ok(lesson.id >= 11000, `lesson ${lesson.id} should be in the tutorial id range`);
    assert.ok(/^\d{4,5}$/.test(String(lesson.id)));
  }
  for (const chapter of normal) {
    assert.ok(chapter.id < 11000, `real chapter ${chapter.id} must not look like a lesson`);
  }
  // The shared classifier must agree with the rule used here, or audits that call it would
  // silently include lessons again.
  const chaptersModule = require('./chapters');
  assert.strictEqual(chaptersModule.counts(adapter).realChapters, 73);
  assert.strictEqual(chaptersModule.counts(adapter).lessons, 16);
  assert.strictEqual(chaptersModule.takesEquipment(adapter, 1101), true);
  assert.strictEqual(chaptersModule.takesEquipment(adapter, 11001), false,
    'a tutorial lesson must report that it does not take equipment');
}

// --- 2. Lessons are seed-independent -----------------------------------------------------
// This is what makes the accounting correction real: measuring a lesson on six seeds is the
// same game six times, not six games.
{
  const sample = [11001, 11003, 11004, 11401];
  for (const id of sample) {
    const states = [1, 3, 7].map(seed => {
      const a = createAdapter({ life: 50, skills: SAVE, seed });
      const node = a.initial(id, { life: 50, skills: SAVE, seed });
      return {
        hand: node.state.player.hand.cards.map(card => `${card.n}${card.suit}`).join(','),
        life: node.state.player.life, mp: node.state.player.mp,
        conds: node.state.enemy.breakConditions.map(c => `${c.type}:${c.maxCount}`).join('|')
      };
    });
    assert.deepStrictEqual(states[0], states[1], `lesson ${id} must not depend on the seed`);
    assert.deepStrictEqual(states[1], states[2], `lesson ${id} must not depend on the seed`);
  }
  // Lessons carry their own fixed deck, which is where that independence comes from.
  const lesson = adapter.engine.md.get('chapters', 11001);
  assert.ok(typeof lesson.puzzleLessonDeck === 'string' && lesson.puzzleLessonDeck.length > 0,
    'the lesson must declare a fixed deck');
  assert.ok(Number(lesson.puzzleLessonLife) > 0, 'the lesson must declare a fixed starting life');
}

// --- 2b. Lessons IGNORE the equipped loadout ------------------------------------------
// The user's correction: the four equipment slots do not apply to tutorials. A lesson starts
// with exactly the skills its own `puzzleLessonSkillIds` grants -- the skill tutorial (11003)
// teaches 101 ドローII, so it hands the player precisely [101] -- and nothing from the equipped
// four. So "16/16 lessons cleared with the save loadout" was measuring a condition that cannot
// exist in the real game.
//
// The assertion therefore compares the initial state WITH and WITHOUT equipment. They must be
// identical, and the skills present must equal the lesson's own declared list.
{
  for (const id of [11001, 11003, 11004, 11201, 11401]) {
    const declared = [...(adapter.engine.md.get('chapters', id).puzzleLessonSkillIds || [])]
      .sort((a, b) => a - b);
    const states = [[], SAVE].map(skills => {
      const a = createAdapter({ life: 50, skills, seed: 1 });
      const node = a.initial(id, { life: 50, skills, seed: 1 });
      return {
        skillIds: [...node.state.player.skillIds],
        hand: node.state.player.hand.cards.map(card => `${card.n}${card.suit}`).join(','),
        life: node.state.player.life, mp: node.state.player.mp,
        conds: node.state.enemy.breakConditions.map(c => c.type).join('|')
      };
    });
    assert.deepStrictEqual(states[0], states[1],
      `lesson ${id} must be identical with and without equipment: tutorials do not use the ` +
      'four equipment slots, so no loadout claim may be made about them');
    // The skills that ARE there come from the lesson, not from the player.
    assert.deepStrictEqual([...states[1].skillIds].sort((a, b) => a - b), declared,
      `lesson ${id} must start with exactly its own puzzleLessonSkillIds`);
    for (const id of states[1].skillIds) {
      assert.ok(!SAVE.includes(id) || declared.includes(id),
        'a lesson must never receive one of the player\'s equipped skills');
    }
  }
  // At least one lesson does teach a skill, so the "ignores equipment" claim is being tested
  // against a lesson that HAS skills rather than only against empty ones.
  const teaching = adapter.engine.md.getAll('chapters')
    .filter(c => c.puzzleLessonSkitId != null && (c.puzzleLessonSkillIds || []).length > 0);
  assert.ok(teaching.length >= 1, 'expected at least one lesson to grant its own skill');
}

// --- 3. The official rule texts the doc quotes still exist ------------------------------
// docs/TUTORIAL_FACTS.md cites specific skit numbers and objective descriptions. If the
// masterdata is ever re-extracted from a different build, those citations have to be
// re-checked rather than silently pointing at different text.
{
  const scripts = adapter.engine.md.getAll('scripts');
  const bySkit = id => scripts.filter(s => s.skitId === id);
  // skit402 explains the additional-draw rule; skit403 the MP recovery; skit404 the loss
  // condition and the zero-damage-on-clear turn; skit416 the charm/wild-card exception.
  for (const skitId of [401, 402, 403, 404, 407, 413, 415, 416]) {
    assert.ok(bySkit(skitId).length > 0, `tutorial skit ${skitId} must exist (the doc cites it)`);
  }
  const lossText = bySkit(404).map(s => s['text-zh_cn'] || '').join('');
  assert.ok(/预测伤害/.test(lossText), 'skit404 must still describe Predicted Damage');
  assert.ok(/伤害会变成 0/.test(lossText), 'skit404 must still state the zero-damage-on-clear turn');
  const mpText = bySkit(403).map(s => s['text-zh_cn'] || '').join('');
  assert.ok(/\bMP\b/.test(mpText) || /MP/.test(mpText), 'skit403 must still describe MP recovery');
  // The objective descriptions are where the progress rules were confirmed.
  const breakConditions = adapter.engine.md.getAll('breakConditions');
  for (const key of ['currentCombo', 'currentBoardSum', 'totalCardCount', 'comboExact',
    'comboEveryTime', 'invincible', 'card']) {
    const row = breakConditions.find(b => b.key === key);
    assert.ok(row, `objective description for ${key} must exist`);
    assert.ok((row['description-zh_cn'] || row.description || '').length > 0,
      `objective ${key} must carry an official description`);
  }
}

// --- 4. The stun mechanic is still wired into scoring -----------------------------------
// "Completing an objective zeroes that turn's damage" is only true in the search because the
// scoring reads the stun and the predicted damage. Losing either reference would silently
// remove the mechanic from planning while the engine kept implementing it.
{
  const source = fs.readFileSync(path.join(__dirname, 'search.js'), 'utf8');
  assert.ok(/estimatedAtk/.test(source),
    'search.js must keep reading estimatedAtk: it is the Predicted Damage the tutorials describe');
  assert.ok(/stunTurn/.test(source),
    'search.js must keep reading stunTurn: clearing an objective stuns the enemy (damage 0)');
  // And the engine must still implement it, or the tutorial text would be describing a game
  // this build no longer plays.
  const a = createAdapter({ life: 50, skills: SAVE, seed: 1 });
  const node = a.initial(1101, { life: 50, skills: SAVE, seed: 1 });
  assert.strictEqual(typeof node.state.enemy.estimatedAtk, 'function',
    'the engine must expose estimatedAtk');
  assert.strictEqual(typeof node.state.enemy.applyBreak, 'function',
    'the engine must expose applyBreak (the stun on objective clear)');
}

console.log('test-tutorial: 73 chapters + 16 fixed lessons (equipment-free), official rule texts ' +
  'and the stun/predicted-damage wiring all hold');

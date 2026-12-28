'use strict';

// Guards the equipment inventory and the counted size of the loadout space.
//
// WHY: asking "how many items and how many possible loadouts" exposed that the audits had been
// drawing candidates from a hand-written list of 39 items while the real save owns 48. No
// measurement changed -- every recommended set still wins -- but the wording implied a wider
// search than had happened. So the inventory is DERIVED from a save snapshot.
//
// The second correction is the one this file now pins: THOSE 48 ARE NOT ALL EQUIPMENT. Shop tab 4
// sells ten 生命+20 entries (401-410). Buying one raises the SAVED life by 20 immediately
// (`maybeUpdateLife` in the shop scene) and it has no in-chapter effect at all: initial(1101) with
// [401,501,203,305] reports maxLife 50, exactly like [501,203,301,305]. The game's custom-chapter
// eligibility agrees (`eligibleSkills()` filters `shopTabId !== 4`). So the loadout space is over
// the 38 equipable owned entries, not 48.
const assert = require('node:assert');
const path = require('node:path');
const { createAdapter } = require('./adapter');
const { nCk, readSaveSkills, summarize, GLASSES_IDS, UPGRADE_TAB_ID } = require('./inventory');
const { SETS } = require('./audit-per-chapter');

const SNAPSHOT = path.join(__dirname, 'fixtures', 'example-inventory.json');
const adapter = createAdapter({ seed: 1 });
const tabOf = id => {
  const record = adapter.engine.md.get('skills', id);
  return record ? record.shopTabId : null;
};
const shopIds = adapter.engine.md.getAll('skills')
  .filter(s => s.shopTabId != null && s.price != null).map(s => s.id);
const EQUIPPABLE = id => tabOf(id) !== UPGRADE_TAB_ID;

// --- 1. The inventory comes from a save snapshot, and splits into equipment vs upgrades ----
{
  const save = readSaveSkills(SNAPSHOT);
  assert.strictEqual(save.owned.length, 48,
    `the save owns 48 shop entries; if this changes the whole count changes with it ` +
    `(got ${save.owned.length})`);
  assert.deepStrictEqual(save.equipped, [501, 203, 301, 305],
    'the equipped four are the loadout every baseline in this project was measured against');

  assert.strictEqual(shopIds.length, 59, 'the shop sells 59 entries in this build');
  for (const id of save.owned) {
    assert.ok(shopIds.includes(id), `owned entry ${id} is not a shop entry`);
  }

  const upgrades = save.owned.filter(id => !EQUIPPABLE(id));
  assert.deepStrictEqual(upgrades, [401, 402, 403, 404, 405, 406, 407, 408, 409, 410],
    'exactly the ten 生命+20 entries are upgrades, not equipment');
  assert.strictEqual(upgrades.length, 10);
  for (const id of upgrades) {
    const record = adapter.engine.md.get('skills', id);
    assert.strictEqual(record.shopTabId, 4, `${id} is in the upgrade tab`);
    assert.strictEqual(record.addLife, true, `${id} is a life upgrade`);
    assert.strictEqual(record.limitCount, 1, `${id} is bought once`);
  }
  assert.strictEqual(save.owned.filter(EQUIPPABLE).length, 38,
    '38 equipable entries owned');
}

// --- 2. A life upgrade really does nothing inside a chapter ------------------------------
// This is the measurement that turned "48 items" into "38 equipment": if the slot had an effect,
// the engine's initial state would differ. It does not.
{
  const base = createAdapter({ life: 50, skills: [501, 203, 301, 305], seed: 1 })
    .initial(1101, { life: 50, skills: [501, 203, 301, 305], seed: 1 });
  const withUpgrade = createAdapter({ life: 50, skills: [401, 501, 203, 305], seed: 1 })
    .initial(1101, { life: 50, skills: [401, 501, 203, 305], seed: 1 });
  assert.strictEqual(withUpgrade.state.player.maxLife, base.state.player.maxLife,
    'a 生命+20 entry in a slot must not change max life inside a chapter');
  assert.strictEqual(withUpgrade.state.player.hand.cards.length, base.state.player.hand.cards.length,
    'nor the hand size');
}

// --- 3. Every recommended loadout is buildable from equipable items ----------------------
{
  const save = readSaveSkills(SNAPSHOT);
  for (const [name, ids] of Object.entries(SETS)) {
    for (const id of ids) {
      assert.ok(save.owned.includes(id),
        `${name} uses ${id}, which the save does not own -- the advisor would recommend ` +
        'equipment the player cannot build');
      assert.ok(EQUIPPABLE(id),
        `${name} uses ${id}, which is not equipment (tab ${tabOf(id)})`);
    }
  }
}

// --- 4. Both glasses items are glasses, and both are equipment ---------------------------
{
  for (const id of GLASSES_IDS) {
    const skill = adapter.engine.md.get('skills', id);
    assert.ok(skill, `glasses item ${id} must exist`);
    const applies = [1, 2, 3].some(index => skill[`effectKey${index}`] === 'addBuff' &&
      Number(skill[`effectValue${index}`]) === 501);
    assert.ok(applies, `${id} must apply buff 501 (the x-ray specs buff)`);
    assert.strictEqual(skill.shopTabId, 5, `${id} is sold in the glasses tab`);
    assert.ok(EQUIPPABLE(id), `${id} must be equipable, or the achievement would be impossible`);
  }
}

// --- 5. The arithmetic is pinned, not plausible -----------------------------------------
{
  assert.strictEqual(nCk(38, 4), 73815, 'C(38,4) -- equipable owned entries');
  assert.strictEqual(nCk(49, 4), 211876, 'C(49,4) -- equipable shop entries');
  assert.strictEqual(nCk(36, 4), 58905, 'C(36,4) -- loadouts with neither glasses item');
  assert.strictEqual(nCk(37, 3), 7770, 'C(37,3) -- contains 501 (503 allowed too)');
  assert.strictEqual(nCk(36, 3), 7140, 'C(36,3) -- contains 501 and NOT 503');
  assert.strictEqual(nCk(36, 2), 630, 'C(36,2) -- both glasses in two slots');
  assert.strictEqual(nCk(4, 0), 1);
  assert.strictEqual(nCk(4, 5), 0, 'impossible picks must be zero, not a negative or NaN');

  const save = readSaveSkills(SNAPSHOT);
  const summary = summarize(save.owned, save.equipped, tabOf, shopIds);
  assert.strictEqual(summary.ownedItems, 48);
  assert.strictEqual(summary.ownedEquippableItems, 38);
  assert.strictEqual(summary.ownedUpgradeItems, 10);
  assert.deepStrictEqual(summary.upgrades, [401, 402, 403, 404, 405, 406, 407, 408, 409, 410]);
  assert.strictEqual(summary.shopItems, 59);
  assert.strictEqual(summary.shopEquippableItems, 49);
  assert.strictEqual(summary.slots, 4);
  assert.strictEqual(summary.combinations.ownedAnyFour, 73815);
  assert.strictEqual(summary.combinations.shopAnyFour, 211876);
  assert.strictEqual(summary.combinations.ownedWearingGlassesEither, 14910);
  assert.strictEqual(summary.combinations.ownedContainingGlasses501, 7770);
  assert.strictEqual(summary.combinations.ownedOnlyGlasses501, 7140);
  assert.strictEqual(summary.combinations.ownedWithBothGlasses, 630);

  // The two "wearing the specs" decompositions must agree, otherwise one of them is counting
  // the same loadout twice (C(n-1,3) quoted as "501 only" was exactly that mistake).
  assert.strictEqual(summary.combinations.ownedOnlyGlasses501
    + summary.combinations.ownedOnlyGlasses503
    + summary.combinations.ownedWithBothGlasses,
  summary.combinations.ownedWearingGlassesEither,
    '501-only + 503-only + both == either');
  assert.strictEqual(summary.combinations.ownedAnyFour,
    summary.combinations.ownedWearingGlassesEither + summary.combinations.ownedWithoutGlasses,
    'glasses/no-glasses partitions the space exactly');

  // Without the tab lookup the count silently reverts to the inflated 48-item space, so the
  // function must refuse instead of guessing.
  assert.throws(() => summarize(save.owned, save.equipped), /tabOf/,
    'summarize must demand the tab lookup rather than assume every owned entry is equipment');
}

console.log('test-inventory: 48 owned = 38 equipable + 10 life upgrades, 73815 loadouts ' +
  '(14910 wearing specs), tab-4 upgrades have no in-chapter effect, all recommended sets ' +
  'buildable -- all hold');

'use strict';

// The equipment space, counted rather than estimated.
//
// WHY THIS FILE EXISTS
// "How many items are there, and how many different loadouts are possible?" turned out to
// expose a real error in my own tooling: the audits were drawing candidates from a hand-written
// list of 39 "owned" items, while the actual save owns 48. The missing nine (402-409 ライフ+20,
// 303 リサイクル, 307 スケルトン, 505 明晰の指輪, 506 追憶の指輪) were never tried, so statements
// like "no owned set wins this game" were scoped to a shorter list than they implied.
//
// So the inventory is now DERIVED from the save file, and the counts below are computed from
// that derivation. Read-only: this file only parses the game's own JSON.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT_SAVE = path.join(__dirname, 'fixtures', 'example-inventory.json');

// Combination counts for "pick k of n, no repeats" -- which is what equipping four DIFFERENT
// items is. Slot count is fixed at 4 by the engine (`equipSlotLimit`).
function nCk(n, k) {
  if (k < 0 || k > n) return 0;
  let result = 1;
  for (let i = 1; i <= k; i++) result = result * (n - k + i) / i;
  return Math.round(result);
}

function readSaveSkills(savePath) {
  const save = JSON.parse(fs.readFileSync(savePath, 'utf8'));
  // `save.skills` is a map of ownedSkillMap[skillId] = true, per Savedata.getSkills().
  // If a save ever carries a different shape, fail loudly instead of silently counting zero.
  if (!save.skills || typeof save.skills !== 'object' || Array.isArray(save.skills)) {
    throw new Error('save.skills is not the owned map this analysis expects');
  }
  const owned = Object.keys(save.skills).map(Number).sort((a, b) => a - b);
  if (!owned.length) throw new Error('save owns no skills; refusing to report an inventory');
  return { owned, equipped: save.currentSkillIds || [], coin: save.coin };
}

// The two items that put the x-ray specs on are 501 and 503: both apply buff 501 ("glass"),
// which is what the achievement checks. Requiring the id 501 (as the audits did) is stricter
// than the achievement, and the counts below report both so the difference is visible.
const GLASSES_IDS = [501, 503];

// SHOP TAB 4 IS NOT EQUIPMENT. It sells ten entries with the same name 生命+20 (ids 401-410,
// price 200 -> 12800, limitCount 1, addLife: true). Buying one raises the SAVED life by 20
// (`maybeUpdateLife` in the shop scene calls Savedata.setLife(current + 20)); putting the id in
// the four equipment slots does nothing in a chapter -- measured: initial(1101) with
// [401,501,203,305] reports maxLife 50, exactly like [501,203,301,305]. The game's own
// custom-chapter eligibility agrees (`eligibleSkills()` filters `shopTabId !== 4`).
//
// So counting them as items inflated the space: "48 owned -> C(48,4)" included ten things that
// cannot be equipped. The loadout space is over the 38 equippable owned entries.
const UPGRADE_TAB_ID = 4;

function summarize(owned, equipped, tabOf, shopIds) {
  // Fail loudly instead of quietly reverting to the old (wrong) count: without the tab lookup
  // there is no way to tell an equipable item from a permanent upgrade.
  if (typeof tabOf !== 'function') {
    throw new Error('summarize needs tabOf(id) to separate equipment from shop-tab-4 upgrades');
  }
  const equippedSafe = owned.filter(id => tabOf(id) !== UPGRADE_TAB_ID);
  const upgrades = owned.filter(id => tabOf(id) === UPGRADE_TAB_ID);
  const n = equippedSafe.length;
  const shopAll = Array.isArray(shopIds) ? shopIds : null;
  const shopEquippable = shopAll ? shopAll.filter(id => tabOf(id) !== UPGRADE_TAB_ID) : null;
  const withoutGlasses = equippedSafe.filter(id => !GLASSES_IDS.includes(id));
  const anyGlasses = nCk(n, 4) - nCk(withoutGlasses.length, 4);
  return {
    shopItems: shopAll ? shopAll.length : null,
    shopEquippableItems: shopEquippable ? shopEquippable.length : null,
    ownedItems: owned.length,
    ownedEquippableItems: n,
    ownedUpgradeItems: upgrades.length,
    upgrades,
    slots: 4,
    equipped,
    combinations: {
      // Every legal four-item loadout from the whole shop's equipment tabs.
      shopAnyFour: shopEquippable ? nCk(shopEquippable.length, 4) : null,
      // Every legal loadout the player can actually build today.
      ownedAnyFour: nCk(n, 4),
      // Loadouts that wear the specs -- the achievement's precondition.
      ownedWearingGlassesEither: anyGlasses,
      // "Contains 501" (503 may also be in the slots): C(n-1,3).
      ownedContainingGlasses501: nCk(n - 1, 3),
      // "Contains 501 and NOT 503": C(n-2,3). Kept separate because quoting C(n-1,3) as
      // "501 only" double counts the both-glasses loadouts.
      ownedOnlyGlasses501: nCk(n - 2, 3),
      ownedContainingGlasses503: nCk(n - 1, 3),
      ownedOnlyGlasses503: nCk(n - 2, 3),
      // Both glasses at once: legal, and it stacks the glass buff (draw -2).
      ownedWithBothGlasses: nCk(n - 2, 2),
      ownedWithoutGlasses: nCk(withoutGlasses.length, 4)
    },
    // The upfront cost floor of the space: a loadout is a fixed four, so the search budget per
    // game multiplied by the combinations is the reason exhaustive verification is impossible.
    exhaustiveAt45sPerGame: {
      ownedAnyFour_seconds: nCk(n, 4) * 45,
      ownedAnyFour_years: Math.round(nCk(n, 4) * 45 / 31557600 * 10) / 10
    }
  };
}

function main(argv = process.argv.slice(2)) {
  const savePath = argv[0] || DEFAULT_SAVE;
  const save = readSaveSkills(savePath);
  // The tab numbers come from the game's own skills table, never from a list kept here.
  const md = require('./adapter').createAdapter({ seed: 1 }).engine.md;
  const tabOf = id => { const record = md.get('skills', id); return record ? record.shopTabId : null; };
  const shopIds = md.getAll('skills')
    .filter(record => record.shopTabId != null && record.price != null)
    .map(record => record.id);
  const report = summarize(save.owned, save.equipped, tabOf, shopIds);
  report.source = savePath;
  report.coin = save.coin;
  report.owned = save.owned;
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  process.stderr.write(`${report.ownedEquippableItems} equippable owned (${report.ownedUpgradeItems} ` +
    `of the ${report.ownedItems} owned are life upgrades, not equipment) of ` +
    `${report.shopEquippableItems} shop items, ${report.slots} slots: ` +
    `${report.combinations.ownedAnyFour} loadouts you can build, ` +
    `${report.combinations.ownedWearingGlassesEither} of them wear the specs\n`);
}

module.exports = { nCk, readSaveSkills, summarize, GLASSES_IDS, DEFAULT_SAVE, UPGRADE_TAB_ID };
if (require.main === module) main();

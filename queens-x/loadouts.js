'use strict';

// The one place that says which loadouts are the project's reference configurations.
//
// WHY THIS FILE EXISTS
// `[501,203,301,305]` (the save's own loadout) was copied into ~20 scripts as a local
// `REAL_SAVE` / `CONFIG` constant. That worked while it was the only configuration under
// study, and then it became the project's central mistake: every mechanism built across
// three rounds -- freeze guard, certified setup, failure-trace backtracking -- was measured
// only on that set, so every number here is a fact about ONE loadout, not about the solver.
//
// The measured truth (docs/LOADOUT_BREAKTHROUGH.md): with the x-ray specs still equipped,
// `[501,510,203,514]` cleared the whole old sweep. TWO CAVEATS that must travel with it:
//   - `510` is a CHEAT ITEM (damage 999999999; it clamps objectives to 1), so that number is a
//     cheat 口径 and says nothing about what the solver can do with fair items;
//   - the sweep behind it counted 89 units, of which 16 are tutorial lessons that IGNORE the
//     equipped four (docs/TUTORIAL_FACTS.md). The equipment-relevant frame is 73 chapters.
// The specs were never the bottleneck; the support cast was. So there are now two reference
// configurations and they must never be quoted interchangeably:
//
//   BEST    the strongest known legal loadout (what "can it clear everything" means)
//   SAVE    the save's own loadout (what historical reports measured)
//
// Anything reporting a win rate has to name which one it used.
const BEST = [501, 510, 203, 514];   // 透视眼镜·命 + 压缩 + 烈焰 + 对对对
const SAVE = [501, 203, 301, 305];   // the save's loadout: 415/438 (73 real chapters x seeds 1-6)

const LOADOUTS = {
  best: BEST,
  save: SAVE,
  // Squeeze without the MP enabler, the strongest general-purpose set before 511 was noticed.
  squeeze: [510, 203, 301, 305],
  squeezeDraw: [510, 514, 515, 512],
  immortal: [510, 513, 514, 515]
};

const LIFE = 50;

// The scenario the achievement question is asked in: wearing the specs, life 50.
const REFERENCE = { life: LIFE, skills: BEST };

module.exports = { BEST, SAVE, LOADOUTS, LIFE, REFERENCE };

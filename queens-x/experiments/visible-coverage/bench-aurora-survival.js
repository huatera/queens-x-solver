'use strict';

const assert = require('node:assert/strict');
const { createAdapter } = require('../../adapter');
const { findStage } = require('../../stages');
const { test } = require('./check');
const frozen = require('./visible-policy');
const memo = require('./synchro-memo');
const { makePolicy } = require('./aurora-survival');
const prior = require('./aurora-candidate');
const { makeBeliefPolicy } = require('./aurora-belief-policy');

const mode = process.argv[2];
const range = (first, size) => Array.from({ length: size }, (_, i) => first + i);
const screen = [1, 2, 3, ...range(710001, 16), 700006, 700026, 700028, 700049, 700058];
const beliefScreen = [...screen, ...range(720001, 64), ...range(730001, 64), ...range(810001, 64)];
const guardScreen = [...beliefScreen, ...range(910001, 64), 840006, 850010, 850046];
const samples = {
  screen,
  heldout: range(720001, 64),
  'combo-heldout': range(730001, 64),
  'mana-screen': [...screen, ...range(720001, 64), ...range(730001, 64)],
  'mana-heldout': range(760001, 64),
  'late-screen': [...screen, ...range(720001, 64), ...range(730001, 64)],
  'late-heldout': range(750001, 64),
  'late2-heldout': range(760001, 64),
  'late3-heldout': range(770001, 64),
  'late4-heldout': range(780001, 64),
  'final-screen': [...screen, ...range(720001, 64), ...range(730001, 64)],
  'final-heldout': range(800001, 64),
  'belief-screen': beliefScreen,
  'belief-heldout': range(880001, 64),
  'belief-screen25': beliefScreen,
  'belief-heldout25': range(890001, 64),
  'belief-screen75': beliefScreen,
  'belief-heldout75': range(900001, 64),
  'belief-length-screen': beliefScreen,
  'belief-length-heldout': range(910001, 64),
  'belief-guard-screen': guardScreen,
  'belief-resource-screen': guardScreen,
  'belief-resource-heldout': range(920001, 128),
  'belief-resource-novel-heldout': range(940001, 128),
  'belief-resource-final-heldout': range(940001, 128),
  'belief-resource-draw-screen': [...guardScreen, ...range(920001, 128)],
  'belief-resource-draw-heldout': range(930001, 128),
  'followup-recheck': [...range(850001, 64), ...range(860001, 64)],
  'wide-screen': [...screen, ...range(720001, 64), ...range(730001, 64)],
  'wide-heldout': range(790001, 64)
};
assert.ok(Object.hasOwn(samples, mode), 'Use one of ' + Object.keys(samples).join(', '));
const seeds = samples[mode];
const variants = {};
if (mode === 'final-screen' || mode === 'final-heldout') {
  variants.frozen = frozen;
  variants.candidate = makePolicy({
    reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2,
    guardThroughTurn: 2, objectiveGuardStartTurn: 3,
    rescueNoDrawStart: true, rescueSameSuitStart: true, rescueNoDrawMinCard: 7
  });
} else if (mode === 'belief-guard-screen' || mode.startsWith('belief-resource-')) {
  const guard = {
    tieBreakExpectedLength: true,
    preserveImmediateDraw: true,
    chargeAllEvaluations: true
  };
  variants.prior = prior;
  if (mode === 'belief-guard-screen') {
    variants.drawGuard = makeBeliefPolicy(guard);
    variants.drawAndMana = makeBeliefPolicy({ ...guard, bankDeadEnd: true });
  } else {
    const bankOptions = { ...guard, bankDeadEnd: true, bankOnlyAfterOverride: true };
    if (mode === 'belief-resource-screen') variants.ungrouped = makeBeliefPolicy(bankOptions);
    variants.resource = makeBeliefPolicy({
      ...bankOptions,
      groupEquivalentDraws: true,
      requireExtraDrawOnTie: mode.startsWith('belief-resource-draw-') || mode === 'belief-resource-final-heldout'
    });
  }
} else if (mode === 'belief-screen' || mode === 'belief-heldout' ||
    mode === 'belief-screen25' || mode === 'belief-heldout25' ||
    mode === 'belief-screen75' || mode === 'belief-heldout75' ||
    mode === 'belief-length-screen' || mode === 'belief-length-heldout') {
  variants.prior = prior;
  variants.deckBelief = makeBeliefPolicy({
    reserve: 12,
    minimumProbabilityGain: mode.endsWith('75') ? 0.75 : mode.endsWith('25') ? 0.25 : 0,
    tieBreakExpectedLength: mode.startsWith('belief-length-')
  });
} else if (mode === 'followup-recheck') {
  variants.prior = prior;
} else if (mode === 'wide-screen' || mode === 'wide-heldout') {
  variants.frozen = frozen;
  variants.candidate = makePolicy({
    reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2,
    guardThroughTurn: 2, objectiveGuardStartTurn: 3,
    rescueNoDrawStart: true, rescueSameSuitStart: true
  });
} else if (mode === 'late-screen') {
  variants.late2 = makePolicy({ reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2 });
  variants.late3 = makePolicy({ reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 3 });
  variants.late4 = makePolicy({ reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 4 });
  variants.late2Milestone3 = makePolicy({
    reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2, objectiveGuardStartTurn: 3
  });
  variants.late2NoDraw = makePolicy({
    reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2,
    guardThroughTurn: 2,
    objectiveGuardStartTurn: 3, rescueNoDrawStart: true
  });
} else if (mode === 'late-heldout' || mode === 'late2-heldout' ||
    mode === 'late3-heldout' || mode === 'late4-heldout') {
  variants.frozen = frozen;
  if (mode === 'late-heldout') {
    variants.lateCandidate = makePolicy({
      reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2,
      objectiveGuardStartTurn: 3
    });
  } else {
    variants.lateCandidate = makePolicy({
      reserve: 12, guardPlays: true, objectiveGuard: true, guardAfterCombo: 2,
      guardThroughTurn: 2,
      objectiveGuardStartTurn: 3, rescueNoDrawStart: true
    });
  }
} else if (mode.startsWith('mana-')) {
  variants.frozen = frozen;
  for (const bankLifeReserve of [12, 20, 25, 30]) {
    variants[`bank${bankLifeReserve}`] = makePolicy({
      reserve: 12, objectiveGuard: true, manaGuard: true, bankLifeReserve
    });
  }
} else {
  if (mode !== 'combo-heldout') variants.lethal = makePolicy({ guardPlays: true });
  if (mode === 'screen') {
    variants.reserve12 = makePolicy({ reserve: 12 });
    variants.combo20 = makePolicy({ objectiveGuard: true });
  }
  if (mode !== 'heldout') variants.reserve12Combo20 = makePolicy({ reserve: 12, objectiveGuard: true });
}
const stage = findStage('Ex4-6');
const { engine } = createAdapter();
assert.equal(engine.sha256, require('../../../results/manifest.json').sources.engine);
const shop = engine.md.getAll('skills');
const skills = stage.equipment.map(name => shop.find(s => s['name-zh_cn'] === name && s.price != null).id);

function run(seed, policy) {
  return test(createAdapter({ seed }), stage.chapter, false, skills, policy, 120000);
}

for (const seed of seeds) {
  const order = Object.entries({ base: memo, ...variants });
  if (seed % 2 === 0) order.reverse();
  const games = Object.fromEntries(order.map(([key, policy]) => [key, run(seed, policy)]));
  for (const game of Object.values(games)) assert.equal(game.startHash, games.base.startHash);
  console.log(JSON.stringify({ stage: stage.stage, seed, equipment: stage.equipment, ...games }));
}

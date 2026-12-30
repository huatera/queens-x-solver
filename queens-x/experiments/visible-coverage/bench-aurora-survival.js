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
  'belief-screen': [...screen, ...range(720001, 64), ...range(730001, 64), ...range(810001, 64)],
  'belief-heldout': range(880001, 64),
  'belief-screen25': [...screen, ...range(720001, 64), ...range(730001, 64), ...range(810001, 64)],
  'belief-heldout25': range(890001, 64),
  'belief-screen75': [...screen, ...range(720001, 64), ...range(730001, 64), ...range(810001, 64)],
  'belief-heldout75': range(900001, 64),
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
} else if (mode === 'belief-screen' || mode === 'belief-heldout' ||
    mode === 'belief-screen25' || mode === 'belief-heldout25' ||
    mode === 'belief-screen75' || mode === 'belief-heldout75') {
  variants.prior = prior;
  variants.deckBelief = makeBeliefPolicy({
    reserve: 12,
    minimumProbabilityGain: mode.endsWith('75') ? 0.75 : mode.endsWith('25') ? 0.25 : 0
  });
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

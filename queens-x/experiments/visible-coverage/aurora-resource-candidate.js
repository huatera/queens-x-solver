'use strict';

const { makeBeliefPolicy } = require('./aurora-belief-policy');

module.exports = makeBeliefPolicy({
  tieBreakExpectedLength: true,
  preserveImmediateDraw: true,
  requireExtraDrawOnTie: true,
  bankDeadEnd: true,
  bankOnlyAfterOverride: true,
  chargeAllEvaluations: true,
  groupEquivalentDraws: true
});

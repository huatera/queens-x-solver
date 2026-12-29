'use strict';

const { makePolicy } = require('./aurora-survival');

module.exports = makePolicy({
  reserve: 12,
  guardPlays: true,
  objectiveGuard: true,
  guardAfterCombo: 2,
  guardThroughTurn: 2,
  objectiveGuardStartTurn: 3,
  rescueNoDrawStart: true,
  rescueSameSuitStart: true,
  rescueNoDrawMinCard: 7
});

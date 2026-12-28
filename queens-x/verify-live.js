'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createAdapter } = require('./adapter');
const { hydrate } = require('./live');
function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(k => [k, stable(value[k])]));
}
function project(node, adapter) {
  const view = adapter.view(node);
  const card = c => [c.n, c.suit, c.option, c.buffs, c.charmLevel];
  const buff = b => [b.master?.id, b.value, b.restTurn];
  return stable({ life: view.life, maxLife: view.maxLife, mp: view.mp, enemyMp: view.enemyMp,
    enemyAtk: view.enemyAtk, hand: view.hand.map(card), board: view.board.map(card),
    deck: view.deck.map(card), discard: view.discard.map(card), conds: view.conds,
    fe: view.fe, usedSkills: view.usedSkills,
    playerBuffs: node.state.player.buffState.buffs.map(buff),
    enemyBuffs: node.state.enemy.buffState.buffs.map(buff) });
}
function verify(file) {
  const adapter = createAdapter();
  const entries = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s));
  let latest, pending;
  const checked = {}, passed = {}, stochasticOrderOnly = [], differences = [];
  // An advice can be superseded without ever executing: the live guard rejects a plan whose
  // state changed (FE51's real-time flare damage does this constantly), and the assistant
  // then retakes the state and replans. Those steps must be reported as unverified rather
  // than treated as a model disagreement, otherwise one real-time chapter makes the whole
  // log unverifiable.
  const superseded = [];
  let staleReplans = 0;
  for (const entry of entries) {
    if (entry.type === 'stale-replan') { staleReplans++; continue; }
    if (entry.type === 'advice') {
      if (pending) superseded.push({ turn: pending.before && pending.before.turn, action: pending.action });
      pending = { before: latest, action: entry.suggestion.action };
      continue;
    }
    if (entry.type !== 'snapshot') continue;
    latest = entry.snapshot;
    if (!pending) continue;
    if (!latest.result && !['player_select', 'level_up'].includes(latest.phase)) continue;
    const before = hydrate(adapter, pending.before), after = hydrate(adapter, latest);
    // A freshly dispatched action may still be waiting for the UI phase transition.
    if (after.state.actionCount === before.state.actionCount) continue;
    const kind = pending.action.kind;
    const expected = project(adapter.apply(before, pending.action), adapter);
    const observed = project(after, adapter);
    checked[kind] = (checked[kind] || 0) + 1;
    const changed = Object.keys(expected).filter(k => JSON.stringify(expected[k]) !== JSON.stringify(observed[k]));
    if (!changed.length) passed[kind] = (passed[kind] || 0) + 1;
    else if (kind === 'endTurn' && changed.length === 1 && changed[0] === 'deck' &&
        JSON.stringify(expected.deck.map(c => JSON.stringify(c)).sort()) === JSON.stringify(observed.deck.map(c => JSON.stringify(c)).sort())) {
      stochasticOrderOnly.push({ turn: before.state.turn, action: pending.action,
        verified: 'All compared values and deck multiset match; only deck order differs.',
        reason: 'Original PhaseTurnEnd.nextPhase shuffles discard before appending it to deck (bundle lines 96354-96358); live RNG is not replaced.' });
    } else differences.push({ turn: before.state.turn, action: pending.action, fields: changed,
      note: 'Future RNG is unknown in live snapshots; inspect random effects or real-time ticks before classifying a model defect.' });
    pending = null;
  }
  return { log: path.resolve(file), checked, passed, stochasticOrderOnly, differences,
    supersededAdvices: superseded.length, staleReplans, unresolvedAction: !!pending,
    result: latest?.result, chapterId: latest?.chapterId };
}
module.exports = { verify, project };
if (require.main === module) {
  if (!process.argv[2]) throw new Error('Usage: node queens-x/verify-live.js <live-log.jsonl>');
  const result = verify(process.argv[2]);
  console.log(JSON.stringify(result, null, 2));
  if (result.differences.length || result.unresolvedAction || !Object.keys(result.checked).length) process.exitCode = 1;
}

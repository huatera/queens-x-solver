'use strict';

// Exact FE14 rule-6 reachability.
//
// Rule 6 (noTurnEndExcept4) only permits ending a turn at combo 4 or 8, and the
// original charges 20 carma for ending anywhere else — carma it then adds to the
// enemy's ATK permanently at every turn start (bundle 93441-93458).
//
// Counting `board + hand` is NOT enough to decide whether a legal ending was still
// reachable: the per-card rules (noMinorCard, noSameColor, hand8, mp50) can make
// the remaining cards unplayable. So this searches the real legal play sequences
// through the original engine and reports whether combo 4 or 8 can still be hit.
//
// The search is tiny: each play consumes one hand card, so depth <= hand size.
const { createAdapter } = require('./adapter');

const MAX_DEPTH = 9; // hand can grow past 8 only in later turns; 9 is a safe cap

function canReachLegalCombo(adapter, node, maxDepth = MAX_DEPTH) {
  if (node.state.isGameEnd()) return false;
  const startBoard = node.state.board.cards.length;
  if (startBoard === 4 || startBoard === 8) return true;
  if (startBoard > 8) return false;

  const seen = new Set();
  const stack = [{ node, depth: 0 }];
  while (stack.length) {
    const { node: current, depth } = stack.pop();
    if (depth >= maxDepth) continue;
    let actions;
    try { actions = adapter.actions(current); } catch (error) { continue; }
    // Only plays advance the combo; skills/endTurn do not reach a legal combo here.
    for (const action of actions) {
      if (action.kind !== 'play') continue;
      let child;
      try { child = adapter.apply(current, action); } catch (error) { continue; }
      if (child.state.isGameEnd() || child.state.phase !== 'player_select') continue;
      const board = child.state.board.cards.length;
      if (board === 4 || board === 8) return true;
      if (board > 8) continue;
      const signature = `${board}|${child.state.player.hand.cards.map(card => `${card.n}${card.suit}`).join(',')}`;
      if (seen.has(signature)) continue;
      seen.add(signature);
      stack.push({ node: child, depth: depth + 1 });
    }
  }
  return false;
}

// Classify a live/offline end-of-turn decision.
//
// Rule 6 only exists in FE14, and even there it can be disabled per chapter via
// `ruleMap.noTurnEndExcept4 === false` (1401-1403 ship it off). Anywhere else the
// chapter has no `ruleMap` at all, which means the rule is NOT active: ending a turn
// at combo 2 in 1106 is legal play, not a defect.
//
// This function used to report `legal: false` for every non-FE14 chapter, and that is
// exactly how a false "avoidable violation at 1106 turn 4" appeared in the loss audit:
// the audit treated a legal turn end as a missed stop. A classifier must know whether
// the rule it is classifying is switched on before it judges anything.
function rule6Active(state) {
  const ruleMap = state.fieldEffect && state.fieldEffect.memory && state.fieldEffect.memory.ruleMap;
  return Boolean(ruleMap) && ruleMap.noTurnEndExcept4 !== false;
}

function classify(adapter, node) {
  const board = node.state.board.cards.length;
  if (!rule6Active(node.state)) {
    // Not applicable: report legality without pretending a rule was broken.
    return { legal: true, applicable: false, avoidable: false, board };
  }
  if (board === 4 || board === 8) return { legal: true, applicable: true, avoidable: false, board };
  const reachable = canReachLegalCombo(adapter, node);
  return { legal: false, applicable: true, avoidable: reachable, board };
}

module.exports = { canReachLegalCombo, classify, rule6Active };

if (require.main === module) {
  // Self-check against a real chapter so the tool cannot silently rot.
  const adapter = createAdapter({ seed: 1 });
  const node = adapter.initial(1405);
  const actions = adapter.actions(node);
  const probe = adapter.apply(node, actions.find(a => a.kind === 'play'));
  process.stdout.write(JSON.stringify({
    chapter: probe.state.chapterId,
    board: probe.state.board.cards.length,
    hand: probe.state.player.hand.cards.length,
    canReachLegalCombo: canReachLegalCombo(adapter, probe)
  }) + '\n');
}
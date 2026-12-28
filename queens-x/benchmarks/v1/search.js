'use strict';
// Bounded receding-horizon search; all transitions are performed by the original X engine.
const { performance } = require('node:perf_hooks');
function score(node, root) {
  const s = node.state, initial = root.state;
  if (s.isLose()) return -1e12 + (s.turn || 0);
  if (s.isWin()) return 1e12 + s.player.life * 100 - s.turn;
  const conds = s.enemy.breakConditions;
  const broken = initial.enemy.breakConditions.length - conds.length;
  const first = conds[0];
  const fraction = first && first.maxCount > 0 ? Math.max(0, Math.min(1, 1 - first.count / first.maxCount)) : 0;
  let value = broken * 10000 + fraction * 8000;
  value += Math.min(s.player.life, 500) * 2 + s.player.life / Math.max(1, s.player.maxLife) * 300;
  value += Math.min(s.player.mp, 100) * 1.2 + s.player.hand.cards.length * 8;
  value -= Math.max(0, s.turn - initial.turn) * 220;
  value += (s.enemy.stunTurn || 0) * 50;
  const combo = s.board.cards.length;
  const need = Number(first?.params?.[0]) || 1;
  if (first?.type === 'comboEveryTime') value += (combo % need) / need * 500;
  if (first?.type === 'comboExact') value += combo <= need ? combo / need * 500 : -100;
  if (first?.type === 'currentCombo') value += Math.min(combo, first.count || 1) * 12;
  if (first?.type === 'currentBoardSum') value += s.board.cards.reduce((n, c) => n + c.n, 0) * 3;
  if (first?.type === 'currentMp' || first?.type === 'enemyMpIsBelow') value += s.player.mp * 2 - s.enemy.mp;
  if (first?.type === 'handIsAbove' || first?.type === 'handCount') value += s.player.hand.cards.length * 30;
  if (first?.type === 'handIsUnder') value -= s.player.hand.cards.length * 10;
  if (first?.type === 'holdingSpecialCard' || first?.type === 'handSquareCount') {
    value += s.player.hand.cards.filter(c => c.option === 'square').length * 40;
  }
  if (s.fieldEffect?.id === 151 && s.pokerState?.pokerGameResult) {
    value += s.pokerState.pokerGameResult.winner === 'player' ? 5000 : -5000;
  }
  // Preserve survivable endings while retaining paths that first need to build a long combo.
  const predictedDamage = Math.max(0, Number(s.enemy.estimatedAtk(s.player)) || 0);
  if (predictedDamage >= s.player.life && !s.enemy.stunTurn) value -= 300;
  return value;
}
function search(adapter, root, options = {}) {
  const ms = options.ms ?? 800, width = options.beam ?? 10;
  const maxDepth = options.depth ?? 28, maxTurns = options.turns ?? 2;
  const deadline = performance.now() + ms;
  const rootKey = adapter.key(root);
  let expanded = 0, failedTransitions = 0;
  let beam = [{ node: root, path: [], value: score(root, root) }];
  let best = null;
  const seen = new Map([[rootKey, 0]]);
  outer: for (let depth = 0; depth < maxDepth && beam.length; depth++) {
    const candidates = [];
    for (const item of beam) {
      const actions = adapter.actions(item.node);
      for (const action of actions) {
        if (performance.now() >= deadline) break outer;
        let next;
        try { next = adapter.apply(item.node, action); }
        catch (error) {
          if (options.strict) throw error;
          failedTransitions++;
          if (options.onError) options.onError(error, action);
          continue;
        }
        expanded++;
        if (!next || (!next.state.isGameEnd() && next.state.turn > root.state.turn + maxTurns)) continue;
        const key = adapter.key(next), path = item.path.concat(action);
        if (key === adapter.key(item.node)) continue;
        if (seen.has(key) && seen.get(key) <= path.length) continue;
        seen.set(key, path.length);
        const value = score(next, root) - path.length * 0.5;
        const candidate = { node: next, path, value };
        if (!best || value > best.value) best = candidate;
        if (next.state.isWin() && !next.state.isLose()) {
          return { ...candidate, solved: true, expanded, failedTransitions, elapsedMs: Math.round(ms - (deadline - performance.now())) };
        }
        if (!next.state.isLose()) candidates.push(candidate);
      }
    }
    candidates.sort((a, b) => b.value - a.value);
    beam = candidates.slice(0, width);
  }
  return { ...(best || { node: root, path: [], value: score(root, root) }), solved: false,
    expanded, failedTransitions, elapsedMs: Math.round(ms - (deadline - performance.now())) };
}
function describeAction(action, node, md) {
  if (!action) return '无建议';
  if (action.kind === 'play') {
    const card = node.state.player.hand.cards.find(c => c.id === action.cardId);
    return card ? `出 ${card.stringRepresentation()}` : `出牌 ${action.cardId}`;
  }
  if (['skill', 'fe', 'focus'].includes(action.kind)) {
    const skill = md.get('skills', action.id);
    const target = [...node.state.player.hand.cards, ...node.state.enemy.hand.cards].find(c => c.id === action.targetId);
    return `${action.kind}: ${skill?.['name-zh_cn'] || skill?.name || action.id}${target ? ' → ' + target.stringRepresentation() : ''}`;
  }
  if (action.kind === 'reward') return `升级奖励 ${action.id ?? '跳过'}`;
  if (action.kind === 'bigMagic') return '发动大魔法';
  if (action.kind === 'endTurn') return '结束回合';
  return action.kind;
}
module.exports = { search, score, describeAction };

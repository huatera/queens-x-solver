'use strict';

const memo = require('./synchro-memo');
const square = { n: 0, suit: 'u', option: 'square' };
const canPlay = (a, b) => !a || a.option === 'square' || b.option === 'square' ||
  a.suit === b.suit || Math.abs(a.n - b.n) <= 1;

// Explore the exact visible chain while treating interchangeable squares as a
// count. Every recursive edge is charged to the same game budget.
function routes(hand, tail, visit) {
  const plain = hand.map((c, i) => c.option ? 0 : 1 << i).reduce((a, b) => a | b, 0);
  const squares = hand.length - hand.filter(c => !c.option).length;
  const cache = new Map();
  function longest(top, mask, wild) {
    const key = `${top}/${mask}/${wild}`;
    if (cache.has(key)) return cache.get(key);
    const a = top === -1 ? tail : top === -2 ? square : hand[top];
    let best = 0;
    if (wild) {
      visit();
      best = 1 + longest(-2, mask, wild - 1);
    }
    for (let i = 0; i < hand.length; i++) {
      const bit = 1 << i;
      if (!(mask & bit) || !canPlay(a, hand[i])) continue;
      visit();
      best = Math.max(best, 1 + longest(i, mask ^ bit, wild));
    }
    cache.set(key, best);
    return best;
  }
  return { plain, squares, longest };
}

function makePolicy({ reserve = 0, guardPlays = false, objectiveGuard = false,
  manaGuard = false, bankLifeReserve = reserve, bankMinCombo = 0, bankMaxHand = Infinity,
  bankMinHand = 0, guardAfterCombo = 0, guardThroughTurn = 2, objectiveGuardStartTurn = 1,
  guardSecondTurnMinMp = 0, rescueNoDrawStart = false, rescueSameSuitStart = false,
  rescueNoDrawMinCard = 0,
  fallback = memo } = {}) {
  return { hints: fallback.hints, recommend(view, guide) {
    const original = fallback.recommend(view, guide);
    const { chapterId, turn, phase, hand, board, player, enemy } = view;
    if (chapterId !== 5406 || (turn > 2 && !objectiveGuard) || phase !== 'player_select' ||
        !player.skillIds.includes(501) || player.buffs.some(b => ![205, 501].includes(b.id)) || enemy.buffs.length ||
        enemy.stunTurn || hand.length > 8 || hand.some(c => c.option && c.option !== 'square') ||
        board.at(-1)?.option && board.at(-1).option !== 'square') return original;

    const { action } = original;
    const endTurnMp = Math.min(player.maxMp, player.mp + hand.length * 5);
    if (manaGuard && turn === 1 && hand.length >= bankMinHand && hand.length <= bankMaxHand &&
        board.length >= bankMinCombo &&
        player.life - enemy.currentAtk >= bankLifeReserve && endTurnMp >= 15) {
      return { action: { kind: 'endTurn' }, expanded: original.expanded };
    }
    // Keep a known route to the exact 20-combo checkpoint. Petit Magic's
    // guaranteed square counts as a link, but none of its draws count.
    if (objectiveGuard && turn >= objectiveGuardStartTurn && board.length >= 14 &&
        board.length < 20 && action.kind === 'play' &&
        view.breakConditions[0]?.type === 'comboEveryTime') {
      let expanded = original.expanded;
      const needed = 20 - board.length;
      const { plain, squares, longest } = routes(hand, board.at(-1), () => expanded++);
      const length = i => 1 + (hand[i].option === 'square' ? longest(-2, plain, squares - 1) :
        longest(i, plain ^ (1 << i), squares));
      if (length(action.handIndex) < needed) {
        const alternative = guide.moves.map((m, i) => ({ m, i })).filter(({m, i}) =>
          m.legal && i !== action.handIndex && length(i) >= needed).sort((a, b) => b.m.draw - a.m.draw)[0];
        if (alternative) return { action: { kind: 'play', handIndex: alternative.i }, expanded };
        const magic = guide.skills.find(a => a.kind === 'skill' && a.id === 609);
        if (magic && longest(-1, plain, squares + 1) >= needed) return { action: magic, expanded };
      }
      return { action, expanded };
    }
    const legalMoves = guide.moves.map((move, i) => ({ move, i })).filter(x => x.move.legal);
    const noVisibleDraw = rescueNoDrawStart && !legalMoves.some(x => x.move.draw > 0);
    const hasTwoCardRoute = legalMoves.some(({ i }) =>
      hand.some((card, j) => j !== i &&
        (hand[i].option === 'square' || card.option === 'square' || Math.abs(hand[i].n - card.n) === 1 ||
          rescueSameSuitStart && hand[i].suit === card.suit && hand[i].suit !== 'x')));
    const canRescueNoDraw = guide.skills.some(skill =>
      skill.kind === 'fe' && skill.id === 711 && hand[skill.targetHandIndex].n >= rescueNoDrawMinCard);
    const rescueOpening = rescueNoDrawStart && turn === 1 && board.length === 1 &&
      action.kind === 'skill' && action.id === 205 && noVisibleDraw &&
      canRescueNoDraw && (!legalMoves.length || hasTwoCardRoute);
    if (turn > guardThroughTurn || turn === 2 && player.mp < guardSecondTurnMinMp ||
        board.length < guardAfterCombo && !rescueOpening) return original;
    const transforms = guide.skills.filter(a => a.kind === 'fe' && a.id === 711 &&
      !hand[a.targetHandIndex].option && hand[a.targetHandIndex].n <= 8);
    const transform = action.kind === 'fe' && action.id === 711;
    const flourish = action.kind === 'skill' && action.id === 205;
    const play = guardPlays && action.kind === 'play';
    if (!(play || transforms.length && (flourish || transform))) return original;

    // Flourish itself changes MP income, not attack or life. The alternatives
    // below certify a known same-turn route without spending that future MP or
    // assigning faces to new draws. This is a lower bound on available plays.
    let expanded = original.expanded;
    const needed = Math.max(0, Math.ceil((enemy.currentAtk - player.life + 1 + (turn === 1 ? reserve : 0)) /
      enemy.reduceAtkPerCombo));
    if (!needed) return original;
    const { plain, squares, longest } = routes(hand, board.at(-1), () => expanded++);
    const count = a => longest(-1, a ? plain ^ (1 << a.targetHandIndex) : plain,
      squares + (a ? hand[a.targetHandIndex].n : 0));
    const withPlay = i => 1 + (hand[i].option === 'square' ? longest(-2, plain, squares - 1) :
      longest(i, plain ^ (1 << i), squares));
    if ((play ? withPlay(action.handIndex) : count(transform ? action : null)) >= needed) return { action, expanded };
    const possible = transforms.filter(a => !play ||
      guide.moves[action.handIndex].draw === 0 && a.targetHandIndex === action.handIndex)
      .map(a => ({ a, count: count(a), draw: 0 }));
    if (play) guide.moves.forEach((m, handIndex) => {
      if (m.legal && handIndex !== action.handIndex) possible.push({ a: { kind: 'play', handIndex },
        count: withPlay(handIndex), draw: m.draw });
    });
    const adequate = possible.filter(x => x.count >= needed);
    adequate.sort((a, b) => b.count - a.count || b.draw - a.draw);
    return { action: adequate[0]?.a ?? action, expanded };
  }};
}

module.exports = { makePolicy };

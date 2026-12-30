'use strict';

const { PublicDeckBelief } = require('./aurora-deck-belief');
const { makePolicy } = require('./aurora-survival');

function makeBeliefPolicy({
  reserve = 12,
  minimumProbabilityGain = 0,
  ...policyOptions
} = {}) {
  const fallback = makePolicy({
    reserve,
    guardPlays: true,
    objectiveGuard: true,
    guardAfterCombo: 2,
    guardThroughTurn: 2,
    objectiveGuardStartTurn: 3,
    rescueNoDrawStart: true,
    rescueSameSuitStart: true,
    rescueNoDrawMinCard: 7,
    ...policyOptions
  });
  const deckBelief = new PublicDeckBelief();
  let previousAction = null;

  return {
    hints: fallback.hints,
    recommend(view, guide) {
      const deck = deckBelief.update(view, previousAction);
      const original = fallback.recommend(view, guide);
      const { action } = original;
      const { chapterId, turn, phase, hand, board, player, enemy } = view;

      if (!deck.valid || chapterId !== 5406 || phase !== 'player_select' ||
          turn > 2 || action.kind !== 'play' || enemy.handCount !== 0 ||
          enemy.buffs.length || enemy.stunTurn || !player.skillIds.includes(501) ||
          player.buffs.some(buff => ![205, 501].includes(buff.id)) ||
          hand.length > 8 || hand.some(card => card.option && card.option !== 'square') ||
          board.at(-1)?.option && board.at(-1).option !== 'square') {
        previousAction = action;
        return original;
      }

      const needed = Math.max(0, Math.ceil((
        enemy.currentAtk - player.life + 1 + (turn === 1 ? reserve : 0)
      ) / enemy.reduceAtkPerCombo));
      if (!needed) {
        previousAction = action;
        return original;
      }

      let expanded = original.expanded;
      const routeAfterPlay = (handIndex, drawnCard) => {
        const nextHand = hand.filter((card, index) => index !== handIndex);
        if (drawnCard) nextHand.push(drawnCard);
        const route = makeRoutes(nextHand, hand[handIndex], () => expanded++);
        return 1 + route.longest(-1, route.plain, route.squares);
      };

      function chanceFor(handIndex) {
        const draws = guide.moves[handIndex].draw;
        if (draws === 0) {
          const length = routeAfterPlay(handIndex, null);
          return { successes: length >= needed ? 1 : 0, total: 1, expectedLength: length };
        }
        if (draws !== 1 || deck.nextCards.size === 0) return null;

        let total = 0;
        let successes = 0;
        let routeLengthSum = 0;
        for (const [key, count] of deck.nextCards) {
          const drawnCard = { n: Number(key[0]), suit: key[1], option: null };
          const length = routeAfterPlay(handIndex, drawnCard);
          total += count;
          routeLengthSum += length * count;
          if (length >= needed) successes += count;
        }
        return { successes, total, expectedLength: routeLengthSum / total };
      }

      const originalChance = chanceFor(action.handIndex);
      if (!originalChance || originalChance.successes === originalChance.total) {
        previousAction = action;
        return original;
      }

      let best = { handIndex: action.handIndex, ...originalChance };
      for (let handIndex = 0; handIndex < guide.moves.length; handIndex++) {
        if (!guide.moves[handIndex].legal || handIndex === action.handIndex) continue;
        const chance = chanceFor(handIndex);
        if (!chance || chance.successes * best.total <= best.successes * chance.total) continue;
        best = { handIndex, ...chance };
      }

      const originalProbability = originalChance.successes / originalChance.total;
      const bestProbability = best.successes / best.total;
      const improved = best.handIndex === action.handIndex ||
        bestProbability - originalProbability < minimumProbabilityGain
        ? original
        : { action: { kind: 'play', handIndex: best.handIndex }, expanded };
      previousAction = improved.action;
      return improved;
    }
  };
}

function makeRoutes(hand, tail, visit) {
  const square = { n: 0, suit: 'u', option: 'square' };
  const plain = hand.map((card, index) => card.option ? 0 : 1 << index)
    .reduce((left, right) => left | right, 0);
  const squares = hand.length - hand.filter(card => !card.option).length;
  const cache = new Map();
  const canPlay = (left, right) => !left || left.option === 'square' ||
    right.option === 'square' || left.suit === right.suit ||
    Math.abs(left.n - right.n) <= 1;

  function longest(top, mask, wild) {
    const key = `${top}/${mask}/${wild}`;
    if (cache.has(key)) return cache.get(key);
    const previous = top === -1 ? tail : top === -2 ? square : hand[top];
    let best = 0;
    if (wild > 0) {
      visit();
      best = 1 + longest(-2, mask, wild - 1);
    }
    for (let index = 0; index < hand.length; index++) {
      const bit = 1 << index;
      if (!(mask & bit) || !canPlay(previous, hand[index])) continue;
      visit();
      best = Math.max(best, 1 + longest(index, mask ^ bit, wild));
    }
    cache.set(key, best);
    return best;
  }

  return { plain, squares, longest };
}

module.exports = { makeBeliefPolicy };
